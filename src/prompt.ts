/**
 * Prompt construction. Brand facts and run-specific context are injected per
 * run; the static rules live in the tool extension's sections.
 */

import { renderBrandGuide, type BrandProfile } from "./brand";
import { PLATFORMS, type Platform } from "./content";
import { formatFeedbackForPrompt, type FeedbackRecord } from "./feedback";
import { TIMEZONE } from "./schedule";

export { TIMEZONE };

export function formatInTimezone(date: Date, timeZone = TIMEZONE): string {
	return new Intl.DateTimeFormat("en-GB", {
		timeZone,
		dateStyle: "medium",
		timeStyle: "short",
	}).format(date);
}

export function slotLabel(slot: string): string {
	return slot === "morning" ? "morning" : slot === "evening" ? "evening" : slot;
}

export interface InstructionInput {
	brand: BrandProfile;
	recentTopics: RecentTopicInput[];
	/** Owner corrections on earlier packages; omitted until somebody comments. */
	feedback?: readonly FeedbackRecord[];
	now: Date;
	slot: string;
	maxItems: number;
	/** Platforms this run writes posts for (the PLATFORMS env var). */
	platforms: Platform[];
}

/** What the prompt knows about an angle that was already published. */
export interface RecentTopicContext {
	topic: string;
	/**
	 * Why the angle mattered when it was written. A bare title names the theme, so
	 * without this the model cannot tell a repeat from a new angle on the same
	 * subject.
	 */
	reason?: string;
	createdAt?: number;
}

/** Bare topic strings stay valid so callers without history details need not build one. */
export type RecentTopicInput = string | RecentTopicContext;

/** Context is not the main event: keep each history line short enough to stay cheap. */
export const RECENT_REASON_CHARS = 140;

function truncateReason(reason: string, maxChars = RECENT_REASON_CHARS): string {
	const compact = reason.replace(/\s+/g, " ").trim();
	if (compact.length <= maxChars) return compact;
	const cut = compact.slice(0, maxChars);
	const lastSpace = cut.lastIndexOf(" ");
	return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * One line per published angle: date, topic, and the reason it was written. The
 * date makes a rotation visible ("we already did AI on Monday"); the reason is
 * what separates a repeat from a different angle on the same subject.
 */
export function formatRecentTopic(entry: RecentTopicInput): string {
	const value: RecentTopicContext = typeof entry === "string" ? { topic: entry } : entry;
	const date = value.createdAt ? `${new Date(value.createdAt).toISOString().slice(0, 10)} · ` : "";
	const reason = value.reason ? ` — ${truncateReason(value.reason)}` : "";
	return `- ${date}${value.topic}${reason}`;
}

/** The session's system instructions: everything that changes between runs. */
export function buildInstructions(input: InstructionInput): string {
	const { brand, recentTopics, now, slot, maxItems } = input;
	const platforms = input.platforms.length > 0 ? input.platforms : [...PLATFORMS];

	return [
		`You are preparing the ${slotLabel(slot)} content package for ${brand.description.split(".")[0] || "the brand"}.`,
		`Local time: ${formatInTimezone(now)} (${TIMEZONE}). Today's date for citations: ${now.toISOString().slice(0, 10)}.`,
		"",
		"## Brand profile",
		renderBrandGuide(brand, platforms),
		"",
		"## Platforms required this run",
		platforms.join(", "),
		"Write a post for each of these platforms and for no others.",
		"",
		"## Recently published topics (do not repeat these angles)",
		"Each line is: date · topic — the reason it was written. A different wording of a listed angle is still a repeat.",
		recentTopics.length > 0 ? recentTopics.map(formatRecentTopic).join("\n") : "- none yet",
		...feedbackSection(input.feedback),
		"",
		"## Budget",
		`Produce ${maxItems >= 3 ? "2-3" : "2"} content items. Use at most 8 tool calls: one search_trends, then fetch_source only for the items you keep, then one submit.`,
		"Keep every caption within the length guidance in the brand profile.",
	].join("\n");
}

/**
 * The owner's corrections on earlier packages. Absent until somebody comments,
 * so a brand new install has no empty section to read.
 */
export function feedbackSection(feedback: readonly FeedbackRecord[] | undefined): string[] {
	if (!feedback || feedback.length === 0) return [];
	return [
		"",
		"## Owner feedback on earlier packages (apply it to this run)",
		"A corrected example outranks the brand profile's general wording where the two disagree.",
		...formatFeedbackForPrompt(feedback),
	];
}

export function buildRunPrompt(input: { slot: string; now: Date }): string {
	return [
		`It is ${formatInTimezone(input.now)} (${TIMEZONE}); this is the ${slotLabel(input.slot)} run.`,
		"Research what is happening now, choose the strongest angles for this audience, and submit today's package with submit_content_package.",
	].join(" ");
}
