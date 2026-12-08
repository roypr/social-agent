/**
 * SMTP delivery through `worker-mailer`, which speaks SMTP over Cloudflare TCP
 * sockets (STARTTLS on 587). Kept behind this interface so the rest of the
 * system never depends on the transport.
 */

import { LogLevel, WorkerMailer } from "worker-mailer";
import type { SmtpConfig } from "../config";

export interface EmailMessage {
	to: string[];
	subject: string;
	html: string;
	text: string;
}

export interface MailerLike {
	send(options: {
		from: { name?: string; email: string };
		to: { email: string }[];
		subject: string;
		html?: string;
		text?: string;
	}): Promise<void>;
	close(error?: Error): Promise<void>;
}

export type ConnectFn = (options: Parameters<typeof WorkerMailer.connect>[0]) => Promise<MailerLike>;

export interface SendResult {
	attempts: number;
	recipients: string[];
}

/** Connection-level failures worth retrying; permanent SMTP rejections are not. */
const TRANSIENT_SMTP = /timeout|timed out|econnreset|closed|socket|network|temporar|4\d\d/i;

export async function sendSmtpEmail(
	config: SmtpConfig,
	message: EmailMessage,
	options: { retries?: number; delayMs?: number; connect?: ConnectFn } = {},
): Promise<SendResult> {
	const { retries = 2, delayMs = 1_000, connect = WorkerMailer.connect as unknown as ConnectFn } = options;
	if (message.to.length === 0) throw new Error("sendSmtpEmail requires at least one recipient");

	let lastError: unknown;
	for (let attempt = 1; attempt <= retries + 1; attempt++) {
		let mailer: MailerLike | undefined;
		try {
			mailer = await connect({
				host: config.host,
				port: config.port,
				secure: config.port === 465,
				startTls: config.port !== 465,
				credentials: { username: config.username, password: config.password },
				authType: ["plain", "login"],
				logLevel: LogLevel.ERROR,
				socketTimeoutMs: 20_000,
				responseTimeoutMs: 20_000,
			});
			await mailer.send({
				from: { name: "Social Content Agent", email: config.from },
				to: message.to.map((email) => ({ email })),
				subject: message.subject,
				html: message.html,
				text: message.text,
			});
			await mailer.close();
			return { attempts: attempt, recipients: message.to };
		} catch (error) {
			lastError = error;
			await mailer?.close(error instanceof Error ? error : undefined).catch(() => undefined);
			const text = error instanceof Error ? error.message : String(error);
			const canRetry = attempt <= retries && TRANSIENT_SMTP.test(text);
			if (!canRetry) break;
			await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
		}
	}
	throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
