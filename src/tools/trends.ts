/**
 * Trend discovery: a built-in Google News search feed for AI coverage plus the
 * configured industry feeds.
 *
 * Collection and relevance filtering are separate: collection returns
 * traceable entries (URL, source, date), filtering removes entries the brand
 * must not or need not consider. The model still makes the editorial choice.
 */

import { fetchText } from "../lib/http";
import { parseFeed, type FeedEntry } from "../lib/rss";
import { matchesAvoidedTopics } from "../brand";

export interface TrendItem extends FeedEntry {
	/** Age in days, when the feed stated a publication date. */
	ageDays?: number;
	score?: number;
}

export interface FeedResult {
	url: string;
	entries: number;
	error?: string;
}

export interface TrendCollection {
	items: TrendItem[];
	feeds: FeedResult[];
}

export type TextFetcher = (
	url: string,
	options?: { timeoutMs?: number; retries?: number },
) => Promise<{ body: string; url: string; status: number; contentType: string }>;

export const DEFAULT_MAX_AGE_DAYS = 10;

/**
 * Default for the feed every collection starts from: a Google News RSS search for
 * AI vendor coverage from the last day. `when:1d` is the freshness window and
 * `hl`/`gl`/`ceid` pick the US English edition, so changing the query or locale
 * here changes what the agent sees. It is an ordinary RSS 2.0 document.
 *
 * Override it per deployment with the `TRENDS_FEED_URL` var (see README) instead
 * of editing this default.
 */
export const BUILT_IN_TRENDS_FEED_URL =
	"https://news.google.com/rss/search?q=OpenAI+OR+meta+OR+anthropic+OR+Claude+OR+groq+OR+gemini+when:1d&hl=en-US&gl=US&ceid=US:en";

/**
 * Fetches every configured feed. A failing feed is reported, not fatal: the run
 * can still produce content from the feeds that answered.
 */
export async function collectTrends(input: {
	industryFeeds: string[];
	/** Feed the collection starts from; falls back to the built-in search when unset or blank. */
	primaryFeedUrl?: string;
	now?: number;
	limitPerFeed?: number;
	fetcher?: TextFetcher;
}): Promise<TrendCollection> {
	const {
		industryFeeds,
		primaryFeedUrl,
		now = Date.now(),
		limitPerFeed = 20,
		fetcher = fetchText,
	} = input;
	const feeds = [...new Set([primaryFeedUrl?.trim() || BUILT_IN_TRENDS_FEED_URL, ...industryFeeds.filter(Boolean)])];
	const results = await Promise.all(
		feeds.map(async (url): Promise<{ feed: FeedResult; items: TrendItem[] }> => {
			try {
				const response = await fetcher(url, { timeoutMs: 12_000, retries: 1 });
				const items = parseFeed(response.body, url)
					.slice(0, limitPerFeed)
					.map((entry) => ({
						...entry,
						ageDays: entry.publishedAt ? Math.max(0, Math.round((now - Date.parse(entry.publishedAt)) / 86_400_000)) : undefined,
					}));
				return { feed: { url, entries: items.length }, items };
			} catch (error) {
				return {
					feed: { url, entries: 0, error: error instanceof Error ? error.message : String(error) },
					items: [],
				};
			}
		}),
	);

	// A trend can appear in several feeds; keep the first, most specific copy.
	const seen = new Map<string, TrendItem>();
	for (const item of results.flatMap((result) => result.items)) {
		const key = `${normaliseTitle(item.title)}|${item.url.replace(/[?#].*$/, "")}`;
		if (!seen.has(key)) seen.set(key, item);
	}
	return { items: [...seen.values()], feeds: results.map((result) => result.feed) };
}

function normaliseTitle(title: string): string {
	return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Keyword hits in the title count triple: a title match is a stronger signal than a mention. */
export function scoreTrend(item: Pick<TrendItem, "title" | "summary">, keywords: string[]): number {
	if (keywords.length === 0) return 0;
	const title = ` ${item.title.toLowerCase()} `;
	const body = ` ${(item.summary ?? "").toLowerCase()} `;
	let score = 0;
	for (const keyword of keywords) {
		if (title.includes(keyword)) score += 3;
		else if (body.includes(keyword)) score += 1;
	}
	return score;
}

export interface TrendFilter {
	keywords: string[];
	avoid: string[];
	maxAgeDays?: number;
	limit?: number;
	/** Keep entries with no brand keyword overlap (used when the brand profile has no keywords). */
	requireRelevance?: boolean;
}

/**
 * Applies the deterministic part of relevance: freshness, avoided subjects and
 * brand overlap. Results are ordered by relevance then recency.
 */
export function selectTrends(items: TrendItem[], filter: TrendFilter): TrendItem[] {
	const { keywords, avoid, maxAgeDays = DEFAULT_MAX_AGE_DAYS, limit = 25, requireRelevance = true } = filter;
	const scored = items
		.filter((item) => item.ageDays === undefined || item.ageDays <= maxAgeDays)
		.filter((item) => !matchesAvoidedTopics(`${item.title} ${item.summary ?? ""}`, avoid))
		.map((item) => ({ ...item, score: scoreTrend(item, keywords) }))
		.filter((item) => !requireRelevance || keywords.length === 0 || (item.score ?? 0) > 0);

	return scored
		.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || publishedMs(b) - publishedMs(a))
		.slice(0, limit);
}

function publishedMs(item: TrendItem): number {
	return item.publishedAt ? Date.parse(item.publishedAt) || 0 : 0;
}

/** Compact prompt block: one line per trend, with its source and date. */
export function formatTrendsForPrompt(items: TrendItem[]): string {
	if (items.length === 0) return "(no trends were collected)";
	return items
		.map((item, index) => {
			const date = item.publishedAt ? item.publishedAt.slice(0, 10) : "date unknown";
			const summary = item.summary ? ` — ${item.summary.slice(0, 220)}` : "";
			return `${index + 1}. [${date}] ${item.title}${summary}\n   url: ${item.url}`;
		})
		.join("\n");
}
