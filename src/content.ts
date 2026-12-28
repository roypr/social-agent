/**
 * The content contract. This schema is the single source of truth for what the
 * agent may submit and what the email is allowed to contain.
 */

import { z } from "zod";

export const PLATFORMS = ["linkedin", "facebook", "reddit", "twitter"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Narrowing guard for platform names coming from config or from model output. */
export function isPlatform(value: string): value is Platform {
	return (PLATFORMS as readonly string[]).includes(value);
}

const hashtag = z
	.string()
	.trim()
	.min(1)
	.max(40)
	.transform((value) => value.replace(/^#+/, "").replace(/\s+/g, ""))
	.refine((value) => /^[\p{L}\p{N}_]+$/u.test(value), "hashtags may only contain letters, numbers and underscores");

const platformPost = z.object({
	caption: z.string().trim().min(40, "caption is too short to be a post").max(3000),
	hashtags: z.array(hashtag).max(12).default([]),
});

const source = z.object({
	title: z.string().trim().min(3).max(300),
	url: z.string().trim().url(),
	/** Publication date as YYYY-MM-DD when the source states one. */
	published_at: z.string().trim().max(40).optional(),
});

export const contentItemSchema = z.object({
	topic: z.string().trim().min(4).max(160),
	reason: z.string().trim().min(20).max(800),
	sources: z.array(source).min(1).max(5),
	platforms: z
		.object({
			linkedin: platformPost.optional(),
			facebook: platformPost.optional(),
			reddit: platformPost.optional(),
			twitter: platformPost.optional(),
		})
		.refine((value) => Object.values(value).some(Boolean), "at least one platform post is required"),
	image_prompt: z.string().trim().min(20).max(800),
	alt_text: z.string().trim().min(10).max(300),
	/** Filled in by the pipeline after the image is stored. */
	image_key: z.string().trim().max(400).optional(),
});

export const contentPackageSchema = z.object({
	/** One-line editorial note shown at the top of the email. */
	summary: z.string().trim().max(600).optional(),
	items: z.array(contentItemSchema).min(1).max(3),
});

export type PlatformPost = z.infer<typeof platformPost>;
export type ContentSource = z.infer<typeof source>;
export type ContentItem = z.infer<typeof contentItemSchema>;
export type ContentPackage = z.infer<typeof contentPackageSchema>;

export interface ValidationResult {
	ok: boolean;
	data?: ContentPackage;
	errors: string[];
}

/** Zod issue paths formatted as `items[0].sources[1].url: message` for the model to correct. */
export function formatIssues(error: z.ZodError): string[] {
	return error.issues.map((issue) => {
		const path = issue.path.reduce<string>((acc, key) => {
			if (typeof key === "number") return `${acc}[${key}]`;
			const segment = typeof key === "symbol" ? (key.description ?? "?") : String(key);
			return acc ? `${acc}.${segment}` : segment;
		}, "");
		return path ? `${path}: ${issue.message}` : issue.message;
	});
}

export interface ValidationOptions {
	maxItems?: number;
	minItems?: number;
	/** Platforms this run generates posts for. Defaults to every supported platform. */
	platforms?: Platform[];
}

/**
 * Platform keys the model sent that are not supported at all. Checked on the raw
 * payload because the schema silently strips unknown keys, which would hide a
 * post written for a platform we no longer publish to.
 */
function unsupportedPlatformErrors(parsed: unknown): string[] {
	const items = (parsed as { items?: unknown } | null)?.items;
	if (!Array.isArray(items)) return [];
	const errors: string[] = [];
	items.forEach((item, index) => {
		const posts = (item as { platforms?: unknown } | null)?.platforms;
		if (!posts || typeof posts !== "object") return;
		for (const key of Object.keys(posts as Record<string, unknown>)) {
			if (!isPlatform(key)) {
				errors.push(`items[${index}].platforms.${key}: unsupported platform (supported: ${PLATFORMS.join(", ")})`);
			}
		}
	});
	return errors;
}

/** Every enabled platform must have a post, and nothing else may be included. */
function platformSelectionErrors(items: ContentItem[], enabled: Platform[]): string[] {
	const errors: string[] = [];
	items.forEach((item, index) => {
		for (const platform of enabled) {
			if (!item.platforms[platform]) {
				errors.push(`items[${index}].platforms.${platform}: a ${platform} post is required for this run`);
			}
		}
		for (const platform of PLATFORMS) {
			if (!enabled.includes(platform) && item.platforms[platform]) {
				errors.push(
					`items[${index}].platforms.${platform}: ${platform} is not enabled for this run (enabled: ${enabled.join(", ")})`,
				);
			}
		}
	});
	return errors;
}

export function validateContentPackage(raw: unknown, options: ValidationOptions = {}): ValidationResult {
	const maxItems = options.maxItems ?? 3;
	const minItems = Math.min(options.minItems ?? 1, maxItems);
	const enabled = options.platforms?.length ? options.platforms : [...PLATFORMS];
	let parsed: unknown;
	try {
		parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
	} catch (error) {
		return { ok: false, errors: [`invalid JSON: ${error instanceof Error ? error.message : String(error)}`] };
	}

	const unsupported = unsupportedPlatformErrors(parsed);
	if (unsupported.length > 0) return { ok: false, errors: unsupported };

	const result = contentPackageSchema.safeParse(parsed);
	if (!result.success) return { ok: false, errors: formatIssues(result.error) };

	const items = result.data.items.slice(0, maxItems);
	if (items.length === 0) return { ok: false, errors: ["items: a package needs at least one content item"] };
	if (items.length < minItems) {
		return { ok: false, errors: [`items: at least ${minItems} distinct ideas are required, got ${items.length}`] };
	}
	const platformErrors = platformSelectionErrors(items, enabled);
	if (platformErrors.length > 0) return { ok: false, errors: platformErrors };
	return { ok: true, data: { ...result.data, items }, errors: [] };
}

const STOP_WORDS = new Set([
	"the","a","an","and","or","but","of","for","to","in","on","at","by","with","from","is","are","was","were","be",
	"been","as","that","this","these","those","it","its","into","about","how","why","what","when","new","your","our",
	"their","they","we","you","i","can","will","has","have","had","not","more","than","after","before","over","under",
]);

function topicTokens(topic: string): Set<string> {
	const tokens = topic
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, " ")
		.split(/\s+/)
		.filter((token) => token.length > 2 && !STOP_WORDS.has(token));
	return new Set(tokens);
}

/** Jaccard similarity over meaningful tokens; 0 when either topic is empty. */
export function topicSimilarity(a: string, b: string): number {
	const left = topicTokens(a);
	const right = topicTokens(b);
	if (left.size === 0 || right.size === 0) return 0;
	let shared = 0;
	for (const token of left) if (right.has(token)) shared++;
	return shared / (left.size + right.size - shared);
}

/** Half the meaningful words shared is already the same angle for short topics. */
export const DUPLICATE_THRESHOLD = 0.5;

/** Topics whose meaning overlaps recently published content. */
export function findRepetitiveTopics(items: { topic: string }[], recentTopics: string[]): string[] {
	const repeated: string[] = [];
	for (const item of items) {
		if (recentTopics.some((recent) => topicSimilarity(item.topic, recent) >= DUPLICATE_THRESHOLD)) {
			repeated.push(item.topic);
		}
	}
	return repeated;
}
