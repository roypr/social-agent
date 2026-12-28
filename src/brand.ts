/**
 * Parses `brand.md` into structured fields. The Markdown file stays the source
 * of truth for humans; this module only makes it queryable for prompts and
 * trend relevance scoring.
 *
 * Platform-specific guidance lives in its own `## Platform guidance` section
 * (`### LinkedIn`, `### Facebook`, `### Reddit`). It is stored separately from
 * the shared profile so that a run only ever sees the guidance for the
 * platforms it was asked to write (see `renderBrandGuide`).
 */

import { PLATFORMS, type Platform } from "./content";

/** Per-platform guidance, keyed by supported platform name. */
export type PlatformGuidance = Partial<Record<Platform, string>>;

export interface BrandProfile {
	/** Shared profile markup, comments and platform sections removed. */
	markdown: string;
	description: string;
	audience: string;
	tone: string;
	topics: string[];
	avoid: string[];
	contentPreferences: string;
	language: string;
	additional: string;
	platformGuidance: PlatformGuidance;
	/** Tokens used to score trend relevance; derived from description and topics. */
	keywords: string[];
}

const SECTION_KEYS: Record<string, keyof Omit<BrandProfile, "markdown" | "keywords" | "platformGuidance">> = {
	"brand description": "description",
	"target audience": "audience",
	"overall tone": "tone",
	"topics we cover": "topics",
	"topics to avoid": "avoid",
	"content preferences": "contentPreferences",
	language: "language",
	"additional instructions": "additional",
};

/** Heading of the section that carries per-platform guidance. */
export const PLATFORM_SECTION = "platform guidance";

const PLATFORM_HEADINGS: Record<Platform, string> = {
	linkedin: "LinkedIn",
	facebook: "Facebook",
	reddit: "Reddit",
	twitter: "Twitter"
};

const STOP_WORDS = new Set([
	"the","and","for","with","that","this","from","your","our","their","will","are","was","were","have","has","had",
	"been","being","about","into","over","under","than","then","them","they","you","its","it's","not","but","can",
	"could","should","would","may","might","more","most","much","many","also","such","when","where","which","who",
	"what","why","how","all","any","each","other","some","very","just","only","own","same","too","own","use","using",
	"new","one","two","three","help","helps","make","makes","get","gets","via","per","out","up","down","off","on",
	"in","of","to","a","an","as","at","by","is","or","if","we","us","i","be","do","does","did","so","no","yes",
]);

/**
 * Drops HTML comments. `brand.md` ships as a documented template, so the
 * guidance in it must never end up in a prompt or a keyword list.
 */
export function stripComments(markdown: string): string {
	return markdown.replace(/<!--[\s\S]*?-->/g, "");
}

/** Splits a Markdown section body into trimmed list items or paragraphs. */
function sectionLines(body: string): string[] {
	return body
		.split("\n")
		.map((line) => line.replace(/^\s*[-*+]\s+/, "").replace(/^\s*\d+\.\s+/, "").trim())
		.filter(Boolean);
}

export interface SplitBrand {
	/** The document without its `## Platform guidance` section. */
	base: string;
	platformGuidance: PlatformGuidance;
	/** True when the document contained a `## Platform guidance` section at all. */
	hasPlatformSection: boolean;
}

/**
 * Splits a brand document into the shared profile and the per-platform
 * guidance. Comments are dropped first so that a commented-out `### Instagram`
 * in the template is never mistaken for guidance. An unsupported platform
 * heading is an error: silently dropping guidance for a platform the run will
 * never see would hide a typo.
 */
export function splitBrandMarkdown(markdown: string): SplitBrand {
	const lines = stripComments(markdown).split("\n");
	const baseLines: string[] = [];
	const platformGuidance: PlatformGuidance = {};
	let hasPlatformSection = false;
	let inPlatforms = false;
	let platform: Platform | undefined;
	let body: string[] = [];

	const flushPlatform = () => {
		if (!platform) return;
		const text = body.join("\n").trim();
		if (text) platformGuidance[platform] = text;
		body = [];
	};

	for (const line of lines) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading) {
			flushPlatform();
			platform = undefined;
			inPlatforms = heading[1].toLowerCase() === PLATFORM_SECTION;
			if (inPlatforms) {
				hasPlatformSection = true;
				continue;
			}
		}
		if (inPlatforms) {
			const sub = /^###\s+(.+?)\s*$/.exec(line);
			if (sub) {
				flushPlatform();
				const name = sub[1].trim().toLowerCase();
				if (!(PLATFORMS as readonly string[]).includes(name)) {
					throw new Error(`Unsupported platform "${sub[1].trim()}" in ${PLATFORM_SECTION}; supported: ${PLATFORMS.join(", ")}`);
				}
				platform = name as Platform;
				continue;
			}
			if (platform) body.push(line);
			continue;
		}
		baseLines.push(line);
	}
	flushPlatform();

	return { base: `${baseLines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`, platformGuidance, hasPlatformSection };
}

