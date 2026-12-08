/**
 * Minimal HTML/XML text helpers. The agent only needs readable text and a
 * title, so this avoids pulling an HTML parser into the Worker bundle.
 */

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "–",
	mdash: "—",
	rsquo: "’",
	lsquo: "‘",
	rdquo: "”",
	ldquo: "“",
	hellip: "…",
};

/** Decodes named and numeric HTML entities. Unknown entities are left as-is. */
export function decodeEntities(input: string): string {
	return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, entity: string) => {
		if (entity.startsWith("#")) {
			const hex = entity[1] === "x" || entity[1] === "X";
			const code = Number.parseInt(hex ? entity.slice(2) : entity.slice(1), hex ? 16 : 10);
			if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
			try {
				return String.fromCodePoint(code);
			} catch {
				return match;
			}
		}
		return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
	});
}

function collapse(text: string): string {
	return text.replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Removes markup and non-content elements, returning plain readable text. */
export function htmlToText(html: string): string {
	const withoutHidden = html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|section|article|li|h[1-6]|tr|blockquote)>/gi, "\n")
		.replace(/<[^>]+>/g, " ");
	return collapse(decodeEntities(withoutHidden));
}

export function extractTitle(html: string): string | undefined {
	const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
	if (og?.[1]) return collapse(decodeEntities(og[1]));
	const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
	if (title?.[1]) return collapse(decodeEntities(title[1]));
	const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
	return h1?.[1] ? collapse(decodeEntities(htmlToText(h1[1]))) : undefined;
}

export function extractDescription(html: string): string | undefined {
	const meta = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html);
	if (meta?.[1]) return collapse(decodeEntities(meta[1]));
	const og = /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i.exec(html);
	return og?.[1] ? collapse(decodeEntities(og[1])) : undefined;
}

/** Truncates on a word boundary so quoted text never ends mid-word. */
export function truncate(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	const sliced = text.slice(0, maxChars);
	const boundary = sliced.lastIndexOf(" ");
	return `${(boundary > maxChars * 0.6 ? sliced.slice(0, boundary) : sliced).trimEnd()}…`;
}

export interface ReadablePage {
	title?: string;
	description?: string;
	text: string;
}

/** Extracts the parts of a page a content brief can quote safely. */
export function extractReadable(html: string, maxChars = 6000): ReadablePage {
	return {
		title: extractTitle(html),
		description: extractDescription(html),
		text: truncate(htmlToText(html), maxChars),
	};
}
