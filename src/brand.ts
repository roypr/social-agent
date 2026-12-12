/**
 * Parses `brand.md` into structured fields. The Markdown file stays the source
 * of truth for humans; this module only makes it queryable for prompts and
 * trend relevance scoring.
 */

export interface BrandProfile {
	markdown: string;
	description: string;
	audience: string;
	tone: string;
	topics: string[];
	avoid: string[];
	contentPreferences: string;
	platforms: string[];
	language: string;
	additional: string;
	/** Tokens used to score trend relevance; derived from description and topics. */
	keywords: string[];
}

const SECTION_KEYS: Record<string, keyof Omit<BrandProfile, "markdown" | "keywords">> = {
	"brand description": "description",
	"target audience": "audience",
	"overall tone": "tone",
	"topics we cover": "topics",
	"topics to avoid": "avoid",
	"content preferences": "contentPreferences",
	"social platforms": "platforms",
	language: "language",
	"additional instructions": "additional",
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

export function parseBrandProfile(markdown: string): BrandProfile {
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
		platforms: pickList("platforms"),
		language: pick("language"),
		additional: pick("additional"),
		keywords: [],
	};
	profile.keywords = extractKeywords(profile);
	return profile;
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

/** True when the text is likely about a topic the brand must not publish. */
export function matchesAvoidedTopics(text: string, avoid: string[]): string | undefined {
	const haystack = text.toLowerCase();
	return avoid.find((entry) => {
		const phrase = entry.toLowerCase().trim();
		return phrase.length > 2 && haystack.includes(phrase);
	});
}
