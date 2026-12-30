/**
 * The persistent agent: one Durable Object that owns its SQLite state, its Pi
 * harness, its schedules and the content pipeline.
 *
 * Responsibilities kept here:
 * - install the Lifecycle, the Pi harness and the Scheduler;
 * - register the two daily IST runs idempotently;
 * - execute a run exactly once per slot (claim -> pipeline -> record);
 * - expose RPC entry points for operations (`health`, `status`, `runNow`).
 */

import { DurableObject } from "cloudflare:workers";
import { Harness, createRegistry, type EntryRecord } from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { Scheduler } from "agents/schedules";
import brandMarkdown from "brand.md";
import { guidanceFromRows, parseBrandProfile, renderBrandGuide, splitBrandMarkdown } from "./brand";
import type { Platform } from "./content";
import type { FeedbackRecord, FeedbackVerdict } from "./feedback";
import { loadConfig, requireOpenRouterKey, type AppConfig, type Env } from "./config";
import { createObjectStore } from "./lib/objects";
import { createModelGateway } from "./lib/models";
import { summariseTranscript } from "./lib/transcript";
import { runContentPipeline, type AgentRunInput, type AgentRunResult, type ContentAgent, type PipelineOutcome } from "./pipeline";
import { SCHEDULES, slotKey, type RunSlot } from "./schedule";
import { Repository, type RunRecord } from "./storage";
import { createToolExtension } from "./tools/registry";
import type { MutableModels } from "@earendil-works/pi-ai/models";
import { sqlAdapter } from "./storage";
import { modelRef, piModel } from "./lib/models";

interface ScheduledPayload {
	slot: RunSlot;
}

export interface AgentHealth {
	ok: boolean;
	name: string;
	/** Platforms runs currently write posts for (the PLATFORMS var). */
	platforms: string[];
	brandUpdatedAt?: number;
	schedules: { id: string; callback: string; cron?: string; nextRun?: number }[];
	lastRun?: RunRecord;
}

export interface AgentStatus extends AgentHealth {
	runs: RunRecord[];
	/** `data` is JSON-encoded so the payload stays RPC-serialisable. */
	logs: { ts: number; level: string; event: string; data?: string }[];
}

/** What `GET /brand` reports: the stored profile plus what a run would actually receive. */
export interface AgentBrand {
	updatedAt: number;
	markdown: string;
	/** Platforms runs currently generate (the PLATFORMS var). */
	platforms: Platform[];
	/** Stored platform guidance, keyed by platform; a missing key means none recorded. */
	platformGuidance: Record<string, { content: string; updatedAt: number }>;
	/** The brand text a run with the current PLATFORMS var sends to the model. */
	effective: string;
}

export class SocialAgent extends DurableObject<Env> {
	private configCache?: AppConfig;
	private modelsCache?: MutableModels;
	/** Serialises runs inside this object: two pipelines never interleave. */
	private queue: Promise<unknown> = Promise.resolve();

	private readonly registry = createRegistry();

	private readonly harness = new PiHarness({
		harness: ({ storage, context, instrument }) =>
			Harness.open(
				storage,
				instrument({
					models: this.models,
					registry: this.registry,
					// Pi retries a failed model request itself, on top of provider retries.
					settings: { retry: { maxRetries: 2, baseDelayMs: 500 } },
					onReport: (report) => console.error("pi_report", JSON.stringify(report)),
				}),
				context,
			),
		defaults: { model: piModel(this.config.textModel) },
		agentName: "social-content-agent",
	});

	private readonly scheduler = new Scheduler({
		callbacks: {
			scheduledRun: (payload: ScheduledPayload) => this.runScheduled(payload.slot),
		},
		retry: { maxAttempts: 3, baseDelayMs: 2_000, maxDelayMs: 30_000 },
		onError: (error) => console.error("schedule_error", error instanceof Error ? error.message : String(error)),
	});

	private readonly lifecycle = Lifecycle.install(this).use(this.scheduler).use(this.harness);

	private get config(): AppConfig {
		this.configCache ??= loadConfig(this.env);
		return this.configCache;
	}

	private get models(): MutableModels {
		this.modelsCache ??= createModelGateway({
			apiKey: requireOpenRouterKey(this.env),
			maxOutputTokens: this.config.maxOutputTokens,
		});
		return this.modelsCache;
	}

	private get repo(): Repository {
		return new Repository(sqlAdapter(this.ctx.storage.sql));
	}

	/**
	 * Runs on every object start, including after eviction. Creating the two
	 * cron schedules here keeps them registered without duplicating rows
	 * (`idempotent` defaults to true for cron schedules).
	 */
	async onStart(): Promise<void> {
		const repo = this.repo;
		repo.init();
		const seeded = splitBrandMarkdown(brandMarkdown);
		repo.seedBrand(seeded.base);
		repo.seedPlatformGuidance(seeded.platformGuidance);
		for (const slot of Object.keys(SCHEDULES) as RunSlot[]) {
			await this.scheduler.set(SCHEDULES[slot], "scheduledRun", { slot }, { idempotent: true });
		}
	}

