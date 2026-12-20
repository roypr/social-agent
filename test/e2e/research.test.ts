import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BUILT_IN_TRENDS_FEED_URL, collectTrends, selectTrends } from "../../src/tools/trends";
import { fetchSource } from "../../src/tools/source";
import { parseBrandProfile } from "../../src/brand";
import { SAMPLE_BRAND } from "../fixtures/brand";

const ENABLED = (env as unknown as Record<string, string>).RUN_E2E === "1";
const brand = parseBrandProfile(SAMPLE_BRAND);

describe.skipIf(!ENABLED)("live research sources", () => {
	it("collects real feed entries with URLs and dates", async () => {
		const collection = await collectTrends({ industryFeeds: ["https://techcrunch.com/feed/"], limitPerFeed: 10 });
		const builtIn = collection.feeds.find((feed) => feed.url === BUILT_IN_TRENDS_FEED_URL);
		const industry = collection.feeds.find((feed) => feed.url.includes("techcrunch"));

		// Google News can throttle data-centre IPs; the industry feed must work.
		expect(industry?.error).toBeUndefined();
		expect(industry?.entries).toBeGreaterThan(0);
		console.log(`built-in feed: ${builtIn?.entries ?? 0} entries, error: ${builtIn?.error ?? "none"}`);

		expect(collection.items.length).toBeGreaterThan(0);
		for (const entry of collection.items.slice(0, 5)) {
			expect(entry.url).toMatch(/^https?:\/\//);
			expect(entry.title.length).toBeGreaterThan(3);
		}

		const filtered = selectTrends(collection.items, { keywords: [...brand.keywords, "ai", "business"], avoid: brand.avoid, limit: 5 });
		console.log("relevant sample:", filtered.map((entry) => entry.title).join(" | "));
		expect(filtered.every((entry) => !brand.avoid.some((avoided) => entry.title.toLowerCase().includes(avoided.toLowerCase())))).toBe(true);
	}, 120_000);

	it("reads a real article into usable text", async () => {
		const doc = await fetchSource("https://developers.cloudflare.com/workers/");
		expect(doc.text.length).toBeGreaterThan(500);
		expect(doc.wordCount).toBeGreaterThan(80);
		expect(doc.title).toBeTruthy();
	}, 60_000);
});
