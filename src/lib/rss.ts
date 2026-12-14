/**
 * Dependency-free RSS 2.0 / Atom feed reader.
 *
 * Trend discovery runs inside a Worker with a small bundle budget and only needs
 * titles, links, dates and summaries, so a targeted parser is enough. It is
 * deliberately tolerant: malformed entries are skipped instead of failing a run.
 */

import { decodeEntities, htmlToText, truncate } from "./html";

export interface FeedEntry {
	title: string;
	url: string;
	/** ISO 8601 timestamp when the feed provides one. */
	publishedAt?: string;
	summary?: string;
	/** Email delivery and the prompt both cite this. */
	source: string;
	/** Google Trends only: approximate search volume, e.g. "20K+". */
	traffic?: string;
}

const ITEM_PATTERN = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;

function unescapeXml(text: string): string {
	return decodeEntities(text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
}

/**
 * Reads the first tag matching any of `names`. Namespaced names such as
 * `ht:approx_traffic` are matched literally.
 */
function tagContent(block: string, names: string[]): string | undefined {
	for (const name of names) {
		const pattern = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i");
		const match = pattern.exec(block);
		if (match?.[1] !== undefined) {
			const value = unescapeXml(match[1]).trim();
			if (value) return value;
		}
	}
	return undefined;
}

function atomLink(block: string): string | undefined {
	const alternate = /<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i.exec(block);
	if (alternate?.[1]) return unescapeXml(alternate[1]);
	const plain = /<link\b[^>]*href=["']([^"']+)["']/i.exec(block);
	return plain?.[1] ? unescapeXml(plain[1]) : undefined;
}

function rssLink(block: string): string | undefined {
	// <link>URL</link> in RSS 2.0; some feeds repeat it as an atom-style tag.
	const match = /<link(?:\s[^>]*)?>([\s\S]*?)<\/link>/i.exec(block);
	const value = match?.[1] ? unescapeXml(match[1]).trim() : undefined;
	// RSS 2.0 puts the URL in the element text; Atom (and some hybrid feeds) use href.
	if (value && !value.startsWith("<")) return value;
	return atomLink(block);
}

/** Normalises feed dates to ISO 8601; returns undefined for unparseable values. */
export function normaliseDate(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const parsed = new Date(value.trim());
	if (Number.isNaN(parsed.getTime())) return undefined;
	return parsed.toISOString();
}

function toAbsoluteUrl(url: string, base: string): string {
	try {
		return new URL(url, base).toString();
	} catch {
		return url;
	}
}

/** Parses an RSS 2.0 or Atom document into feed entries. */
export function parseFeed(xml: string, sourceUrl: string): FeedEntry[] {
	const entries: FeedEntry[] = [];
	for (const match of xml.matchAll(ITEM_PATTERN)) {
		const block = match[2] ?? "";
		const title = tagContent(block, ["title"]);
		const rawLink = rssLink(block);
		if (!title || !rawLink) continue;

		const summaryHtml = tagContent(block, ["description", "summary", "content", "media:description"]);
		const summary = summaryHtml ? truncate(htmlToText(summaryHtml), 400) : undefined;
		const publishedAt = normaliseDate(tagContent(block, ["pubDate", "published", "updated", "dc:date"]));
		const traffic = tagContent(block, ["ht:approx_traffic"]);

		entries.push({
			title: truncate(htmlToText(title), 200),
			url: toAbsoluteUrl(rawLink, sourceUrl),
			publishedAt,
			summary: summary || undefined,
			source: sourceUrl,
			traffic,
		});
	}
	return entries;
}

/** Google Trends RSS is a normal RSS document; this only documents the source URL shape. */
export const GOOGLE_TRENDS_INDIA_RSS = "https://news.google.com/rss/search?q=OpenAI+OR+meta+OR+anthropic+OR+Claude+OR+groq+OR+gemini+when:1d&hl=en-US&gl=US&ceid=US:en";
