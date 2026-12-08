import { describe, expect, it } from "vitest";
import { findRepetitiveTopics, topicSimilarity, validateContentPackage } from "../../src/content";

const validPackage = {
	summary: "Two angles for the morning run.",
	items: [
		{
			topic: "AI billing at the store counter",
			reason: "Several retail chains announced automated billing this week, which is exactly where our audience loses hours.",
			sources: [{ title: "Retailers automate billing", url: "https://news.example.com/retail", published_at: "2026-12-07" }],
			platforms: {
				linkedin: { caption: "A counter that bills in four seconds changes the queue. ".repeat(3), hashtags: ["#RetailAI", "automation"] },
				instagram: { caption: "Faster billing, shorter queues. ".repeat(3), hashtags: ["retail"] },
			},
			image_prompt: "A minimal illustration of a shop counter with a tablet showing a billing screen, teal and navy palette",
			alt_text: "Illustration of a store counter with a billing tablet",
		},
	],
};

describe("validateContentPackage", () => {
	it("accepts a well-formed package and normalises hashtags", () => {
		const result = validateContentPackage(validPackage);
		expect(result.ok).toBe(true);
		expect(result.data?.items[0].platforms.linkedin?.hashtags).toEqual(["RetailAI", "automation"]);
		expect(result.data?.items).toHaveLength(1);
	});

	it("defaults missing hashtags to an empty list", () => {
		const withoutTags = structuredClone(validPackage) as any;
		delete withoutTags.items[0].platforms.linkedin.hashtags;
		const result = validateContentPackage(withoutTags);
		expect(result.ok).toBe(true);
		expect(result.data?.items[0].platforms.linkedin?.hashtags).toEqual([]);
	});

	it("accepts a JSON string, as the tool receives it", () => {
		expect(validateContentPackage(JSON.stringify(validPackage)).ok).toBe(true);
	});

	it("rejects invalid JSON with a readable error", () => {
		const result = validateContentPackage("{ nope");
		expect(result.ok).toBe(false);
		expect(result.errors[0]).toContain("invalid JSON");
	});

	it("rejects malformed items with path-specific errors", () => {
		const broken = structuredClone(validPackage) as any;
		broken.items[0].sources[0].url = "not-a-url";
		broken.items[0].platforms = {};
		broken.items[0].topic = "x";
		const result = validateContentPackage(broken);
		expect(result.ok).toBe(false);
		expect(result.errors.join(" | ")).toMatch(/items\[0\]\.sources\[0\]\.url/);
		expect(result.errors.join(" | ")).toMatch(/at least one platform post/);
		expect(result.errors.join(" | ")).toMatch(/items\[0\]\.topic/);
	});

	it("requires an image prompt and alt text", () => {
		const broken = structuredClone(validPackage) as any;
		delete broken.items[0].image_prompt;
		delete broken.items[0].alt_text;
		const result = validateContentPackage(broken);
		expect(result.errors.join(" | ")).toMatch(/image_prompt/);
		expect(result.errors.join(" | ")).toMatch(/alt_text/);
	});

	it("caps the number of items at the configured maximum", () => {
		const three = structuredClone(validPackage) as any;
		three.items = [1, 2, 3].map((index) => ({ ...structuredClone(validPackage.items[0]), topic: `Topic number ${index}` }));
		expect(validateContentPackage(three, { maxItems: 2 }).data?.items).toHaveLength(2);
		expect(validateContentPackage(three, { maxItems: 5 }).data?.items).toHaveLength(3);
	});

	it("rejects a package with no items", () => {
		const result = validateContentPackage({ items: [] });
		expect(result.ok).toBe(false);
	});
});

describe("repetition guard", () => {
	it("scores overlap between topics", () => {
		expect(topicSimilarity("AI billing at the store counter", "AI billing at the store counter")).toBe(1);
		expect(topicSimilarity("AI billing at the store counter", "Warehouse robot pricing")).toBe(0);
		expect(topicSimilarity("", "anything")).toBe(0);
	});

	it("flags topics that repeat recent content", () => {
		const repeated = findRepetitiveTopics(
			[{ topic: "AI billing at the retail counter" }, { topic: "Factory sensor tracking" }],
			["AI billing at the store counter", "Something unrelated entirely"],
		);
		expect(repeated).toEqual(["AI billing at the retail counter"]);
	});

	it("does not flag a genuinely new angle", () => {
		expect(findRepetitiveTopics([{ topic: "Warehouse dispatch automation" }], ["AI billing at the store counter"])).toEqual([]);
	});
});
