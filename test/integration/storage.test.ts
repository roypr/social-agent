import { env } from "cloudflare:workers";
import { runInDurableObject, reset } from "cloudflare:test";
import { afterAll, describe, expect, it } from "vitest";
import { Repository, STALE_RUN_MS, sqlAdapter } from "../../src/storage";

const stub = env.AGENT.getByName(`storage-test-${crypto.randomUUID()}`);

/** Runs `callback` against a fresh Repository over this object's real SQLite. */
function withRepo<T>(callback: (repo: Repository, sql: SqlStorage) => T | Promise<T>): Promise<T> {
	return runInDurableObject(stub, (_, state) => {
		const repo = new Repository(sqlAdapter(state.storage.sql));
		repo.init();
		return callback(repo, state.storage.sql);
	});
}

afterAll(async () => {
	await reset();
});

describe("Repository on Durable Object SQLite", () => {
	it("creates its schema idempotently and seeds the brand once", async () => {
		await withRepo((repo) => {
			repo.init();
			repo.seedBrand("# Brand profile\nfirst", 1000);
			repo.seedBrand("# Brand profile\nsecond", 2000);
			expect(repo.getBrand()).toEqual({ content: "# Brand profile\nfirst", updatedAt: 1000 });

			repo.setBrand("# Brand profile\nupdated", 3000);
			expect(repo.getBrand()).toEqual({ content: "# Brand profile\nupdated", updatedAt: 3000 });
		});
	});

	it("stores platform guidance separately and replaces it as a whole", async () => {
		await withRepo((repo) => {
			repo.seedPlatformGuidance({ linkedin: "first", facebook: "keep" }, 1000);
			repo.seedPlatformGuidance({ linkedin: "second" }, 2000);
			expect(repo.getPlatformGuidance().linkedin).toEqual({ content: "first", updatedAt: 1000 });

			repo.setPlatformGuidance("linkedin", "edited", 3000);
			expect(repo.getPlatformGuidance().linkedin).toEqual({ content: "edited", updatedAt: 3000 });

			// Replacing from a brand document drops platforms the document left out.
			repo.replacePlatformGuidance({ reddit: "plain title" }, 4000);
			expect(repo.getPlatformGuidance()).toEqual({ reddit: { content: "plain title", updatedAt: 4000 } });

			repo.clearPlatformGuidance("reddit");
			expect(repo.getPlatformGuidance()).toEqual({});
		});
	});

	it("claims a slot once, refuses a live duplicate and retries a failed run", async () => {
		await withRepo((repo) => {
			const now = 10_000_000;
			expect(repo.claimSlot({ runId: "run_1", slotKey: "2026-12-08-morning", trigger: "schedule", now })).toEqual({
				claimed: true,
				runId: "run_1",
			});

			// A second execution of the same slot while the first is running is refused.
			expect(repo.claimSlot({ runId: "run_2", slotKey: "2026-12-08-morning", trigger: "schedule", now: now + 1_000 })).toEqual({
				claimed: false,
				reason: "slot is already running",
			});

			// After a failure the slot may be retried, reusing the same row.
			repo.completeRun("run_1", { status: "failed", error: "model error", now: now + 2_000 });
			const retry = repo.claimSlot({ runId: "run_3", slotKey: "2026-12-08-morning", trigger: "schedule", now: now + 3_000 });
			expect(retry).toEqual({ claimed: true, runId: "run_1" });
			expect(repo.getRun("2026-12-08-morning")?.attempts).toBe(2);

			// A completed slot never runs again.
			repo.completeRun("run_1", { status: "completed", now: now + 4_000 });
			expect(repo.claimSlot({ runId: "run_4", slotKey: "2026-12-08-morning", trigger: "schedule", now: now + 5_000 })).toEqual({
				claimed: false,
				reason: "slot already completed",
			});
		});
	});

	it("takes over a run that has been running for too long", async () => {
		await withRepo((repo) => {
			const now = 20_000_000;
			repo.claimSlot({ runId: "run_stale", slotKey: "2026-12-08-evening", trigger: "schedule", now });
			const takeover = repo.claimSlot({ runId: "run_new", slotKey: "2026-12-08-evening", trigger: "schedule", now: now + STALE_RUN_MS + 1 });
			expect(takeover).toEqual({ claimed: true, runId: "run_stale" });
		});
	});

	it("stores run stats, content history and media metadata", async () => {
		await withRepo((repo) => {
			repo.claimSlot({ runId: "run_hist", slotKey: "2026-12-07-morning", trigger: "schedule", now: 50_000 });
			repo.recordContent(
				"run_hist",
				[
					{
						topic: "AI billing at the counter",
						reason: "reason",
						sources: [{ title: "t", url: "https://example.com/a" }],
						platforms: { linkedin: { caption: "c", hashtags: [] } },
						image_prompt: "prompt",
						alt_text: "alt",
					},
				],
				50_500,
			);
			repo.recordMedia({ key: "generated/run_hist/1.png", contentType: "image/png", size: 42, runId: "run_hist", createdAt: 50_600 });
			repo.completeRun("run_hist", {
				status: "completed",
				now: 51_000,
				stats: { durationMs: 1000, toolCalls: 4, inputTokens: 100, outputTokens: 50, costUsd: 0.01, items: 1, images: 1, models: ["m"] },
			});
			repo.log("run_hist", "info", "email_sent", { recipients: ["a@b.c"] });

			const run = repo.getRun("2026-12-07-morning");
			expect(run?.status).toBe("completed");
			expect(run?.stats).toMatchObject({ toolCalls: 4, images: 1, models: ["m"] });

			// The stored payload is the full item, so the reason comes back with the topic.
			expect(repo.recentContent(0)).toEqual([
				{ topic: "AI billing at the counter", createdAt: 50_500, runId: "run_hist", reason: "reason" },
			]);
			// History is windowed by time.
			expect(repo.recentContent(50_501)).toEqual([]);

			expect(repo.getMedia("generated/run_hist/1.png")).toMatchObject({ size: 42, contentType: "image/png", runId: "run_hist" });
			expect(repo.getMedia("missing.png")).toBeUndefined();

			const logs = repo.recentLogs(5);
			expect(logs[0]).toMatchObject({ runId: "run_hist", event: "email_sent", data: { recipients: ["a@b.c"] } });
			expect(repo.listRuns(5).map((entry) => entry.id)).toContain("run_hist");

			// The delivered idea is addressable by run and index, which is what a
			// feedback link points at.
			expect(repo.contentItem("run_hist", 0)).toEqual({ topic: "AI billing at the counter", platforms: ["linkedin"] });
			expect(repo.contentItem("run_hist", 1)).toBeUndefined();
			expect(repo.contentItem("run_missing", 0)).toBeUndefined();
		});
	});

	it("stores feedback against the idea it was about, newest first", async () => {
		await withRepo((repo) => {
			repo.recordFeedback({
				runId: "run_1",
				itemIndex: 0,
				topic: "AI billing at the counter",
				verdict: "bad",
				note: "Too hypey.",
				better: "We cut the queue from four minutes to forty seconds.",
				createdAt: 1_000,
			});
			repo.recordFeedback({ runId: "run_1", itemIndex: 1, topic: "Inventory accuracy", platform: "reddit", verdict: "good", createdAt: 2_000 });

			const recent = repo.recentFeedback(10);
			expect(recent.map((entry) => [entry.topic, entry.verdict, entry.createdAt])).toEqual([
				["Inventory accuracy", "good", 2_000],
				["AI billing at the counter", "bad", 1_000],
			]);
			expect(recent[0].platform).toBe("reddit");
			// Absent columns come back as absent, not as empty strings.
			expect(recent[0].note).toBeUndefined();
			expect(recent[1].better).toContain("forty seconds");
			expect(repo.recentFeedback(1)).toHaveLength(1);
		});
	});
});
