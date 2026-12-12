import { describe, expect, it } from "vitest";
import { parseBrandProfile, extractKeywords, matchesAvoidedTopics } from "../../src/brand";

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
2-3 ideas, LinkedIn 90-160 words.

## Social platforms
- LinkedIn
- Instagram
- Facebook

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
		expect(profile.platforms).toEqual(["LinkedIn", "Instagram", "Facebook"]);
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
