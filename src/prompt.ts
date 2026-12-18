/**
 * Prompt construction. Brand facts and run-specific context are injected per
 * run; the static rules live in the tool extension's sections.
 */

import type { BrandProfile } from "./brand";
import { PLATFORMS, type Platform } from "./content";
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
	recentTopics: string[];
	now: Date;
	slot: string;
	maxItems: number;
	/** Platforms this run writes posts for (the PLATFORMS env var). */
	platforms: Platform[];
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
		brand.markdown,
		"",
		"## Platforms required this run",
		platforms.join(", "),
		"Write a post for each of these platforms and for no others. The brand profile above may also cover platforms that are not listed here: use its voice, audience and format guidance for the platforms listed here, and ignore the guidance that applies to platforms that are not listed.",
		"",
		"## Recently published topics (do not repeat these angles)",
		recentTopics.length > 0 ? recentTopics.map((topic) => `- ${topic}`).join("\n") : "- none yet",
		"",
		"## Budget",
		`Produce ${maxItems >= 3 ? "2-3" : "2"} content items. Use at most 8 tool calls: one search_trends, then fetch_source only for the items you keep, then one submit.`,
		"Keep every caption within the length guidance in the brand profile.",
	].join("\n");
}

export function buildRunPrompt(input: { slot: string; now: Date }): string {
	return [
		`It is ${formatInTimezone(input.now)} (${TIMEZONE}); this is the ${slotLabel(input.slot)} run.`,
		"Research what is happening now, choose the strongest angles for this audience, and submit today's package with submit_content_package.",
	].join(" ");
}
