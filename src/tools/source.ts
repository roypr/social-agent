/**
 * `fetch_source`: pulls one article the agent selected from the trend list and
 * returns readable text plus its publication date, so the generated copy can
 * cite something real.
 */

import { fetchText } from "../lib/http";
import { extractReadable, truncate } from "../lib/html";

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

export async function fetchSource(
	url: string,
	options: { maxChars?: number; fetcher?: typeof fetchText } = {},
): Promise<SourceDocument> {
	const { maxChars = 6000, fetcher = fetchText } = options;
	const safeUrl = assertPublicUrl(url);
	const response = await fetcher(safeUrl.toString(), { timeoutMs: 15_000, retries: 1 });
	if (/application\/(pdf|octet-stream)|image\//i.test(response.contentType)) {
		throw new Error(`Unsupported content type for ${safeUrl}: ${response.contentType}`);
	}
	const readable = extractReadable(response.body, maxChars);
	const text = readable.text || readable.description || "";
	if (text.length < 200) throw new Error(`Not enough readable text at ${safeUrl} (${text.length} chars)`);

	return {
		url: response.url || safeUrl.toString(),
		title: readable.title,
		description: readable.description,
		text: truncate(text, maxChars),
		publishedAt: extractPublishedAt(response.body),
		wordCount: text.split(/\s+/).filter(Boolean).length,
	};
}
