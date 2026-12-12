import { describe, expect, it } from "vitest";
import brandMarkdown from "brand.md";
import { parseBrandProfile } from "../../src/brand";
import { loadConfig } from "../../src/config";

/** Headings the parser and the shared brand structure depend on. */
const SECTIONS = [
	"Brand description",
	"Target audience",
	"Overall tone",
	"Topics we cover",
	"Topics to avoid",
	"Content preferences",
	"Social platforms",
	"Language",
	"Additional instructions",
];

describe("worker environment", () => {
	it("bundles brand.md as a text module", () => {
		expect(brandMarkdown).toContain("# Brand profile");
		for (const section of SECTIONS) expect(brandMarkdown).toContain(`## ${section}`);
	});

	it("ships brand.md as a template whose guidance never reaches the model", () => {
		const profile = parseBrandProfile(brandMarkdown);
		// An unfilled template carries no brand facts, only the headings.
		expect(profile.description).toBe("");
		expect(profile.topics).toEqual([]);
		expect(profile.keywords).toEqual([]);
		expect(profile.markdown).not.toContain("<!--");
	});

	it("resolves configuration from wrangler vars", () => {
		const config = loadConfig({ TEXT_MODEL: "test/model" });
		expect(config.textModel).toBe("test/model");
		expect(config.maxPackageItems).toBe(3);
		expect(config.imageModels[0]).toBe("meta/muse-image");
	});
});
