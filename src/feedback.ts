/**
 * The feedback contract: what the owner can say about one idea in a delivered
 * package, and how that is phrased back to the model on later runs.
 *
 * Feedback is stored per idea, next to the topic it was about, so it outlives
 * the history window and can be replayed into the agent's instructions and into
 * the quality review. It never edits the brand profile: `PUT /brand` replaces
 * that document, and a correction the owner typed should not be lost with it.
 */

import { z } from "zod";
import { formatIssues, isPlatform, PLATFORMS, type Platform } from "./content";

export const FEEDBACK_VERDICTS = ["good", "bad"] as const;
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number];

export const FEEDBACK_NOTE_CHARS = 600;
export const FEEDBACK_BETTER_CHARS = 1800;

/** An empty form field means "nothing said", not an empty string. */
const optionalText = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.optional()
		.transform((value) => (value ? value : undefined));

const optionalPlatform = z
	.string()
	.trim()
	.toLowerCase()
	.optional()
	.transform((value) => (value ? value : undefined))
	.refine((value) => value === undefined || isPlatform(value), `unsupported platform (supported: ${PLATFORMS.join(", ")})`);

export const feedbackSchema = z
	.object({
		runId: z.string().trim().min(1).max(120),
		itemIndex: z.coerce.number().int().min(0).max(50),
		verdict: z.enum(FEEDBACK_VERDICTS),
		/** Platform the note is about; absent means the idea as a whole. */
		platform: optionalPlatform,
		/** What was wrong with it. */
		note: optionalText(FEEDBACK_NOTE_CHARS),
		/** What it should have said: the rewritten copy the owner would post. */
		better: optionalText(FEEDBACK_BETTER_CHARS),
	})
	.refine((value) => value.verdict === "good" || Boolean(value.note || value.better), {
		message: "say what was wrong (note) or what it should have said instead (better)",
		path: ["note"],
	});

export type FeedbackInput = z.infer<typeof feedbackSchema>;

/** A stored reaction to one idea of one run. */
export interface FeedbackRecord {
	id: number;
	runId: string;
	itemIndex: number;
	/** Snapshot of the topic, so the record still reads correctly later. */
	topic: string;
	platform?: Platform;
	verdict: FeedbackVerdict;
	note?: string;
	better?: string;
	createdAt: number;
}

export interface FeedbackValidation {
	ok: boolean;
	data?: FeedbackInput;
	errors: string[];
}

/** Same shape as `validateContentPackage`, so routes can report errors the same way. */
export function validateFeedback(raw: unknown): FeedbackValidation {
	let parsed: unknown = raw;
	if (typeof raw === "string") {
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			return { ok: false, errors: [`invalid JSON: ${error instanceof Error ? error.message : String(error)}`] };
		}
	}
	const result = feedbackSchema.safeParse(parsed);
	if (!result.success) return { ok: false, errors: formatIssues(result.error) };
	return { ok: true, data: result.data, errors: [] };
}

/** Prompt lines stay short: the point is the correction, not the whole rewrite. */
export const FEEDBACK_LINE_NOTE_CHARS = 160;
export const FEEDBACK_LINE_BETTER_CHARS = 300;

function oneLine(value: string, maxChars: number): string {
	const compact = value.replace(/\s+/g, " ").trim();
	if (compact.length <= maxChars) return compact;
	const cut = compact.slice(0, maxChars);
	const lastSpace = cut.lastIndexOf(" ");
	return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * One line per piece of feedback, newest first. A rejected idea names what was
 * wrong and what should have been said instead; an approved one says to keep
 * going, which is just as useful for tone decisions as a complaint.
 */
export function formatFeedbackForPrompt(entries: readonly FeedbackRecord[]): string[] {
	return entries.map((entry) => {
		const scope = entry.platform ? ` (${entry.platform})` : "";
		const head = `${entry.verdict === "good" ? "Keep" : "Rejected"}: "${entry.topic}"${scope}`;
		const parts = [head];
		if (entry.note) parts.push(`why: ${oneLine(entry.note, FEEDBACK_LINE_NOTE_CHARS)}`);
		if (entry.better) parts.push(`instead: ${oneLine(entry.better, FEEDBACK_LINE_BETTER_CHARS)}`);
		if (parts.length === 1) parts.push(entry.verdict === "good" ? "the owner approved this angle" : "no reason given");
		return `- ${parts.join(" — ")}`;
	});
}
