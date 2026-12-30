import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { parseBrandProfile, splitBrandMarkdown } from "../../src/brand";
import { Repository, sqlAdapter } from "../../src/storage";
import { createToolExtension, type ToolContext } from "../../src/tools/registry";
import type { TrendItem } from "../../src/tools/trends";
import { fetchSource } from "../../src/tools/source";
import type { ToolRegistration } from "@earendil-works/pi-durable";

const BRAND = `# Brand profile

## Brand description
AI billing tools for retail stores.

## Target audience
Store owners.

## Overall tone
Practical.

## Topics we cover
- Retail billing
- Inventory accuracy

## Topics to avoid
- Political commentary

## Platform guidance

### LinkedIn
90-160 words, at most 3 hashtags.

### Reddit
No hashtags, plain title.
`;

const ITEM = {
	topic: "AI billing at the counter",
	reason: "Retailers announced automated billing this week, which is where our audience loses hours.",
	sources: [{ title: "Retailers automate billing", url: "https://news.example.com/retail", published_at: "2026-12-07" }],
	platforms: { linkedin: { caption: "A counter that bills in four seconds changes the queue. ".repeat(3), hashtags: ["Retail"] } },
	image_prompt: "A minimal illustration of a shop counter with a billing tablet, teal and navy palette",
	alt_text: "Illustration of a store counter with a billing tablet",
};

const TRENDS: TrendItem[] = [
	{ title: "Retailers cut billing queues", url: "https://news.example.com/retail", source: "feed", publishedAt: "2026-12-07T00:00:00Z", ageDays: 1 },
	{ title: "Election rally", url: "https://news.example.com/politics", source: "feed", publishedAt: "2026-12-07T00:00:00Z", ageDays: 1 },
];

function tool(extension: ReturnType<typeof createToolExtension>, name: string): ToolRegistration {
	const found = extension.tools?.find((entry) => entry.name === name);
	if (!found) throw new Error(`tool ${name} not registered`);
	return found;
}

async function call(extension: ReturnType<typeof createToolExtension>, name: string, args: unknown) {
	const result = await tool(extension, name).execute(args as never, {} as never, {} as never);
	const output = (result.output ?? []) as { type: string; text: string }[];
	return { text: output.map((part) => part.text).join(""), isError: result.isError === true };
}

async function withContext<T>(callback: (context: ToolContext) => Promise<T>): Promise<T> {
	const stub = env.AGENT.getByName(`tools-${crypto.randomUUID()}`);
	return runInDurableObject(stub, async (_instance, state) => {
		const repo = new Repository(sqlAdapter(state.storage.sql));
		repo.init();
		const brand = splitBrandMarkdown(BRAND);
		repo.seedBrand(brand.base);
		repo.seedPlatformGuidance(brand.platformGuidance);
		repo.recordContent("run_prev", [{ ...ITEM, topic: "AI billing at the store counter" }]);
		const context: ToolContext = {
			repo,
			// The fixture brand publishes on LinkedIn only, so that is all a run asks for.
			config: loadConfig({ MAX_PACKAGE_ITEMS: "2", PLATFORMS: "linkedin" }),
			brand: parseBrandProfile(brand.base, brand.platformGuidance),
			runId: "run_test",
			now: () => Date.parse("2026-12-08T03:30:00Z"),
			allowlist: new Set(),
			calls: [],
			trendSource: async () => ({ items: TRENDS, feeds: [{ url: "feed", entries: 2 }, { url: "broken", entries: 0, error: "timeout" }] }),
			// Delegates to the real fetcher so URL guards still run; only the network is stubbed.
			sourceFetcher: (url) =>
				fetchSource(url, {
					fetcher: async (target) => ({
						url: target,
						status: 200,
						contentType: "text/html",
						body: `<html><head><title>Retailers automate billing</title><meta property="article:published_time" content="2026-12-07T06:00:00Z" /></head><body><p>${"Retail chains are replacing manual billing with automated systems. ".repeat(20)}</p></body></html>`,
					}),
				}),
		};
		return callback(context);
	});
}

