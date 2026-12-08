import { describe, expect, it } from "vitest";
import { normaliseDate, parseFeed } from "../../src/lib/rss";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:ht="https://trends.google.com/trending/rss">
<channel>
	<title>Daily Search Trends</title>
	<item>
		<title>AI billing software &amp; retail</title>
		<link>https://trends.google.com/trends/explore?q=ai+billing</link>
		<pubDate>Mon, 07 Dec 2026 09:30:00 GMT</pubDate>
		<ht:approx_traffic>20K+</ht:approx_traffic>
		<description><![CDATA[<b>Spike</b> in searches for <a href="x">AI billing</a>]]></description>
	</item>
	<item>
		<title>No link here</title>
		<pubDate>not a date</pubDate>
	</item>
	<item>
		<title>Factory automation demand</title>
		<link>/relative/path</link>
		<description>Plain summary&#39;s text</description>
	</item>
</channel>
</rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
	<title>Example industry feed</title>
	<entry>
		<title>Warehouse robots get cheaper</title>
		<link rel="alternate" href="https://example.com/warehouse-robots" />
		<updated>2026-12-06T11:00:00Z</updated>
		<summary>Prices for mid-size warehouse robots fell again this quarter.</summary>
	</entry>
</feed>`;

describe("parseFeed", () => {
	it("parses RSS items with dates, traffic and cleaned summaries", () => {
		const entries = parseFeed(RSS, "https://trends.google.com/trending/rss?geo=IN");
		expect(entries).toHaveLength(2);
		expect(entries[0]).toMatchObject({
			title: "AI billing software & retail",
			url: "https://trends.google.com/trends/explore?q=ai+billing",
			publishedAt: "2026-12-07T09:30:00.000Z",
			traffic: "20K+",
			summary: "Spike in searches for AI billing",
			source: "https://trends.google.com/trending/rss?geo=IN",
		});
	});

	it("skips entries without a link and resolves relative URLs", () => {
		const entries = parseFeed(RSS, "https://example.com/feed.xml");
		expect(entries.map((entry) => entry.title)).toEqual(["AI billing software & retail", "Factory automation demand"]);
		expect(entries[1].url).toBe("https://example.com/relative/path");
		expect(entries[1].publishedAt).toBeUndefined();
	});

	it("parses Atom entries", () => {
		const [entry] = parseFeed(ATOM, "https://example.com/atom.xml");
		expect(entry.title).toBe("Warehouse robots get cheaper");
		expect(entry.url).toBe("https://example.com/warehouse-robots");
		expect(entry.publishedAt).toBe("2026-12-06T11:00:00.000Z");
		expect(entry.summary).toContain("Prices for mid-size");
	});

	it("returns nothing for a document that is not a feed", () => {
		expect(parseFeed("<html><body>404</body></html>", "https://example.com")).toEqual([]);
	});
});

describe("normaliseDate", () => {
	it("normalises common feed date formats", () => {
		expect(normaliseDate("Mon, 07 Dec 2026 09:30:00 GMT")).toBe("2026-12-07T09:30:00.000Z");
		expect(normaliseDate("2026-12-06T11:00:00Z")).toBe("2026-12-06T11:00:00.000Z");
	});

	it("returns undefined for garbage or missing values", () => {
		expect(normaliseDate("not a date")).toBeUndefined();
		expect(normaliseDate(undefined)).toBeUndefined();
	});
});
