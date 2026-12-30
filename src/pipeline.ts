/**
 * The content pipeline: everything that must happen reliably after (and around)
 * the agent's research and writing.
 *
 * The agent decides *what* to publish; this module decides *how it is
 * delivered*: quality review, image generation, object storage, signed links,
 * email and history. Delivery logic lives here so it can be tested without a model.
 */

import type { MutableModels } from "@earendil-works/pi-ai/models";
import { guidanceFromRows, parseBrandProfile, splitBrandMarkdown, type BrandProfile } from "./brand";
import { loadSmtpConfig, type AppConfig, type Env, type SmtpConfig } from "./config";
import { findRepetitiveTopics, PLATFORMS, type ContentItem, type ContentPackage } from "./content";
import { renderEmail, platformLabel, type EmailItem, type EmailPlatformPost } from "./email/template";
import type { ObjectStore } from "./lib/objects";
import { completeText, generateImage, getTextModel, type GeneratedImage } from "./lib/models";
import { signFeedbackUrl, signMediaUrl } from "./lib/signing";
import { sendSmtpEmail, type SendResult } from "./lib/smtp";
import type { Repository, RunStats } from "./storage";
import {
	buildInstructions,
	buildRunPrompt,
	feedbackSection,
	formatRecentTopic,
	type RecentTopicContext,
	type RecentTopicInput,
} from "./prompt";
import type { FeedbackRecord } from "./feedback";
import type { ToolCallRecord, ToolContext } from "./tools/registry";

export interface AgentRunInput {
	runId: string;
	slot: string;
	instructions: string;
	prompt: string;
	/** Run-scoped tools and the package they capture. */
	toolContext: ToolContext;
	maxTurns: number;
}

export interface AgentRunResult {
	status: "done" | "unanswered";
	reason?: string;
	text: string;
	tools: ToolCallRecord[];
	submitted?: ContentPackage;
	usage: { inputTokens: number; outputTokens: number; costUsd: number };
}

/** The agent loop, injected so the pipeline can be tested without a model. */
export interface ContentAgent {
	run(input: AgentRunInput): Promise<AgentRunResult>;
}

export interface PipelineDeps {
	repo: Repository;
	config: AppConfig;
	env: Partial<Env>;
	models: MutableModels;
	/** Missing only where object storage is not configured; images are then skipped and reported. */
	store?: ObjectStore;
	agent: ContentAgent;
	/** Used to seed the brand profile on a fresh object. */
	brandFallback?: string;
	now?: () => number;
	sendEmail?: (config: SmtpConfig, message: { to: string[]; subject: string; html: string; text: string }) => Promise<SendResult>;
	log?: (event: string, data?: unknown) => void;
	/** Disable the extra review model call (used by fast integration tests). */
	skipReview?: boolean;
}

export interface PipelineOutcome {
	runId: string;
	status: "completed" | "failed" | "skipped";
	reason?: string;
	items: number;
	images: number;
	notes: string[];
	stats?: RunStats;
}

const DEFAULT_BRAND = `# Brand profile

## Brand description
A small business using AI to automate its operations.

## Target audience
Owners and operations managers.

## Overall tone
Practical and specific.

## Topics we cover
- Practical AI adoption
- Automation of repetitive work

## Topics to avoid
- Political commentary

## Content preferences
2-3 ideas per package.

## Language
English.

## Additional instructions
Cite every source you use.
`;

