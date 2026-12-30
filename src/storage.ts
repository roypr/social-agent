/**
 * SQLite persistence for brand instructions, run history, generated content and
 * media metadata. Lives in the agent's Durable Object storage.
 *
 * `SqlDatabase` is structural so the same repository can run against
 * `ctx.storage.sql` and against a test double.
 */

import { isPlatform, type ContentItem } from "./content";
import type { FeedbackRecord } from "./feedback";

export type SqlValue = string | number | ArrayBuffer | null | boolean;

export interface SqlDatabase {
	exec<T = Record<string, SqlValue>>(query: string, ...bindings: SqlValue[]): Iterable<T>;
}

export type RunStatus = "running" | "completed" | "failed";
export type RunTrigger = "schedule" | "manual";

export interface RunRecord {
	id: string;
	slotKey: string;
	trigger: RunTrigger;
	status: RunStatus;
	startedAt: number;
	finishedAt?: number;
	attempts: number;
	error?: string;
	stats?: RunStats;
}

export interface RunStats {
	durationMs: number;
	toolCalls: number;
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
	items: number;
	images: number;
	models: string[];
}

export interface RecentContentRow {
	topic: string;
	createdAt: number;
	runId: string;
	/**
	 * The stored editorial reason for the angle, recovered from `payload`. It is
	 * what tells a repeat apart from a different angle on the same subject, so it
	 * travels with the topic into the prompt and the review.
	 */
	reason?: string;
}

export interface MediaRecord {
	key: string;
	contentType: string;
	size: number;
	runId: string;
	createdAt: number;
}

