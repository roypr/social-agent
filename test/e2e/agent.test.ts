import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ENABLED = (env as unknown as Record<string, string>).RUN_E2E === "1";

/**
 * The whole product in one test: a manual run that researches live feeds, calls
 * the real model, generates images, stores them in R2 and sends the email.
 * Requires OpenRouter credit and a reachable SMTP server.
 */
describe.skipIf(!ENABLED)("end-to-end content run", () => {
	it(
		"delivers a complete package from research through email",
		async () => {
			const agent = env.AGENT.getByName(`e2e-run-${crypto.randomUUID()}`);
			const outcome = await agent.runNow("morning");

			console.log("outcome:", JSON.stringify(outcome, null, 2));
			expect(outcome.status).toBe("completed");
			expect(outcome.items).toBeGreaterThanOrEqual(1);

			const status = await agent.status();
			const run = status.runs[0];
			expect(run.status).toBe("completed");
			expect(run.stats?.items).toBeGreaterThanOrEqual(1);
			expect(run.stats?.toolCalls).toBeGreaterThanOrEqual(2);
			expect(run.stats?.durationMs).toBeGreaterThan(0);
			expect(run.stats?.models.length).toBeGreaterThan(0);

			// The email was accepted by the SMTP server.
			expect(status.logs.some((log) => log.event === "email_sent")).toBe(true);
			// A failed image must be reported, not swallowed.
			if (outcome.images === 0) expect(outcome.notes.join(" ")).toMatch(/Image (generation|upload) failed/);
		},
		300_000,
	);
});