describe("agent tools", () => {
	it("loads the brand profile", async () => {
		await withContext(async (context) => {
			const { text } = await call(createToolExtension(context), "get_brand_instructions", {});
			expect(text).toContain("AI billing tools for retail stores");
			// PLATFORMS is linkedin, so Reddit guidance is not part of the answer.
			expect(text).toContain("90-160 words, at most 3 hashtags.");
			expect(text).not.toContain("No hashtags, plain title.");
		});
	});

	it("lists recent topics with their dates", async () => {
		await withContext(async (context) => {
			const { text } = await call(createToolExtension(context), "get_recent_content", { limit: 5 });
			expect(text).toContain("AI billing at the store counter");
			expect(text).toContain(new Date().toISOString().slice(0, 10));
			// The angle's reason travels with the topic so a repeat can be told from a new angle.
			expect(text).toContain("Retailers announced automated billing this week");
		});
	});

	it("collects trends, filters them and remembers the citable URLs", async () => {
		await withContext(async (context) => {
			const extension = createToolExtension(context);
			const { text } = await call(extension, "search_trends", {});
			expect(text).toContain("Retailers cut billing queues");
			expect(text).not.toContain("Election rally");
			expect(text).toContain("(unavailable feeds: broken)");
			expect([...context.allowlist]).toEqual(["https://news.example.com/retail"]);
			expect(context.repo.recentLogs(10).some((log) => log.event === "feed_error")).toBe(true);
		});
	});

	it("fetches a source and reports unusable ones as tool errors", async () => {
		await withContext(async (context) => {
			const extension = createToolExtension(context);
			const ok = await call(extension, "fetch_source", { url: "https://news.example.com/retail" });
			expect(ok.text).toContain("Title: Retailers automate billing");
			expect(ok.text).toContain("Published: 2026-12-07T06:00:00.000Z");

			const broken = await call(extension, "fetch_source", { url: "http://169.254.169.254/latest" });
			expect(broken.isError).toBe(true);
			expect(broken.text).toContain("private address");
			expect(context.calls.map((entry) => `${entry.name}:${entry.ok}`)).toEqual(["fetch_source:true", "fetch_source:false"]);
		});
	});

	it("rejects an invalid package with actionable errors", async () => {
		await withContext(async (context) => {
			const extension = createToolExtension(context);
			await call(extension, "search_trends", {});
			const { isError, text } = await call(extension, "submit_content_package", {
				package_json: JSON.stringify({ items: [{ ...ITEM, platforms: {}, image_prompt: "short" }] }),
			});
			expect(isError).toBe(true);
			expect(text).toContain("Package rejected");
			expect(text).toContain("at least one platform post is required");
			expect(context.submitted).toBeUndefined();
		});
	});

	it("requires research before a submission", async () => {
		await withContext(async (context) => {
			const { isError, text } = await call(createToolExtension(context), "submit_content_package", {
				package_json: JSON.stringify({ items: [ITEM, { ...ITEM, topic: "Second distinct idea" }] }),
			});
			expect(isError).toBe(true);
			expect(text).toContain("Call search_trends first");
		});
	});

	it("rejects sources that search_trends never returned", async () => {
		await withContext(async (context) => {
			const extension = createToolExtension(context);
			await call(extension, "search_trends", {});
			const { isError, text } = await call(extension, "submit_content_package", {
				package_json: JSON.stringify({ items: [ITEM, { ...ITEM, topic: "Second idea entirely", sources: [{ title: "Invented", url: "https://invented.example.com/x" }] }] }),
			});
			expect(isError).toBe(true);
			expect(text).toContain("https://invented.example.com/x");
			expect(context.submitted).toBeUndefined();
		});
	});

	it("rejects a post for a platform that is not enabled for the run", async () => {
		await withContext(async (context) => {
			const extension = createToolExtension(context);
			await call(extension, "search_trends", {});
			const withReddit = {
				...ITEM,
				platforms: {
					...ITEM.platforms,
					reddit: { caption: "A Reddit post about the same billing counter, long enough to pass. ".repeat(2), hashtags: [] },
				},
			};
			const { isError, text } = await call(extension, "submit_content_package", {
				package_json: JSON.stringify({ items: [withReddit, { ...withReddit, topic: "Second idea entirely" }] }),
			});
			expect(isError).toBe(true);
			expect(text).toContain("reddit is not enabled for this run (enabled: linkedin)");
			expect(context.submitted).toBeUndefined();
		});
	});

	it("describes only the configured platforms in the output contract", async () => {
		await withContext(async (context) => {
			const contract = createToolExtension(context).sections?.find((entry) => entry.key === "output_contract");
			const rendered = await contract?.render({} as never, {} as never);
			expect(rendered).toContain('"linkedin": { "caption"');
			expect(rendered).not.toContain("facebook");
			expect(rendered).not.toContain("reddit");
		});
	});

	it("accepts a valid package and captures it for the pipeline", async () => {
		await withContext(async (context) => {
			const extension = createToolExtension(context);
			await call(extension, "search_trends", {});
			const second = { ...ITEM, topic: "Inventory accuracy after the festive rush", sources: [{ title: "Retailers automate billing", url: "https://news.example.com/retail" }] };
			const { isError, text } = await call(extension, "submit_content_package", {
				package_json: JSON.stringify({ summary: "Two angles", items: [ITEM, second] }),
			});
			expect(isError).toBe(false);
			expect(text).toContain("Package accepted with 2 idea(s)");
			expect(context.submitted?.items).toHaveLength(2);
			expect(context.calls.some((entry) => entry.name === "submit_content_package" && entry.ok)).toBe(true);
			expect(context.repo.recentLogs(3).some((log) => log.event === "tool_call")).toBe(true);
		});
	});
});
