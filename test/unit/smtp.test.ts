import { describe, expect, it, vi } from "vitest";
import { sendSmtpEmail, type ConnectFn, type MailerLike } from "../../src/lib/smtp";
import { loadConfig, loadSmtpConfig, requireOpenRouterKey, requireSigningSecret } from "../../src/config";

const config = {
	host: "smtp.example.com",
	port: 587,
	username: "user",
	password: "pass",
	from: "agent@example.com",
	to: ["owner@example.com", "second@example.com"],
};

const message = { to: config.to, subject: "Subject", html: "<p>hi</p>", text: "hi" };

function mailer(): MailerLike & { send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> } {
	return { send: vi.fn(async () => undefined), close: vi.fn(async () => undefined) } as never;
}

describe("sendSmtpEmail", () => {
	it("connects with STARTTLS, sends to every recipient and closes", async () => {
		const instance = mailer();
		const connect = vi.fn(async () => instance) as unknown as ConnectFn;

		const result = await sendSmtpEmail(config, message, { connect });

		expect(result).toEqual({ attempts: 1, recipients: config.to });
		expect(connect).toHaveBeenCalledWith(
			expect.objectContaining({ host: "smtp.example.com", port: 587, secure: false, startTls: true, authType: ["plain", "login"] }),
		);
		expect(instance.send).toHaveBeenCalledWith(
			expect.objectContaining({
				from: { name: "Social Content Agent", email: "agent@example.com" },
				to: [{ email: "owner@example.com" }, { email: "second@example.com" }],
				subject: "Subject",
			}),
		);
		expect(instance.close).toHaveBeenCalled();
	});

	it("uses implicit TLS on port 465", async () => {
		const connect = vi.fn(async () => mailer()) as unknown as ConnectFn;
		await sendSmtpEmail({ ...config, port: 465 }, message, { connect });
		expect(connect).toHaveBeenCalledWith(expect.objectContaining({ secure: true, startTls: false }));
	});

	it("retries transient connection failures", async () => {
		let attempt = 0;
		const connect = vi.fn(async () => {
			attempt++;
			if (attempt === 1) throw new Error("socket closed unexpectedly");
			return mailer();
		}) as unknown as ConnectFn;

		const result = await sendSmtpEmail(config, message, { connect, retries: 2, delayMs: 1 });
		expect(result.attempts).toBe(2);
		expect(connect).toHaveBeenCalledTimes(2);
	});

	it("does not retry a permanent rejection", async () => {
		const connect = vi.fn(async () => {
			const instance = mailer();
			instance.send.mockRejectedValue(new Error("550 5.1.1 mailbox unavailable"));
			return instance;
		}) as unknown as ConnectFn;

		await expect(sendSmtpEmail(config, message, { connect, retries: 3, delayMs: 1 })).rejects.toThrow(/550/);
		expect(connect).toHaveBeenCalledTimes(1);
	});

	it("gives up after the retry budget and rethrows the last error", async () => {
		const connect = vi.fn(async () => {
			throw new Error("connect timeout");
		}) as unknown as ConnectFn;

		await expect(sendSmtpEmail(config, message, { connect, retries: 1, delayMs: 1 })).rejects.toThrow(/timeout/);
		expect(connect).toHaveBeenCalledTimes(2);
	});

	it("refuses to send to nobody", async () => {
		await expect(sendSmtpEmail(config, { ...message, to: [] }, { connect: (async () => mailer()) as unknown as ConnectFn })).rejects.toThrow(
			/at least one recipient/,
		);
	});
});

describe("configuration", () => {
	it("reads SMTP secrets and splits recipients", () => {
		const smtp = loadSmtpConfig({
			SMTP_HOST: "smtp.example.com",
			SMTP_PORT: "587",
			SMTP_USERNAME: "user",
			SMTP_PASSWORD: "pass",
			SMTP_FROM: "agent@example.com",
			SMTP_TO: "a@example.com, b@example.com",
		});
		expect(smtp).toEqual({ host: "smtp.example.com", port: 587, username: "user", password: "pass", from: "agent@example.com", to: ["a@example.com", "b@example.com"] });
	});

	it("fails loudly when SMTP secrets are missing", () => {
		expect(() => loadSmtpConfig({ SMTP_HOST: "smtp.example.com" })).toThrow(/Missing SMTP configuration/);
		expect(() => loadSmtpConfig({ SMTP_HOST: "h", SMTP_USERNAME: "u", SMTP_PASSWORD: "p", SMTP_FROM: "f@x.com", SMTP_TO: " , " })).toThrow(
			/at least one recipient/,
		);
	});

	it("requires the OpenRouter key and a long enough signing secret", () => {
		expect(requireOpenRouterKey({ OPENROUTER_API_KEY: " sk-or-1 " })).toBe("sk-or-1");
		expect(() => requireOpenRouterKey({})).toThrow(/OPENROUTER_API_KEY/);
		expect(requireSigningSecret({ DOWNLOAD_SIGNING_SECRET: "0123456789abcdef" })).toBe("0123456789abcdef");
		expect(() => requireSigningSecret({ DOWNLOAD_SIGNING_SECRET: "short" })).toThrow(/DOWNLOAD_SIGNING_SECRET/);
	});

	it("parses csv vars and rejects nonsense numbers", () => {
		const config = loadConfig({ INDUSTRY_FEEDS: "https://a/rss, https://b/rss", MAX_TURNS: "0", MAX_PACKAGE_ITEMS: "2" });
		expect(config.industryFeeds).toEqual(["https://a/rss", "https://b/rss"]);
		expect(config.maxTurns).toBe(12);
		expect(config.maxPackageItems).toBe(2);
	});
});