const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS brand_profile (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		content TEXT NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS brand_platforms (
		platform TEXT PRIMARY KEY,
		content TEXT NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS runs (
		id TEXT PRIMARY KEY,
		slot_key TEXT NOT NULL UNIQUE,
		trigger TEXT NOT NULL,
		status TEXT NOT NULL,
		started_at INTEGER NOT NULL,
		finished_at INTEGER,
		attempts INTEGER NOT NULL DEFAULT 1,
		error TEXT,
		stats TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS content_items (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		run_id TEXT NOT NULL,
		topic TEXT NOT NULL,
		payload TEXT NOT NULL,
		created_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS content_items_topic ON content_items (topic)`,
	`CREATE TABLE IF NOT EXISTS media (
		key TEXT PRIMARY KEY,
		content_type TEXT NOT NULL,
		size INTEGER NOT NULL,
		run_id TEXT NOT NULL,
		created_at INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS run_logs (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		run_id TEXT NOT NULL,
		ts INTEGER NOT NULL,
		level TEXT NOT NULL,
		event TEXT NOT NULL,
		data TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS feedback (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		run_id TEXT NOT NULL,
		item_index INTEGER NOT NULL,
		topic TEXT NOT NULL,
		platform TEXT,
		verdict TEXT NOT NULL,
		note TEXT,
		better TEXT,
		created_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS feedback_created_at ON feedback (created_at)`,
];

export interface ClaimResult {
	claimed: boolean;
	/** The run row to use: a new id, or the id of the failed/stale run being retried. */
	runId?: string;
	reason?: string;
}

/** How long a `running` row is considered live before a retry may take it over. */
export const STALE_RUN_MS = 20 * 60 * 1000;

/** Adapts Durable Object SQL storage to the narrow interface the repository needs. */
export function sqlAdapter(sql: {
	exec(query: string, ...bindings: SqlValue[]): Iterable<Record<string, SqlValue>>;
}): SqlDatabase {
	return {
		exec<T = Record<string, SqlValue>>(query: string, ...bindings: SqlValue[]) {
			return sql.exec(query, ...bindings) as Iterable<T>;
		},
	};
}

export class Repository {
	constructor(private readonly db: SqlDatabase) {}

	init(): void {
		for (const statement of SCHEMA) this.db.exec(statement);
	}

	seedBrand(content: string, now = Date.now()): void {
		this.db.exec("INSERT INTO brand_profile (id, content, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING", content, now);
	}

	getBrand(): { content: string; updatedAt: number } | undefined {
		const row = [...this.db.exec<{ content: string; updated_at: number }>("SELECT content, updated_at FROM brand_profile WHERE id = 1")][0];
		return row ? { content: row.content, updatedAt: row.updated_at } : undefined;
	}

	setBrand(content: string, now = Date.now()): void {
		this.db.exec(
			"INSERT INTO brand_profile (id, content, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at",
			content,
			now,
		);
	}

	/** Platform guidance rows, keyed by platform name (see `brand_platforms`). */
	getPlatformGuidance(): Record<string, { content: string; updatedAt: number }> {
		const rows = [
			...this.db.exec<{ platform: string; content: string; updated_at: number }>(
				"SELECT platform, content, updated_at FROM brand_platforms ORDER BY platform",
			),
		];
		return Object.fromEntries(rows.map((row) => [row.platform, { content: row.content, updatedAt: row.updated_at }]));
	}

	/** Inserts bundled defaults only where nothing is stored yet. */
	seedPlatformGuidance(guidance: Record<string, string>, now = Date.now()): void {
		for (const [platform, content] of Object.entries(guidance)) {
			this.db.exec(
				"INSERT INTO brand_platforms (platform, content, updated_at) VALUES (?, ?, ?) ON CONFLICT (platform) DO NOTHING",
				platform,
				content,
				now,
			);
		}
	}

	setPlatformGuidance(platform: string, content: string, now = Date.now()): void {
		this.db.exec(
			"INSERT INTO brand_platforms (platform, content, updated_at) VALUES (?, ?, ?) ON CONFLICT (platform) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at",
			platform,
			content,
			now,
		);
	}

	clearPlatformGuidance(platform: string): void {
		this.db.exec("DELETE FROM brand_platforms WHERE platform = ?", platform);
	}

	/** Replaces the whole set: platforms absent from `guidance` are removed. */
	replacePlatformGuidance(guidance: Record<string, string>, now = Date.now()): void {
		for (const platform of Object.keys(this.getPlatformGuidance())) {
			if (!(platform in guidance)) this.clearPlatformGuidance(platform);
		}
		for (const [platform, content] of Object.entries(guidance)) this.setPlatformGuidance(platform, content, now);
	}

	/**
	 * Claims a scheduled occurrence. A slot is executed once: a completed slot is
	 * refused, a live run is refused, and a failed or stale run is retried.
	 */
	claimSlot(input: { runId: string; slotKey: string; trigger: RunTrigger; now?: number }): ClaimResult {
		const now = input.now ?? Date.now();
		const existing = [...this.db.exec<{ id: string; status: RunStatus; started_at: number }>(
			"SELECT id, status, started_at FROM runs WHERE slot_key = ?",
			input.slotKey,
		)][0];

		if (!existing) {
			this.db.exec(
				"INSERT INTO runs (id, slot_key, trigger, status, started_at, attempts) VALUES (?, ?, ?, 'running', ?, 1)",
				input.runId,
				input.slotKey,
				input.trigger,
				now,
			);
			return { claimed: true, runId: input.runId };
		}
		if (existing.status === "completed") return { claimed: false, reason: "slot already completed" };
		if (existing.status === "running" && now - existing.started_at < STALE_RUN_MS) {
			return { claimed: false, reason: "slot is already running" };
		}
		this.db.exec(
			"UPDATE runs SET status = 'running', started_at = ?, attempts = attempts + 1, error = NULL WHERE id = ?",
			now,
			existing.id,
		);
		return { claimed: true, runId: existing.id };
	}

	getRun(slotKey: string): RunRecord | undefined {
		const row = [...this.db.exec<{ id: string; slot_key: string; trigger: RunTrigger; status: RunStatus; started_at: number; finished_at: number | null; attempts: number; error: string | null; stats: string | null }>(
			"SELECT * FROM runs WHERE slot_key = ?",
			slotKey,
		)][0];
		return row ? toRunRecord(row) : undefined;
	}

	listRuns(limit = 10): RunRecord[] {
		return [...this.db.exec<Parameters<typeof toRunRecord>[0]>("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?", limit)].map(
			toRunRecord,
		);
	}

	completeRun(runId: string, input: { status: Exclude<RunStatus, "running">; stats?: RunStats; error?: string; now?: number }): void {
		this.db.exec(
			"UPDATE runs SET status = ?, finished_at = ?, stats = ?, error = ? WHERE id = ?",
			input.status,
			input.now ?? Date.now(),
			input.stats ? JSON.stringify(input.stats) : null,
			input.error ?? null,
			runId,
		);
	}

	recordContent(runId: string, items: ContentItem[], now = Date.now()): void {
		for (const item of items) {
			this.db.exec(
				"INSERT INTO content_items (run_id, topic, payload, created_at) VALUES (?, ?, ?, ?)",
				runId,
				item.topic,
				JSON.stringify(item),
				now,
			);
		}
	}

	/**
	 * Newest ideas first. The stored `payload` is the full content item written by
	 * `recordContent`, so the angle's reason is recovered from it instead of a
	 * column of its own; rows without a readable reason simply carry none.
	 */
	recentContent(sinceMs: number, limit = 20): RecentContentRow[] {
		return [...this.db.exec<{ topic: string; created_at: number; run_id: string; payload: string | null }>(
			"SELECT topic, created_at, run_id, payload FROM content_items WHERE created_at >= ? ORDER BY created_at DESC LIMIT ?",
			sinceMs,
			limit,
		)].map((row) => ({
			topic: row.topic,
			createdAt: row.created_at,
			runId: row.run_id,
			reason: reasonFromPayload(row.payload),
		}));
	}

	/**
	 * The idea at `itemIndex` of a run's delivered package: the order is the one
	 * the email used, so the index in a feedback link addresses the same idea.
	 */
	contentItem(runId: string, itemIndex: number): { topic: string; platforms: string[] } | undefined {
		const row = [...this.db.exec<{ topic: string; payload: string | null }>(
			"SELECT topic, payload FROM content_items WHERE run_id = ? ORDER BY id LIMIT 1 OFFSET ?",
			runId,
			Math.max(0, itemIndex),
		)][0];
		if (!row) return undefined;
		const parsed = row.payload ? safeJson(row.payload) : undefined;
		const platforms =
			typeof parsed === "object" && parsed !== null && typeof (parsed as { platforms?: unknown }).platforms === "object"
				? Object.keys((parsed as { platforms?: Record<string, unknown> }).platforms ?? {})
				: [];
		return { topic: row.topic, platforms };
	}

	recordFeedback(record: Omit<FeedbackRecord, "id">): void {
		this.db.exec(
			"INSERT INTO feedback (run_id, item_index, topic, platform, verdict, note, better, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
			record.runId,
			record.itemIndex,
			record.topic,
			record.platform ?? null,
			record.verdict,
			record.note ?? null,
			record.better ?? null,
			record.createdAt,
		);
	}

	/** Feedback newest first: the most recent corrections are the ones that still apply. */
	recentFeedback(limit = 10): FeedbackRecord[] {
		return [...this.db.exec<{
			id: number;
			run_id: string;
			item_index: number;
			topic: string;
			platform: string | null;
			verdict: string;
			note: string | null;
			better: string | null;
			created_at: number;
		}>("SELECT * FROM feedback ORDER BY created_at DESC, id DESC LIMIT ?", limit)].map((row) => ({
			id: row.id,
			runId: row.run_id,
			itemIndex: row.item_index,
			topic: row.topic,
			platform: row.platform && isPlatform(row.platform) ? row.platform : undefined,
			verdict: row.verdict === "good" ? "good" : "bad",
			note: row.note ?? undefined,
			better: row.better ?? undefined,
			createdAt: row.created_at,
		}));
	}

	recordMedia(record: MediaRecord): void {
		this.db.exec(
			"INSERT INTO media (key, content_type, size, run_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET content_type = excluded.content_type, size = excluded.size",
			record.key,
			record.contentType,
			record.size,
			record.runId,
			record.createdAt,
		);
	}

	getMedia(key: string): MediaRecord | undefined {
		const row = [...this.db.exec<{ key: string; content_type: string; size: number; run_id: string; created_at: number }>(
			"SELECT * FROM media WHERE key = ?",
			key,
		)][0];
		return row
			? { key: row.key, contentType: row.content_type, size: row.size, runId: row.run_id, createdAt: row.created_at }
			: undefined;
	}

	log(runId: string, level: "info" | "warn" | "error", event: string, data?: unknown, now = Date.now()): void {
		this.db.exec(
			"INSERT INTO run_logs (run_id, ts, level, event, data) VALUES (?, ?, ?, ?, ?)",
			runId,
			now,
			level,
			event,
			data === undefined ? null : JSON.stringify(data),
		);
	}

	recentLogs(limit = 50): { runId: string; ts: number; level: string; event: string; data?: unknown }[] {
		return [...this.db.exec<{ run_id: string; ts: number; level: string; event: string; data: string | null }>(
			"SELECT * FROM run_logs ORDER BY id DESC LIMIT ?",
			limit,
		)].map((row) => ({
			runId: row.run_id,
			ts: row.ts,
			level: row.level,
			event: row.event,
			data: row.data ? safeJson(row.data) : undefined,
		}));
	}
}

function safeJson(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

/** The `reason` of a stored content item, or undefined when it cannot be read. */
function reasonFromPayload(payload: string | null): string | undefined {
	if (!payload) return undefined;
	const parsed = safeJson(payload);
	if (typeof parsed !== "object" || parsed === null) return undefined;
	const reason = (parsed as { reason?: unknown }).reason;
	return typeof reason === "string" && reason.trim() ? reason.trim() : undefined;
}

function toRunRecord(row: {
	id: string;
	slot_key: string;
	trigger: RunTrigger;
	status: RunStatus;
	started_at: number;
	finished_at: number | null;
	attempts: number;
	error: string | null;
	stats: string | null;
}): RunRecord {
	return {
		id: row.id,
		slotKey: row.slot_key,
		trigger: row.trigger,
		status: row.status,
		startedAt: row.started_at,
		finishedAt: row.finished_at ?? undefined,
		attempts: row.attempts,
		error: row.error ?? undefined,
		stats: row.stats ? (safeJson(row.stats) as RunStats) : undefined,
	};
}
