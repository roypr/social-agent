import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { loadSmtpConfig } from "../../src/config";
import { sendSmtpEmail } from "../../src/lib/smtp";

const ENABLED = (env as unknown as Record<string, string>).RUN_E2E === "1";

describe.skipIf(!ENABLED)("live SMTP delivery", () => {
	it("sends a real message through the configured SMTP server", async () => {
		const config = loadSmtpConfig(env);
		const result = await sendSmtpEmail(config, {
			to: config.to,
			subject: `Social agent SMTP check ${new Date().toISOString()}`,
			text: "This is an automated end-to-end check from the social content agent.",
			html: "<p>This is an automated end-to-end check from the <strong>social content agent</strong>.</p>",
		});
		expect(result.attempts).toBe(1);
		expect(result.recipients).toEqual(config.to);
	}, 60_000);
});
