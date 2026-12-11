/**
 * Typed access to Worker bindings and secrets, plus the runtime configuration
 * that is safe to change per environment. Everything here is pure so it can be
 * unit tested without a Worker.
 */

import type { SocialAgent } from "./agent";

export interface Env {
	/** Durable Object namespace holding the single persistent agent. */
	AGENT: DurableObjectNamespace<SocialAgent>;
	/** Private R2 bucket for generated images. Absent only where R2 is not enabled. */
	MEDIA?: R2Bucket;

	OPENROUTER_API_KEY: string;

	SMTP_HOST: string;
	SMTP_PORT: string;
	SMTP_USERNAME: string;
	SMTP_PASSWORD: string;
	SMTP_FROM: string;
	SMTP_TO: string;

	/** HMAC key for expiring media download links. */
	DOWNLOAD_SIGNING_SECRET: string;

	/** Bearer token guarding the operational HTTP routes (/run, /brand, /status). */
	ADMIN_TOKEN: string;

	// `vars` from wrangler.jsonc. Optional so tests can supply a subset.
	AGENT_NAME?: string;
	TEXT_MODEL?: string;
	REVIEW_MODEL?: string;
	IMAGE_MODEL?: string;
	IMAGE_MODEL_FALLBACKS?: string;
	MAX_OUTPUT_TOKENS?: string;
	MAX_TURNS?: string;
	HISTORY_DAYS?: string;
	MAX_PACKAGE_ITEMS?: string;
	INDUSTRY_FEEDS?: string;
	PUBLIC_BASE_URL?: string;
}

export interface AppConfig {
	agentName: string;
	textModel: string;
	reviewModel: string;
	/** Tried in order; a model unavailable in the region fails over to the next. */
	imageModels: string[];
	/** Upper bound on completion tokens per model request (protects the account balance). */
	maxOutputTokens: number;
	/** Tool rounds one agent run may take. */
	maxTurns: number;
	historyDays: number;
	maxPackageItems: number;
	industryFeeds: string[];
	publicBaseUrl: string;
}

const DEFAULTS = {
	agentName: "social-agent",
	textModel: "anthropic/claude-haiku-5.5",
	reviewModel: "anthropic/claude-haiku-5.5",
	imageModel: "recraft/recraft-v4.1-flash",
	imageFallbacks: ["black-forest-labs/flux-3-image-klein", "meta/muse-image"],
	maxOutputTokens: 8192,
	maxTurns: 12,
	historyDays: 14,
	maxPackageItems: 3,
};

function positiveInt(value: string | undefined, fallback: number): number {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function csv(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
}

export function loadConfig(env: Partial<Env>): AppConfig {
	const imageModels = [
		env.IMAGE_MODEL?.trim() || DEFAULTS.imageModel,
		...(env.IMAGE_MODEL_FALLBACKS ? csv(env.IMAGE_MODEL_FALLBACKS) : DEFAULTS.imageFallbacks),
	];
	return {
		agentName: env.AGENT_NAME?.trim() || DEFAULTS.agentName,
		textModel: env.TEXT_MODEL?.trim() || DEFAULTS.textModel,
		reviewModel: env.REVIEW_MODEL?.trim() || DEFAULTS.textModel || DEFAULTS.reviewModel,
		imageModels: [...new Set(imageModels)],
		maxOutputTokens: positiveInt(env.MAX_OUTPUT_TOKENS, DEFAULTS.maxOutputTokens),
		maxTurns: positiveInt(env.MAX_TURNS, DEFAULTS.maxTurns),
		historyDays: positiveInt(env.HISTORY_DAYS, DEFAULTS.historyDays),
		maxPackageItems: positiveInt(env.MAX_PACKAGE_ITEMS, DEFAULTS.maxPackageItems),
		industryFeeds: csv(env.INDUSTRY_FEEDS),
		publicBaseUrl: (env.PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, ""),
	};
}

export interface SmtpConfig {
	host: string;
	port: number;
	username: string;
	password: string;
	from: string;
	to: string[];
}

/**
 * Reads SMTP secrets and fails loudly: a scheduled run that cannot email the
 * package has no useful outcome, so a missing secret must surface as an error
 * in the run log rather than a silently skipped delivery.
 */
export function loadSmtpConfig(env: Partial<Env>): SmtpConfig {
	const missing = (["SMTP_HOST", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_TO"] as const).filter(
		(key) => !env[key]?.trim(),
	);
	if (missing.length > 0) throw new Error(`Missing SMTP configuration: ${missing.join(", ")}`);

	const port = positiveInt(env.SMTP_PORT, 587);
	const to = csv(env.SMTP_TO);
	if (to.length === 0) throw new Error("SMTP_TO must contain at least one recipient");

	return {
		host: env.SMTP_HOST!.trim(),
		port,
		username: env.SMTP_USERNAME!.trim(),
		password: env.SMTP_PASSWORD!,
		from: env.SMTP_FROM!.trim(),
		to,
	};
}

export function requireSigningSecret(env: Partial<Env>): string {
	const secret = env.DOWNLOAD_SIGNING_SECRET?.trim();
	if (!secret || secret.length < 16) throw new Error("DOWNLOAD_SIGNING_SECRET must be set (16+ characters)");
	return secret;
}

export function requireOpenRouterKey(env: Partial<Env>): string {
	const key = env.OPENROUTER_API_KEY?.trim();
	if (!key) throw new Error("OPENROUTER_API_KEY must be set");
	return key;
}
