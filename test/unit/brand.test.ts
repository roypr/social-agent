import { describe, expect, it } from "vitest";
import { parseBrandProfile, extractKeywords, matchesAvoidedTopics, renderBrandGuide, splitBrandMarkdown } from "../../src/brand";

const MARKDOWN = `# Brand profile

Intro line that belongs to no section.

## Brand description
We build AI billing tools for retail stores in India.

## Target audience
Store owners and operations managers.

## Overall tone
Practical, specific, no hype.

## Topics we cover
- Retail store operations and billing
- Inventory accuracy
- Practical AI adoption

## Topics to avoid

- Political commentary
- Medical advice

## Content preferences
2-3 ideas per package, one clear angle.

## Platform guidance

### LinkedIn
90-160 words, at most 3 hashtags.

### Reddit
No hashtags, plain title.

## Language
English.

## Additional instructions
Prefer examples from real deployments.
`;

describe("parseBrandProfile", () => {
	it("maps each section to a field", () => {
		const profile = parseBrandProfile(MARKDOWN);
		expect(profile.description).toContain("AI billing tools");
		expect(profile.audience).toContain("Store owners");
		expect(profile.tone).toBe("Practical, specific, no hype.");
		expect(profile.topics).toEqual(["Retail store operations and billing", "Inventory accuracy", "Practical AI adoption"]);
		expect(profile.avoid).toEqual(["Political commentary", "Medical advice"]);
		expect(profile.language).toBe("English.");
		expect(profile.additional).toContain("real deployments");
	});

	it("keeps the raw markdown for prompts", () => {
		const profile = parseBrandProfile(MARKDOWN);
		expect(profile.markdown.trim()).toBe(MARKDOWN.trim());
	});

	it("tolerates a partial or empty profile", () => {
		const profile = parseBrandProfile("# Brand profile\n\n## Overall tone\nFriendly.");
		expect(profile.tone).toBe("Friendly.");
		expect(profile.topics).toEqual([]);
		expect(parseBrandProfile("").keywords).toEqual([]);
	});

	it("drops template comments so guidance stays out of prompts", () => {
		const profile = parseBrandProfile(
			"# Brand profile\n\n## Brand description\n<!-- What the company does. -->\nWe fix retail billing data.\n\n## Topics we cover\n<!-- one per line -->\n- Inventory accuracy",
		);
		expect(profile.description).toBe("We fix retail billing data.");
		expect(profile.topics).toEqual(["Inventory accuracy"]);
		expect(profile.markdown).not.toContain("What the company does");
	});
});

describe("extractKeywords", () => {
	it("derives keywords from covered topics first", () => {
		const keywords = extractKeywords({
			description: "AI billing tools for retail stores",
			topics: ["Inventory accuracy"],
			audience: "Store owners",
		});
		expect(keywords.slice(0, 2)).toEqual(["inventory", "accuracy"]);
		expect(keywords).toContain("billing");
	});

	it("removes stop words and duplicates", () => {
		const keywords = extractKeywords({ description: "the tools and the tools for the store", topics: [], audience: "" });
		expect(keywords).toEqual(["tools", "store"]);
	});
});

describe("matchesAvoidedTopics", () => {
	it("flags avoided subjects case-insensitively", () => {
		expect(matchesAvoidedTopics("A story about Political Commentary today", ["political commentary"])).toBe("political commentary");
		expect(matchesAvoidedTopics("A story about billing", ["political commentary"])).toBeUndefined();
		expect(matchesAvoidedTopics("anything", ["", "  "])).toBeUndefined();
	});
});

describe("splitBrandMarkdown", () => {
	it("lifts platform guidance out of the shared profile", () => {
		const split = splitBrandMarkdown(MARKDOWN);
		expect(split.hasPlatformSection).toBe(true);
		expect(split.platformGuidance).toEqual({
			linkedin: "90-160 words, at most 3 hashtags.",
			reddit: "No hashtags, plain title.",
		});
		expect(split.base).toContain("## Brand description");
		expect(split.base).toContain("## Content preferences");
		expect(split.base).not.toContain("Platform guidance");
		expect(split.base).not.toContain("90-160 words");
	});

	it("leaves a profile without platform guidance untouched", () => {
		const split = splitBrandMarkdown("# Brand profile\n\n## Overall tone\nFriendly.\n");
		expect(split.hasPlatformSection).toBe(false);
		expect(split.platformGuidance).toEqual({});
		expect(split.base).toContain("## Overall tone");
	});

	it("rejects a platform heading the run could never see", () => {
		expect(() => splitBrandMarkdown("# Brand profile\n\n## Platform guidance\n\n### Instagram\n40-90 words.\n")).toThrow(
			/Unsupported platform "Instagram"/,
		);
	});

	it("ignores headings inside template comments", () => {
		const split = splitBrandMarkdown("# Brand profile\n\n## Platform guidance\n<!--\n### Instagram\n-->\n### LinkedIn\nShort.\n");
		expect(split.platformGuidance).toEqual({ linkedin: "Short." });
	});
});

describe("renderBrandGuide", () => {
	const profile = parseBrandProfile(splitBrandMarkdown(MARKDOWN).base, splitBrandMarkdown(MARKDOWN).platformGuidance);

	it("sends only the guidance for the platforms in this run", () => {
		const guide = renderBrandGuide(profile, ["linkedin"]);
		expect(guide).toContain("### LinkedIn");
		expect(guide).toContain("90-160 words, at most 3 hashtags.");
		expect(guide).not.toContain("### Reddit");
		expect(guide).not.toContain("No hashtags, plain title.");
		expect(guide).not.toContain("### Facebook");
		// Shared sections always travel with it.
		expect(guide).toContain("## Brand description");
		expect(guide).toContain("## Content preferences");
	});

	it("says so when a selected platform has no guidance recorded", () => {
		const guide = renderBrandGuide(profile, ["facebook"]);
		expect(guide).toContain("### Facebook");
		expect(guide).toContain("No platform-specific guidance recorded");
	});

	it("omits sections the brand has not filled in", () => {
		const sparse = parseBrandProfile("# Brand profile\n\n## Overall tone\nDry and factual.\n");
		const guide = renderBrandGuide(sparse, ["reddit"]);
		expect(guide).toContain("## Overall tone");
		expect(guide).not.toContain("## Topics we cover");
		expect(guide).not.toContain("## Additional instructions");
	});
});
