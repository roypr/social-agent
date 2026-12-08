import { describe, expect, it } from "vitest";
import brandMarkdown from "brand.md";
import { parseBrandProfile } from "../../src/brand";
import { loadConfig } from "../../src/config";

describe("worker environment", () => {
	it("bundles brand.md as a text module", () => {
		expect(brandMarkdown).toContain("# Brand profile");
		const profile = parseBrandProfile(brandMarkdown);
		expect(profile.topics).toContain("Retail store operations, billing and inventory");
		expect(profile.keywords.length).toBeGreaterThan(10);
	});

	it("resolves configuration from wrangler vars", () => {
		const config = loadConfig({ TEXT_MODEL: "test/model" });
		expect(config.textModel).toBe("test/model");
		expect(config.maxPackageItems).toBe(3);
		expect(config.imageModels[0]).toBe("recraft/recraft-v4.1-flash");
	});
});
