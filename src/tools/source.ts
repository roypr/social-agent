/**
 * `fetch_source`: pulls one article the agent selected from the trend list and
 * returns readable text plus its publication date, so the generated copy can
 * cite something real.
 */

import { fetchText, type FetchedText } from "../lib/http";
import { decodeEntities, extractReadable, htmlToText, truncate } from "../lib/html";

export interface SourceDocument {
	url: string;
	title?: string;
	description?: string;
	text: string;
	publishedAt?: string;
	wordCount: number;
}

/** Rejects anything that is not a public http(s) URL, to keep the tool from being an SSRF primitive. */
export function assertPublicUrl(rawUrl: string): URL {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		throw new Error(`Not a valid URL: ${rawUrl}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`Unsupported protocol: ${url.protocol}`);
	const host = url.hostname.toLowerCase();
	const blocked =
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".internal") ||
		host.endsWith(".local") ||
		host === "[::1]" ||
		host === "::1" ||
		/^127\./.test(host) ||
		/^10\./.test(host) ||
		/^192\.168\./.test(host) ||
		/^169\.254\./.test(host) ||
		/^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
		/^0\./.test(host);
	if (blocked) throw new Error(`Refusing to fetch a private address: ${host}`);
	return url;
}

const DATE_PATTERNS = [
	/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i,
	/<meta[^>]+name=["'](?:publish|publication)_date["'][^>]+content=["']([^"']+)["']/i,
	/"datePublished"\s*:\s*"([^"]+)"/i,
	/<time[^>]+datetime=["']([^"']+)["']/i,
];

export function extractPublishedAt(html: string): string | undefined {
	for (const pattern of DATE_PATTERNS) {
		const match = pattern.exec(html);
		if (match?.[1]) {
			const parsed = new Date(match[1]);
			if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
		}
	}
	return undefined;
}

/**
 * Techmeme's feed links to a permalink anchor (`/261212/p11#a261212p11`) inside
 * the day's page, which lists every story of the day. Fetching that URL returns
 * the river, not the article, so permalinks are resolved to the story they mark.
 */
const TECHMEME_PERMALINK = /^https?:\/\/(?:www\.)?techmeme\.com\/(\d{6})\/p(\d+)/i;

interface TechmemePermalink {
	/** Anchor that starts the story inside the day page, e.g. `a261212p11`. */
	anchor: string;
	/** Day stated by the URL, as an ISO date. */
	day?: string;
}

export function parseTechmemePermalink(url: string): TechmemePermalink | undefined {
	const match = TECHMEME_PERMALINK.exec(url);
	if (!match) return undefined;
	const [, date, position] = match;
	const isoDay = `20${date.slice(0, 2)}-${date.slice(2, 4)}-${date.slice(4, 6)}`;
	return { anchor: `a${date}p${position}`, day: Number.isNaN(Date.parse(isoDay)) ? undefined : isoDay };
}

/** Cuts the day page down to one story and reads the publisher link it points at. */
function extractTechmemeItem(html: string, permalink: TechmemePermalink): { html: string; articleHref?: string; title?: string } {
	const start = html.search(new RegExp(`NAME=["']${permalink.anchor}["']`, "i"));
	if (start < 0) return { html: "" };
	const block = html.slice(start);
	const next = block.slice(1).search(/NAME=["']a\d{6}p\d+["']/i);
	const item = next < 0 ? block : block.slice(0, next + 1);
	// Techmeme marks the story headline with CLASS="ourh"; it links to the publisher.
	const headline = /<A\b[^>]*CLASS=["']ourh["'][^>]*>([\s\S]*?)<\/A>/i.exec(item);
	const href = headline ? /HREF=["']([^"']+)["']/i.exec(headline[0])?.[1] : undefined;
	return {
		html: item,
		articleHref: href ? decodeEntities(href) : undefined,
		title: headline ? htmlToText(headline[1]) : undefined,
	};
}

/**
 * Resolves the publisher link of a Techmeme story. Self-links are ignored (they
 * would return the same river) and the target is re-checked against the SSRF
 * rules, because the link comes from a third-party page.
 */
function publisherUrl(href: string | undefined, base: URL): string | undefined {
	if (!href) return undefined;
	try {
		const resolved = new URL(href, base);
		if (/(^|\.)techmeme\.com$/i.test(resolved.hostname.toLowerCase())) return undefined;
		return assertPublicUrl(resolved.toString()).toString();
	} catch {
		return undefined;
	}
}

function assertTextContent(url: URL, contentType: string): void {
	if (/application\/(pdf|octet-stream)|image\//i.test(contentType)) {
		throw new Error(`Unsupported content type for ${url}: ${contentType}`);
	}
}

function countWords(text: string): number {
	return text.split(/\s+/).filter(Boolean).length;
}

function toDocument(url: URL, response: FetchedText, maxChars: number): SourceDocument {
	const readable = extractReadable(response.body, maxChars);
	const text = readable.text || readable.description || "";
	if (text.length < 200) throw new Error(`Not enough readable text at ${url} (${text.length} chars)`);
	return {
		url: response.url || url.toString(),
		title: readable.title,
		description: readable.description,
		text: truncate(text, maxChars),
		publishedAt: extractPublishedAt(response.body),
		wordCount: countWords(text),
	};
}

/**
 * Reads the article behind a Techmeme permalink. The publisher page is preferred;
 * when it is paywalled or blocks the fetcher, Techmeme's own summary of the story
 * is used instead of the unrelated day-page river.
 */
async function readTechmemeItem(
	url: URL,
	response: FetchedText,
	permalink: TechmemePermalink,
	options: { maxChars: number; fetcher: typeof fetchText },
): Promise<SourceDocument> {
	const item = extractTechmemeItem(response.body, permalink);
	if (!item.html) return toDocument(url, response, options.maxChars);
	const articleUrl = publisherUrl(item.articleHref, url);
	if (articleUrl) {
		try {
			const article = await options.fetcher(articleUrl, { timeoutMs: 15_000, retries: 1 });
			assertTextContent(url, article.contentType);
			// Keep the permalink as the document URL so citations stay on the trend URL.
			const doc = toDocument(url, { ...article, url: url.toString() }, options.maxChars);
			return { ...doc, publishedAt: doc.publishedAt ?? permalink.day };
		} catch {
			// Fall through to Techmeme's summary.
		}
	}
	// Techmeme's own summary is one sentence plus quoted coverage, so the general
	// 200-char floor would reject usable items when the publisher cannot be read.
	const text = htmlToText(item.html);
	if (text.length < 80) throw new Error(`Not enough readable text at ${url} (${text.length} chars)`);
	return {
		url: url.toString(),
		title: item.title,
		text: truncate(text, options.maxChars),
		publishedAt: permalink.day,
		wordCount: countWords(text),
	};
}

export async function fetchSource(
	url: string,
	options: { maxChars?: number; fetcher?: typeof fetchText } = {},
): Promise<SourceDocument> {
	const { maxChars = 6000, fetcher = fetchText } = options;
	const safeUrl = assertPublicUrl(url);
	const response = await fetcher(safeUrl.toString(), { timeoutMs: 15_000, retries: 1 });
	assertTextContent(safeUrl, response.contentType);
	const permalink = parseTechmemePermalink(safeUrl.toString());
	if (permalink) return readTechmemeItem(safeUrl, response, permalink, { maxChars, fetcher });
	return toDocument(safeUrl, response, maxChars);
}
