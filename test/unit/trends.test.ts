import { describe, expect, it } from "vitest";
import {
	BUILT_IN_TRENDS_FEED_URL,
	collectTrends,
	formatTrendsForPrompt,
	scoreTrend,
	selectTrends,
	type TrendItem,
} from "../../src/tools/trends";
import type { TextFetcher } from "../../src/tools/trends";

const NOW = Date.parse("2026-12-08T03:30:00Z");

function item(overrides: Partial<TrendItem> & { title: string }): TrendItem {
	return { url: `https://example.com/${encodeURIComponent(overrides.title)}`, source: "https://example.com/feed", ...overrides };
}

const FEED = `<?xml version="1.0"?><rss version="2.0"><channel>
	<item><title>Retailers cut billing queues with AI billing tools</title><link>https://news.example.com/retail-billing</link><pubDate>Sun, 07 Dec 2026 10:00:00 GMT</pubDate><description>Small chains are automating billing.</description></item>
	<item><title>Old story about inventory</title><link>https://news.example.com/old</link><pubDate>Mon, 01 Jan 2024 10:00:00 GMT</pubDate></item>
	<item><title>Election rally draws crowds</title><link>https://news.example.com/politics</link><pubDate>Sun, 07 Dec 2026 12:00:00 GMT</pubDate></item>
</channel></rss>`;

describe("collectTrends", () => {
	it("collects and de-duplicates entries from several feeds", async () => {
		const fetcher: TextFetcher = async (url) => ({
			url,
			status: 200,
			contentType: "application/rss+xml",
			body: FEED,
		});
		const collection = await collectTrends({ industryFeeds: ["https://news.example.com/feed"], now: NOW, fetcher });
		expect(collection.feeds).toHaveLength(2);
		expect(collection.feeds.every((feed) => feed.error === undefined)).toBe(true);
		// Same three entries appear in both feeds; duplicates collapse to one each.
		expect(collection.items).toHaveLength(3);
		expect(collection.items[0].ageDays).toBe(1);
		expect(collection.items[1].ageDays).toBeGreaterThan(300);
	});

	it("reports a failing feed without failing the collection", async () => {
		const fetcher: TextFetcher = async (url) => {
			// The built-in trends feed answers; the configured industry feed does not.
			if (url === BUILT_IN_TRENDS_FEED_URL) return { url, status: 200, contentType: "application/rss+xml", body: FEED };
			throw new Error("connect timeout");
		};
		const collection = await collectTrends({ industryFeeds: ["https://broken.example.com/rss"], now: NOW, fetcher });
		expect(collection.items).toHaveLength(3);
		expect(collection.feeds.find((feed) => feed.url.includes("broken"))?.error).toContain("timeout");
	});

	it("starts from the configured primary feed instead of the built-in one", async () => {
		const requested: string[] = [];
		const fetcher: TextFetcher = async (url) => {
			requested.push(url);
			return { url, status: 200, contentType: "application/rss+xml", body: FEED };
		};
		const collection = await collectTrends({
			industryFeeds: [],
			primaryFeedUrl: "https://news.example.com/custom-search",
			now: NOW,
			fetcher,
		});
		expect(requested).toEqual(["https://news.example.com/custom-search"]);
		expect(collection.feeds.map((feed) => feed.url)).toEqual(["https://news.example.com/custom-search"]);
	});

	it("falls back to the built-in feed when the primary feed is blank", async () => {
		const collection = await collectTrends({
			industryFeeds: [],
			primaryFeedUrl: "   ",
			now: NOW,
			fetcher: async (url) => ({ url, status: 200, contentType: "application/rss+xml", body: FEED }),
		});
		expect(collection.feeds.map((feed) => feed.url)).toEqual([BUILT_IN_TRENDS_FEED_URL]);
	});
});

describe("selectTrends (deterministic relevance)", () => {
	const trends: TrendItem[] = [
		item({ title: "Retailers cut billing queues with AI billing", ageDays: 1, publishedAt: "2026-12-07T10:00:00Z" }),
		item({ title: "Election rally draws crowds", ageDays: 1 }),
		item({ title: "Old inventory news", ageDays: 400 }),
		item({ title: "Factory tracking improves with sensors", ageDays: 3 }),
		item({ title: "Celebrity gossip roundup", ageDays: 2 }),
	];

	it("drops stale entries, avoided subjects and irrelevant trends", () => {
		const selected = selectTrends(trends, {
			keywords: ["retail", "billing", "inventory", "factory"],
			avoid: ["political commentary", "election"],
			maxAgeDays: 10,
			limit: 10,
		});
		expect(selected.map((trend) => trend.title)).toEqual([
			"Retailers cut billing queues with AI billing",
			"Factory tracking improves with sensors",
		]);
	});

	it("orders by relevance score and applies the limit", () => {
		const factoryFirst = selectTrends(trends, { keywords: ["factory"], avoid: [], maxAgeDays: 10, limit: 1 });
		expect(factoryFirst.map((trend) => trend.title)).toEqual(["Factory tracking improves with sensors"]);

		// "retail" and "billing" both appear in the title, so it outranks a single match.
		const scored = selectTrends(trends, { keywords: ["factory", "retail", "billing"], avoid: [], maxAgeDays: 10, limit: 2 });
		expect(scored[0].title).toContain("Retailers cut billing");
	});

	it("keeps entries without dates but rejects them when they are stale", () => {
		const selected = selectTrends([item({ title: "Billing without a date" })], { keywords: ["billing"], avoid: [] });
		expect(selected).toHaveLength(1);
	});
});

describe("scoreTrend", () => {
	it("weights title matches above summary matches", () => {
		expect(scoreTrend({ title: "Billing update" }, ["billing"])).toBe(3);
		expect(scoreTrend({ title: "Something else", summary: "mentions billing once" }, ["billing"])).toBe(1);
		expect(scoreTrend({ title: "Something else" }, ["billing"])).toBe(0);
		expect(scoreTrend({ title: "Billing" }, [])).toBe(0);
	});
});

describe("formatTrendsForPrompt", () => {
	it("renders one numbered line per trend with source and date", () => {
		const formatted = formatTrendsForPrompt([item({ title: "A trend", publishedAt: "2026-12-07T10:00:00Z", summary: "Why it matters" })]);
		expect(formatted).toContain("1. [2026-12-07] A trend — Why it matters");
		expect(formatted).toContain("url: https://example.com/A%20trend");
		expect(formatTrendsForPrompt([])).toBe("(no trends were collected)");
	});
});