export function parseBrandProfile(markdown: string, platformGuidance: PlatformGuidance = {}): BrandProfile {
	const cleaned = stripComments(markdown);
	const sections: Record<string, string> = {};
	let current = "preamble";
	const buffer: string[] = [];

	const flush = () => {
		if (buffer.length) sections[current] = buffer.join("\n").trim();
		buffer.length = 0;
	};

	for (const line of cleaned.split("\n")) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading) {
			flush();
			current = heading[1].toLowerCase();
			continue;
		}
		if (/^#\s+/.test(line)) continue;
		// Platform guidance is stored and rendered on its own, never as shared profile.
		if (current === PLATFORM_SECTION) continue;
		buffer.push(line);
	}
	flush();

	const pick = (key: keyof typeof SECTION_KEYS): string => {
		const name = Object.keys(SECTION_KEYS).find((candidate) => SECTION_KEYS[candidate] === key);
		return name ? (sections[name] ?? "").trim() : "";
	};
	const pickList = (key: keyof typeof SECTION_KEYS): string[] => {
		const name = Object.keys(SECTION_KEYS).find((candidate) => SECTION_KEYS[candidate] === key);
		return name ? sectionLines(sections[name] ?? "") : [];
	};

	const profile: BrandProfile = {
		markdown: cleaned.trim(),
		description: pick("description"),
		audience: pick("audience"),
		tone: pick("tone"),
		topics: pickList("topics"),
		avoid: pickList("avoid"),
		contentPreferences: pick("contentPreferences"),
		language: pick("language"),
		additional: pick("additional"),
		platformGuidance,
		keywords: [],
	};
	profile.keywords = extractKeywords(profile);
	return profile;
}

/**
 * Rebuilds the brand instructions the model actually sees: the shared sections
 * in their canonical order, plus the guidance for the platforms this run
 * writes. Empty sections are left out, and a selected platform with no recorded
 * guidance says so rather than silently borrowing another platform's rules.
 */
export function renderBrandGuide(brand: BrandProfile, platforms: readonly Platform[]): string {
	const blocks: string[] = [];
	const section = (title: string, body: string) => {
		if (body.trim()) blocks.push(`## ${title}\n\n${body.trim()}`);
	};
	const list = (title: string, items: string[]) => section(title, items.map((item) => `- ${item}`).join("\n"));

	section("Brand description", brand.description);
	section("Target audience", brand.audience);
	section("Overall tone", brand.tone);
	list("Topics we cover", brand.topics);
	list("Topics to avoid", brand.avoid);
	section("Content preferences", brand.contentPreferences);

	const guidance = platforms.map((platform) => {
		const text = brand.platformGuidance[platform]?.trim();
		const body = text ?? "No platform-specific guidance recorded; follow the shared preferences above.";
		return `### ${PLATFORM_HEADINGS[platform]}\n\n${body}`;
	});
	if (guidance.length > 0) blocks.push(`## Platform guidance\n\n${guidance.join("\n\n")}`);

	section("Language", brand.language);
	section("Additional instructions", brand.additional);

	return blocks.join("\n\n");
}

function tokenise(text: string): string[] {
	return text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s-]/gu, " ")
		.split(/[\s-]+/)
		.map((token) => token.trim())
		.filter((token) => token.length > 2 && !STOP_WORDS.has(token));
}

/** Keywords come from cover topics first, then the description. */
export function extractKeywords(profile: Pick<BrandProfile, "description" | "topics" | "audience">): string[] {
	const ordered = [...profile.topics.map((topic) => tokenise(topic)), tokenise(profile.description), tokenise(profile.audience)]
		.flat()
		.slice(0, 120);
	return [...new Set(ordered)];
}

/**
 * Narrows stored guidance rows (platform -> row) to the typed map the renderer
 * takes, keeping only supported platforms with non-empty text.
 */
export function guidanceFromRows(rows: Record<string, { content: string }>): PlatformGuidance {
	const guidance: PlatformGuidance = {};
	for (const platform of PLATFORMS) {
		const row = rows[platform];
		if (row?.content.trim()) guidance[platform] = row.content;
	}
	return guidance;
}

/** True when the text is likely about a topic the brand must not publish. */
export function matchesAvoidedTopics(text: string, avoid: string[]): string | undefined {
	const haystack = text.toLowerCase();
	return avoid.find((entry) => {
		const phrase = entry.toLowerCase().trim();
		return phrase.length > 2 && haystack.includes(phrase);
	});
}
