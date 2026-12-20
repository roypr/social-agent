import { env } from "cloudflare:workers";
import { evictDurableObject, reset, runInDurableObject } from "cloudflare:test";
import { afterAll, describe, expect, it } from "vitest";
import { PLATFORMS } from "../../src/content";
import { localDateKey, SCHEDULES } from "../../src/schedule";
import { Repository, sqlAdapter } from "../../src/storage";

const stub = env.AGENT.getByName(`agent-test-${crypto.randomUUID()}`);

afterAll(async () => {
	await reset();
});

describe("SocialAgent lifecycle", () => {
	it("registers both IST schedules and seeds the brand on first start", async () => {
		const health = await stub.health();
		expect(health.ok).toBe(true);
		expect(health.platforms).toEqual([...PLATFORMS]);
		expect(health.schedules.map((schedule) => schedule.cron).sort()).toEqual([SCHEDULES.evening, SCHEDULES.morning]);
		expect(health.schedules.every((schedule) => typeof schedule.nextRun === "number")).toBe(true);
		expect(health.brandUpdatedAt).toBeGreaterThan(0);
	});

	it("keeps exactly one schedule per slot across restarts (idempotent registration)", async () => {
		const before = await stub.health();
		await evictDurableObject(stub);
		const after = await stub.health();
		expect(after.schedules).toHaveLength(before.schedules.length);
		expect(after.schedules.map((schedule) => schedule.id).sort()).toEqual(before.schedules.map((schedule) => schedule.id).sort());
	});

	it("persists brand edits across eviction", async () => {
		const markdown = "# Brand profile\n\n## Overall tone\nDry and factual.\n";
		const saved = await stub.setBrand(markdown);
		expect(saved.updatedAt).toBeGreaterThan(0);

		await evictDurableObject(stub);
		expect((await stub.getBrand()).trim()).toBe(markdown.trim());
		expect((await stub.health()).brandUpdatedAt).toBe(saved.updatedAt);
	});

	it("persists platform guidance and reports the effective instructions", async () => {
		const markdown =
			"# Brand profile\n\n## Overall tone\nDry and factual.\n\n## Platform guidance\n\n### LinkedIn\nShort and factual.\n";
		const saved = await stub.setBrand(markdown);
		expect(saved.platformGuidanceUpdated).toBe(true);
		await stub.setPlatformGuidance("reddit", "Plain title, no hashtags.");

		await evictDurableObject(stub);

		const profile = await stub.brandProfile();
		expect(profile.markdown).not.toContain("Short and factual.");
		expect(profile.platformGuidance.linkedin.content).toBe("Short and factual.");
		expect(profile.platformGuidance.reddit.content).toBe("Plain title, no hashtags.");
		expect(profile.effective).toContain("### LinkedIn");
		expect(profile.effective).toContain("### Reddit");
	});

});

describe("scheduled occurrence guard", () => {
	it("does not execute a slot that already completed", async () => {
		const subject = env.AGENT.getByName(`agent-dedupe-${crypto.randomUUID()}`);
		const slotKey = `${localDateKey(new Date())}-morning`;

		// Seed a completed occurrence as the scheduler would have left it.
		await runInDurableObject(subject, (_instance, state) => {
			const repo = new Repository(sqlAdapter(state.storage.sql));
			repo.init();
			repo.claimSlot({ runId: "run_seed", slotKey, trigger: "schedule" });
			repo.completeRun("run_seed", { status: "completed" });
		});

		const outcome = await subject.runScheduled("morning");
		expect(outcome.status).toBe("skipped");
		expect(outcome.reason).toBe("slot already completed");
	});

	it("refuses a slot whose run is still in flight", async () => {
		const subject = env.AGENT.getByName(`agent-inflight-${crypto.randomUUID()}`);
		const slotKey = `${localDateKey(new Date())}-evening`;

		await runInDurableObject(subject, (_instance, state) => {
			const repo = new Repository(sqlAdapter(state.storage.sql));
			repo.init();
			repo.claimSlot({ runId: "run_live", slotKey, trigger: "schedule" });
		});

		const outcome = await subject.runScheduled("evening");
		expect(outcome.status).toBe("skipped");
		expect(outcome.reason).toContain("already running");
	});

	it("records a failed run without losing the slot for a retry", async () => {
		// The offline test key makes the model call fail fast: the slot is claimed,
		// the failure is persisted, and the operator sees it in the run log.
		const subject = env.AGENT.getByName(`agent-failure-${crypto.randomUUID()}`);
		const outcome = await subject.runNow("morning");
		expect(outcome.status).toBe("failed");
		expect(outcome.reason).toContain("model_error");

		const status = await subject.status();
		expect(status.runs[0].status).toBe("failed");
		expect(status.runs[0].error).toBeTruthy();
		expect(status.logs.some((log) => log.event === "run_failed")).toBe(true);
	});
});
