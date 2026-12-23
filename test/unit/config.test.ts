import { describe, expect, it } from "vitest";
import { loadConfig, parsePlatforms } from "../../src/config";
import { PLATFORMS } from "../../src/content";
import { BUILT_IN_TRENDS_FEED_URL } from "../../src/tools/trends";

describe("parsePlatforms", () => {
	it("defaults to every supported platform when the variable is unset or empty", () => {
		expect(parsePlatforms(undefined)).toEqual([...PLATFORMS]);
		expect(parsePlatforms("   ")).toEqual([...PLATFORMS]);
	});

	it("keeps the configured platforms in the order they were given", () => {
		expect(parsePlatforms("facebook")).toEqual(["facebook"]);
		expect(parsePlatforms("facebook, reddit")).toEqual(["facebook", "reddit"]);
	});

	it("is case-insensitive and removes duplicates", () => {
		expect(parsePlatforms("Facebook,FACEBOOK, linkedin")).toEqual(["facebook", "linkedin"]);
	});

	it("drops entries that are not supported instead of producing an empty list", () => {
		expect(parsePlatforms("instagram")).toEqual([...PLATFORMS]);
		expect(parsePlatforms("instagram, facebook")).toEqual(["facebook"]);
	});
});

describe("loadConfig platforms", () => {
	it("exposes the configured platforms on the app config", () => {
		expect(loadConfig({ PLATFORMS: "facebook" }).platforms).toEqual(["facebook"]);
		expect(loadConfig({}).platforms).toEqual([...PLATFORMS]);
	});
});

describe("loadConfig trends feed", () => {
	it("defaults to the built-in feed when TRENDS_FEED_URL is unset or blank", () => {
		expect(loadConfig({}).trendsFeedUrl).toBe(BUILT_IN_TRENDS_FEED_URL);
		expect(loadConfig({ TRENDS_FEED_URL: "  " }).trendsFeedUrl).toBe(BUILT_IN_TRENDS_FEED_URL);
	});

	it("lets the env var override the built-in feed", () => {
		const url = "https://news.google.com/rss/search?q=retail+AI+when:7d&hl=en-GB&gl=GB&ceid=GB:en";
		expect(loadConfig({ TRENDS_FEED_URL: ` ${url} ` }).trendsFeedUrl).toBe(url);
	});
});