/** Decodes provider base64 into bytes for R2. */
export function base64ToBytes(data: string): Uint8Array {
	const binary = atob(data);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function extensionFor(mimeType: string): string {
	if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
	if (mimeType.includes("webp")) return "webp";
	return "png";
}

/** Keeps reviewer notes readable when a provider error is verbose. */
export function truncateNote(message: string, maxChars = 180): string {
	const compact = message.replace(/\s+/g, " ").trim();
	return compact.length > maxChars ? `${compact.slice(0, maxChars)}…` : compact;
}

export function slugify(value: string, maxLength = 48): string {
	return (
		value
			.toLowerCase()
			.replace(/[^\p{L}\p{N}]+/gu, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, maxLength) || "content"
	);
}

/**
 * Quality review: one cheap model call that flags repetition, unsupported
 * claims and platform mismatch. Failures are non-fatal - the package still goes
 * out, with a note, because a human reviews everything anyway.
 */
export async function reviewPackage(
	models: MutableModels,
	modelId: string,
	input: {
		package: ContentPackage;
		brand: BrandProfile;
		recentTopics: RecentTopicInput[];
		/** Owner corrections the reviewer must hold the package to, same as the writer. */
		feedback?: readonly FeedbackRecord[];
	},
): Promise<{ drop: { index: number; reason: string }[]; notes: string[] }> {
	const system = [
		"You are a strict pre-publication reviewer for social media drafts.",
		"Check: brand tone, factual support for every claim (each item must cite sources), repetition against recent topics, platform suitability, and whether the image prompt matches the idea.",
		'Reply with exactly one JSON object and no prose: {"drop":[{"index":0,"reason":"..."}],"notes":["..."]}.',
		'Keep each reason under 20 words and include at most 3 notes.',
		"Drop an item only for a real problem (unsupported specific claim, duplicated angle, off-brand tone, ignoring a correction the owner already gave). An empty drop list is a valid answer.",
	].join("\n");

	const prompt = [
		`Brand voice: ${input.brand.tone}`,
		`Subjects to avoid: ${input.brand.avoid.join("; ") || "none"}`,
		"Recently published topics (do not repeat these angles; a different wording of a listed angle is still a repeat):",
		input.recentTopics.length > 0 ? input.recentTopics.map(formatRecentTopic).join("\n") : "- none yet",
		...feedbackSection(input.feedback),
		"",
		"Package under review:",
		JSON.stringify(input.package, null, 2),
	].join("\n");

	try {
		const raw = await completeText(models, getTextModel(models, modelId), { system, prompt, maxTokens: 64000, temperature: 0 });
		const json = extractJsonObject(raw);
		if (!json) {
			return { drop: [], notes: [`Quality review returned no usable JSON; package sent unreviewed. Response started: "${raw.slice(0, 120)}"`] };
		}
		const parsed = json as { drop?: { index?: number; reason?: string }[]; notes?: string[] };
		const drop = (parsed.drop ?? [])
			.filter((entry) => Number.isInteger(entry.index))
			.map((entry) => ({ index: Number(entry.index), reason: entry.reason?.trim() || "flagged by review" }))
			.filter((entry) => entry.index >= 0 && entry.index < input.package.items.length);
		const notes = (parsed.notes ?? []).filter((note): note is string => typeof note === "string" && note.trim().length > 0);
		return { drop, notes: notes.map((note) => `Review: ${note}`) };
	} catch (error) {
		return { drop: [], notes: [`Quality review failed (${error instanceof Error ? error.message : String(error)}); package sent unreviewed.`] };
	}
}

/** Extracts the first JSON object from model output, tolerating code fences. */
export function extractJsonObject(raw: string): unknown | undefined {
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
	const candidates = [fenced?.[1], raw];
	for (const candidate of candidates) {
		if (!candidate) continue;
		const start = candidate.indexOf("{");
		const end = candidate.lastIndexOf("}");
		if (start === -1 || end <= start) continue;
		try {
			return JSON.parse(candidate.slice(start, end + 1));
		} catch {
			// try the next candidate
		}
	}
	return undefined;
}

function toEmailItem(item: ContentItem, imageUrl: string | undefined, feedbackUrl: string | undefined): EmailItem {
	const posts: EmailPlatformPost[] = [];
	for (const platform of PLATFORMS) {
		const post = item.platforms[platform];
		if (!post) continue;
		posts.push({ platform, label: platformLabel(platform), caption: post.caption, hashtags: post.hashtags });
	}
	return {
		topic: item.topic,
		reason: item.reason,
		sources: item.sources.map((source) => ({
			title: source.title,
			url: source.url,
			publishedAt: source.published_at,
		})),
		posts,
		imageUrl,
		altText: item.alt_text,
		imagePrompt: item.image_prompt,
		feedbackUrl,
	};
}

export function formatLocalTimestamp(now: Date, slot: string): string {
	const formatted = new Intl.DateTimeFormat("en-GB", {
		timeZone: "Asia/Kolkata",
		day: "numeric",
		month: "short",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(now);
	return `${formatted} IST (${slot})`;
}

/**
 * Runs one content cycle: agent research and writing, validation, review,
 * images, R2 storage, email, history. Throws only when nothing usable was
 * produced; every other failure is recorded and reported through the outcome.
 */
export async function runContentPipeline(deps: PipelineDeps, input: { runId: string; slot: string }): Promise<PipelineOutcome> {
	const now = deps.now ?? Date.now;
	const startedAt = now();
	const notes: string[] = [];
	const log = deps.log ?? (() => undefined);

	const fallback = splitBrandMarkdown(deps.brandFallback ?? DEFAULT_BRAND);
	if (!deps.repo.getBrand()) {
		deps.repo.seedBrand(fallback.base, startedAt);
		deps.repo.seedPlatformGuidance(fallback.platformGuidance, startedAt);
	}
	const brand = parseBrandProfile(
		deps.repo.getBrand()?.content ?? fallback.base,
		guidanceFromRows(deps.repo.getPlatformGuidance()),
	);

	const recent = deps.repo.recentContent(startedAt - deps.config.historyDays * 86_400_000, 20);
	// Bare topics drive the deterministic repetition guard; the richer list (date,
	// topic and the stored reason) is what the model and the reviewer read, so they
	// can tell a repeat from a different angle on the same subject.
	const recentTopics = recent.map((row) => row.topic);
	const recentContext: RecentTopicContext[] = recent.map((row) => ({
		topic: row.topic,
		reason: row.reason,
		createdAt: row.createdAt,
	}));
	// Corrections the owner sent from an earlier package: the newest few are the
	// ones that still apply, and both the writer and the reviewer must see them.
	const feedback = deps.repo.recentFeedback(10);

	const toolContext: ToolContext = {
		repo: deps.repo,
		config: deps.config,
		brand,
		runId: input.runId,
		now,
		allowlist: new Set(),
		calls: [],
	};

	const agentResult = await deps.agent.run({
		runId: input.runId,
		slot: input.slot,
		instructions: buildInstructions({
			brand,
			recentTopics: recentContext,
			feedback,
			now: new Date(now()),
			slot: input.slot,
			maxItems: deps.config.maxPackageItems,
			platforms: deps.config.platforms,
		}),
		prompt: buildRunPrompt({ slot: input.slot, now: new Date(now()) }),
		toolContext,
		maxTurns: deps.config.maxTurns,
	});

	let items = agentResult.submitted?.items ?? [];
	if (items.length === 0) {
		const reason = agentResult.reason ?? "agent did not submit a content package";
		throw new Error(`No content package: ${reason}`);
	}
	if (agentResult.status !== "done") notes.push(`Agent run ended without a final answer (${agentResult.reason ?? "unknown"}); package was still submitted.`);

	// Deterministic repetition guard on top of the model's own history reading.
	const repetitive = findRepetitiveTopics(items, recentTopics);
	if (repetitive.length > 0) {
		items = items.filter((item) => !repetitive.includes(item.topic));
		notes.push(`Dropped repetitive idea(s): ${repetitive.join("; ")}`);
		if (items.length === 0) throw new Error(`Every submitted idea repeated recent content: ${repetitive.join("; ")}`);
	}

	if (!deps.skipReview) {
		const review = await reviewPackage(deps.models, deps.config.reviewModel, {
			package: { items },
			brand,
			recentTopics: recentContext,
			feedback,
		});
		notes.push(...review.notes);
		if (review.drop.length > 0 && review.drop.length < items.length) {
			const dropped = review.drop.map((entry) => `${items[entry.index]?.topic ?? "item"}: ${entry.reason}`);
			items = items.filter((_, index) => !review.drop.some((entry) => entry.index === index));
			notes.push(...dropped.map((line) => `Dropped by review - ${line}`));
		} else if (review.drop.length >= items.length) {
			notes.push("Review flagged every idea; package sent for manual judgement.");
		}
	}

	// Images are best effort: a missing image must not stop delivery.
	const secret = deps.env.DOWNLOAD_SIGNING_SECRET?.trim();
	if (!secret) throw new Error("DOWNLOAD_SIGNING_SECRET is required to build media links");
	const imageLinks = new Map<number, string>();
	let images = 0;
	const imageModels = deps.config.imageModels;
	const store = deps.store;
	if (!store) notes.push("Media storage is not configured; images were skipped.");
	for (const [index, item] of (store ? items.entries() : [])) {
		// Generation and storage fail for unrelated reasons (a provider 403 vs a
		// rejected upload), so they are reported and logged separately: one note
		// covering both hid a storage 403 behind an image-generation failure.
		let image: GeneratedImage;
		try {
			image = await generateImage(deps.models, imageModels, item.image_prompt, { timeoutMs: deps.config.imageTimeoutMs });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			notes.push(`Image generation failed for "${item.topic}": ${truncateNote(message)}`);
			deps.repo.log(input.runId, "warn", "image_failed", { stage: "generate", topic: item.topic, error: message });
			continue;
		}

		const key = `generated/${input.runId}/${index + 1}-${slugify(item.topic)}.${extensionFor(image.mimeType)}`;
		try {
			const bytes = base64ToBytes(image.data);
			await store!.put(key, bytes, {
				contentType: image.mimeType,
				cacheControl: "private, max-age=86400",
				metadata: { runId: input.runId, model: image.model, topic: item.topic.slice(0, 100) },
			});
			item.image_key = key;
			deps.repo.recordMedia({ key, contentType: image.mimeType, size: bytes.byteLength, runId: input.runId, createdAt: now() });
			const signed = await signMediaUrl({ key, secret, baseUrl: deps.config.publicBaseUrl, now: now() });
			imageLinks.set(index, signed.url);
			images++;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			notes.push(`Image upload failed for "${item.topic}": ${truncateNote(message)}`);
			deps.repo.log(input.runId, "warn", "image_upload_failed", {
				stage: "store",
				store: store!.label,
				topic: item.topic,
				key,
				model: image.model,
				error: message,
			});
		}
	}

	// Feedback links need an absolute URL to work in an inbox; without a public
	// base URL the email simply carries no feedback prompt.
	const feedbackUrls = new Map<number, string>();
	if (deps.config.publicBaseUrl) {
		for (let index = 0; index < items.length; index++) {
			const signed = await signFeedbackUrl({
				runId: input.runId,
				itemIndex: index,
				secret,
				baseUrl: deps.config.publicBaseUrl,
				now: now(),
			});
			feedbackUrls.set(index, signed.url);
		}
	}

	const generatedAt = formatLocalTimestamp(new Date(now()), input.slot);
	const email = renderEmail({
		generatedAt,
		slot: input.slot,
		items: items.map((item, index) => toEmailItem(item, imageLinks.get(index), feedbackUrls.get(index))),
		notes,
		linkTtlDays: 7,
	});

	const sendEmail = deps.sendEmail ?? sendSmtpEmail;
	const smtp = loadSmtpConfig(deps.env);
	const delivery = await sendEmail(smtp, {
		to: smtp.to,
		subject: email.subject,
		html: email.html,
		text: email.text,
	});
	log("email_sent", { recipients: delivery.recipients, attempts: delivery.attempts });

	deps.repo.recordContent(input.runId, items, now());
	const stats: RunStats = {
		durationMs: now() - startedAt,
		toolCalls: agentResult.tools.length,
		inputTokens: agentResult.usage.inputTokens,
		outputTokens: agentResult.usage.outputTokens,
		costUsd: agentResult.usage.costUsd,
		items: items.length,
		images,
		models: [...new Set([deps.config.textModel, deps.config.reviewModel])],
	};
	return { runId: input.runId, status: "completed", items: items.length, images, notes, stats };
}
