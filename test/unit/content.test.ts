import { describe, expect, it } from "vitest";
import { findRepetitiveTopics, PLATFORMS, topicSimilarity, validateContentPackage } from "../../src/content";

const validPackage = {
	summary: "Two angles for the morning run.",
	items: [
		{
			topic: "AI billing at the store counter",
			reason: "Several retail chains announced automated billing this week, which is exactly where our audience loses hours.",
			sources: [{ title: "Retailers automate billing", url: "https://news.example.com/retail", published_at: "2026-12-07" }],
			platforms: {
				linkedin: { caption: "A counter that bills in four seconds changes the queue. ".repeat(3), hashtags: ["#RetailAI", "automation"] },
				facebook: { caption: "Faster billing, shorter queues. ".repeat(3), hashtags: ["retail"] },
				reddit: { caption: "We cut the checkout queue to four seconds. Here is what it took. ".repeat(2), hashtags: [] },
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

	it("requires a post for every platform enabled for the run", () => {
		const result = validateContentPackage(validPackage, { platforms: ["linkedin", "facebook"] });
		expect(result.ok).toBe(false);
		expect(result.errors.join(" | ")).toBe(
			"items[0].platforms.reddit: reddit is not enabled for this run (enabled: linkedin, facebook)",
		);
	});

	it("reports a missing post when an enabled platform is absent", () => {
		const facebookOnly = structuredClone(validPackage) as any;
		delete facebookOnly.items[0].platforms.linkedin;
		delete facebookOnly.items[0].platforms.reddit;
		expect(validateContentPackage(facebookOnly, { platforms: ["facebook"] }).ok).toBe(true);

		const other = structuredClone(facebookOnly) as any;
		delete other.items[0].platforms.facebook;
		other.items[0].platforms.linkedin = validPackage.items[0].platforms.linkedin;
		const result = validateContentPackage(other, { platforms: ["facebook"] });
		expect(result.ok).toBe(false);
		expect(result.errors.join(" | ")).toContain("items[0].platforms.facebook: a facebook post is required for this run");
	});

	it("keeps the schema and the PLATFORMS list in sync", () => {
		const posts = Object.fromEntries(
			PLATFORMS.map((platform) => [platform, { caption: `A post written for ${platform} with enough words. `.repeat(2), hashtags: [] }]),
		);
		const result = validateContentPackage({ items: [{ ...validPackage.items[0], platforms: posts }] });
		expect(result.ok).toBe(true);
		expect(Object.keys(result.data?.items[0].platforms ?? {})).toEqual([...PLATFORMS]);
	});

	it("rejects a post written for a platform that is not supported", () => {
		const withInstagram = structuredClone(validPackage) as any;
		withInstagram.items[0].platforms.instagram = { caption: "An Instagram caption that is long enough to pass. ".repeat(2), hashtags: [] };
		const result = validateContentPackage(withInstagram);
		expect(result.ok).toBe(false);
		expect(result.errors.join(" | ")).toContain("items[0].platforms.instagram: unsupported platform");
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