	/** The agent loop used by the pipeline: one fresh Pi session per run. */
	private readonly contentAgent: ContentAgent = {
		run: async (input: AgentRunInput): Promise<AgentRunResult> => {
			const extension = createToolExtension(input.toolContext);
			this.registry.install(extension);
			try {
				const session = await this.harness.sessions.create({
					agent: {
						model: { provider: "openrouter", modelId: this.config.textModel },
						instructions: input.instructions,
						maxTurns: input.maxTurns,
					},
				});
				const response = await session.prompt(input.prompt, { operationId: input.runId });
				const summary = summariseTranscript(response.messages as readonly EntryRecord[]);
				return {
					status: response.status,
					reason: response.reason,
					text: response.text ?? "",
					tools: input.toolContext.calls,
					submitted: input.toolContext.submitted,
					usage: { inputTokens: summary.inputTokens, outputTokens: summary.outputTokens, costUsd: summary.costUsd },
				};
			} finally {
				// The extension is per run. A run recovered in a *new* object instance
				// (eviction mid-run) therefore fails its next call and ends unanswered;
				// the scheduler then retries the slot with a fresh, fully wired run.
				this.registry.uninstall(extension);
			}
		},
	};

	/** Serialises work inside the object so runs cannot overlap. */
	private enqueue<T>(work: () => Promise<T>): Promise<T> {
		const next = this.queue.then(work, work);
		this.queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	private async execute(runId: string, slot: string): Promise<PipelineOutcome> {
		const started = Date.now();
		const repo = this.repo;
		try {
			const outcome = await runContentPipeline(
				{
					repo,
					config: this.config,
					env: this.env,
					models: this.models,
					store: createObjectStore(this.env),
					agent: this.contentAgent,
					brandFallback: brandMarkdown,
					log: (event, data) => repo.log(runId, "info", event, data),
				},
				{ runId, slot },
			);
			repo.completeRun(runId, { status: "completed", stats: outcome.stats });
			repo.log(runId, "info", "run_completed", { durationMs: Date.now() - started, ...outcome.stats });
			return outcome;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			repo.completeRun(runId, { status: "failed", error: message });
			repo.log(runId, "error", "run_failed", { error: message, durationMs: Date.now() - started });
			throw error;
		}
	}

	/** Scheduler callback: refuses to run the same slot twice. */
	async runScheduled(slot: RunSlot): Promise<PipelineOutcome> {
		return this.enqueue(async () => {
			const now = new Date();
			const key = slotKey(slot, now);
			const claim = this.repo.claimSlot({ runId: `run_${crypto.randomUUID()}`, slotKey: key, trigger: "schedule" });
			if (!claim.claimed || !claim.runId) {
				this.repo.log(`slot_${key}`, "info", "run_skipped", { slot, reason: claim.reason });
				return { runId: claim.runId ?? key, status: "skipped", reason: claim.reason ?? "slot not claimed", items: 0, images: 0, notes: [] };
			}
			this.repo.log(claim.runId, "info", "run_started", { slot, slotKey: key, trigger: "schedule" });
			return this.execute(claim.runId, slot);
		});
	}

	/**
	 * RPC: manual execution (development and operations). Unlike the scheduled
	 * callback this reports a failure instead of throwing, so an operator gets a
	 * readable result rather than an RPC error.
	 */
	async runNow(slot: RunSlot = "morning"): Promise<PipelineOutcome> {
		await this.lifecycle.start();
		return this.enqueue(async () => {
			const key = slotKey("manual", new Date());
			const claim = this.repo.claimSlot({ runId: `run_${crypto.randomUUID()}`, slotKey: key, trigger: "manual" });
			if (!claim.claimed || !claim.runId) {
				return { runId: key, status: "skipped", reason: claim.reason, items: 0, images: 0, notes: [] };
			}
			this.repo.log(claim.runId, "info", "run_started", { slot, slotKey: key, trigger: "manual" });
			try {
				return await this.execute(claim.runId, slot);
			} catch (error) {
				return {
					runId: claim.runId,
					status: "failed",
					reason: error instanceof Error ? error.message : String(error),
					items: 0,
					images: 0,
					notes: [],
				};
			}
		});
	}

	async health(): Promise<AgentHealth> {
		await this.lifecycle.start();
		const repo = this.repo;
		return {
			ok: true,
			name: this.config.agentName,
			platforms: this.config.platforms,
			brandUpdatedAt: repo.getBrand()?.updatedAt,
			schedules: (await this.scheduler.list()).map((schedule) => ({
				id: schedule.id,
				callback: schedule.callback,
				cron: "cron" in schedule ? schedule.cron : undefined,
				nextRun: schedule.time,
			})),
			lastRun: repo.listRuns(1)[0],
		};
	}

	async status(): Promise<AgentStatus> {
		const health = await this.health();
		return {
			...health,
			runs: this.repo.listRuns(10),
			logs: this.repo.recentLogs(20).map((log) => ({
				ts: log.ts,
				level: log.level,
				event: log.event,
				data: log.data === undefined ? undefined : JSON.stringify(log.data),
			})),
		};
	}

	/**
	 * RPC: replace the brand profile without a deploy. A `## Platform guidance`
	 * section in the document replaces the stored platform guidance as a whole;
	 * without that section the platform rows are left untouched.
	 */
	async setBrand(markdown: string): Promise<{ updatedAt: number; platformGuidanceUpdated: boolean }> {
		await this.lifecycle.start();
		const { base, platformGuidance, hasPlatformSection } = splitBrandMarkdown(markdown);
		if (base.trim().length < 20) throw new Error("Brand profile looks empty");
		const updatedAt = Date.now();
		this.repo.setBrand(base, updatedAt);
		if (hasPlatformSection) this.repo.replacePlatformGuidance(platformGuidance, updatedAt);
		this.repo.log("brand", "info", "brand_updated", { length: base.length, platformGuidanceUpdated: hasPlatformSection });
		return { updatedAt, platformGuidanceUpdated: hasPlatformSection };
	}

	async getBrand(): Promise<string> {
		await this.lifecycle.start();
		return this.repo.getBrand()?.content ?? splitBrandMarkdown(brandMarkdown).base;
	}

	/** RPC: the current brand profile, its platform guidance and the text a run would see. */
	async brandProfile(): Promise<AgentBrand> {
		await this.lifecycle.start();
		const stored = this.repo.getBrand();
		const markdown = stored?.content ?? splitBrandMarkdown(brandMarkdown).base;
		const rows = this.repo.getPlatformGuidance();
		const brand = parseBrandProfile(markdown, guidanceFromRows(rows));
		return {
			updatedAt: stored?.updatedAt ?? 0,
			markdown,
			platforms: [...this.config.platforms],
			platformGuidance: rows,
			effective: renderBrandGuide(brand, this.config.platforms),
		};
	}

	/** RPC: every stored platform guidance row, keyed by platform. */
	async platformGuidance(): Promise<Record<string, { content: string; updatedAt: number }>> {
		await this.lifecycle.start();
		return this.repo.getPlatformGuidance();
	}

	/** RPC: set one platform's guidance; empty content clears it. */
	async setPlatformGuidance(platform: Platform, content: string): Promise<{ platform: Platform; updatedAt: number; cleared: boolean }> {
		await this.lifecycle.start();
		const text = content.trim();
		const updatedAt = Date.now();
		if (text) this.repo.setPlatformGuidance(platform, text, updatedAt);
		else this.repo.clearPlatformGuidance(platform);
		this.repo.log("brand", "info", "platform_guidance_updated", { platform, cleared: !text });
		return { platform, updatedAt, cleared: !text };
	}

	/** RPC: what a feedback link points at, or null when the idea is not in history. */
	async feedbackTarget(runId: string, itemIndex: number): Promise<{ topic: string; platforms: string[] } | null> {
		await this.lifecycle.start();
		return this.repo.contentItem(runId, itemIndex) ?? null;
	}

	/**
	 * RPC: store the owner's reaction to one idea of a delivered package. The
	 * topic is read from history rather than the request, so a feedback link can
	 * only ever comment on an idea that was actually sent.
	 */
	async recordFeedback(input: {
		runId: string;
		itemIndex: number;
		verdict: FeedbackVerdict;
		platform?: Platform;
		note?: string;
		better?: string;
	}): Promise<FeedbackRecord> {
		await this.lifecycle.start();
		const target = this.repo.contentItem(input.runId, input.itemIndex);
		if (!target) throw new Error("Unknown content item: that idea is no longer in the history");
		const record = {
			runId: input.runId,
			itemIndex: input.itemIndex,
			topic: target.topic,
			platform: input.platform,
			verdict: input.verdict,
			note: input.note,
			better: input.better,
			createdAt: Date.now(),
		};
		this.repo.recordFeedback(record);
		this.repo.log(input.runId, "info", "feedback_recorded", {
			itemIndex: input.itemIndex,
			topic: target.topic,
			platform: input.platform ?? null,
			verdict: input.verdict,
		});
		// The id is not read back by the caller; the sorted feed is.
		return { id: 0, ...record };
	}

	/** RPC: recent feedback, newest first. */
	async listFeedback(limit = 20): Promise<FeedbackRecord[]> {
		await this.lifecycle.start();
		return this.repo.recentFeedback(limit);
	}
}
