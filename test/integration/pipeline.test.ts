import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { loadConfig, type Env } from "../../src/config";
import type { ContentItem, ContentPackage } from "../../src/content";
import { runContentPipeline, type AgentRunInput, type ContentAgent } from "../../src/pipeline";
import { r2Store } from "../../src/lib/objects";
import { ObjectStoreError } from "../../src/lib/objects/types";
import { Repository, sqlAdapter } from "../../src/storage";

const PNG = btoa("fake-png-bytes");

const PIPELINE_ENV = {
	DOWNLOAD_SIGNING_SECRET: "pipeline-test-secret-0123456789",
	SMTP_HOST: "smtp.test",
	SMTP_PORT: "587",
	SMTP_USERNAME: "user",
	SMTP_PASSWORD: "pass",
	SMTP_FROM: "agent@example.test",
	SMTP_TO: "owner@example.test",
} as Partial<Env>;

const config = { ...loadConfig({}), publicBaseUrl: "https://agent.example.workers.dev", maxPackageItems: 3 };

function item(index: number, topic = `Idea number ${index}`): ContentItem {
	return {
		topic,
		reason: `This matters to our audience right now because of reason ${index}.`,
		sources: [{ title: `Source ${index}`, url: `https://news.example.com/${index}`, published_at: "2026-12-07" }],
		platforms: {
			linkedin: { caption: `LinkedIn caption for idea ${index}. `.repeat(3), hashtags: ["Retail"] },
			reddit: { caption: `Reddit post for idea ${index}.`.repeat(3), hashtags: [] },
		},
		image_prompt: "A flat illustration of a retail counter, teal and navy palette",
		alt_text: "Illustration of a store counter",
	};
}

function packageOf(...items: ContentItem[]): ContentPackage {
	return { summary: "Test package", items };
}

function fakeAgent(pkg: ContentPackage | undefined, calls = 3): ContentAgent {
	return {
		async run(input: AgentRunInput) {
			input.toolContext.calls.push({ name: "search_trends", ok: true, durationMs: 12 });
			input.toolContext.submitted = pkg;
			return {
				status: "done",
				text: "submitted",
				tools: input.toolContext.calls.slice(0, calls),
				submitted: pkg,
				usage: { inputTokens: 1200, outputTokens: 400, costUsd: 0.0123 },
			};
		},
	};
}

function imageModels(failFor: string[] = []): Record<string, unknown> {
	return {
		getModelOfType: (_type: string, _provider: string, id: string) => ({ id }),
		generateImages: async (model: { id: string }) => {
			if (failFor.includes(model.id)) return { stopReason: "error", errorMessage: "403 region blocked", output: [] };
			return { stopReason: "stop", output: [{ type: "image", data: PNG, mimeType: "image/png" }] };
		},
	};
}

/** Models that answer the review call and delegate images to `images`. */
function reviewModels(verdict: string, images: Record<string, unknown> = imageModels()) {
	return {
		...images,
		getModel: () => ({ provider: "openrouter", id: "review-model" }),
		complete: async () => ({ stopReason: "stop", content: [{ type: "text", text: verdict }] }),
	} as never;
}

async function withRepo<T>(callback: (repo: Repository) => Promise<T>): Promise<T> {
	const stub = env.AGENT.getByName(`pipeline-${crypto.randomUUID()}`);
	return runInDurableObject(stub, async (_instance, state) => {
		const repo = new Repository(sqlAdapter(state.storage.sql));
		repo.init();
		return callback(repo);
	});
}

describe("runContentPipeline", () => {
	it("generates images, stores them in R2, emails signed links and records history", async () => {
		await withRepo(async (repo) => {
			const sent: { to: string[]; subject: string; html: string; text: string }[] = [];
			const runId = `run_${crypto.randomUUID()}`;
			repo.claimSlot({ runId, slotKey: `${runId}-morning`, trigger: "manual" });

			const outcome = await runContentPipeline(
				{
					repo,
					config,
					env: PIPELINE_ENV,
					models: imageModels() as never,
					store: r2Store(env.MEDIA!),
					agent: fakeAgent(packageOf(item(1, "AI billing at the counter"), item(2, "Inventory accuracy in stores"))),
					skipReview: true,
					log: (event, data) => repo.log(runId, "info", event, data),
					sendEmail: async (_smtp, message) => {
						sent.push(message);
						return { attempts: 1, recipients: message.to };
					},
				},
				{ runId, slot: "morning" },
			);

			expect(outcome.status).toBe("completed");
			expect(outcome.items).toBe(2);
			expect(outcome.images).toBe(2);
			expect(outcome.stats).toMatchObject({ items: 2, images: 2, inputTokens: 1200, outputTokens: 400, costUsd: 0.0123 });

			// One email, with captions, sources and working signed media links.
			expect(sent).toHaveLength(1);
			expect(sent[0].to).toEqual(["owner@example.test"]);
			expect(sent[0].subject).toContain("Content package");
			expect(sent[0].subject).toContain("2 ideas");
			expect(sent[0].html).toContain("AI billing at the counter");
			expect(sent[0].html).toContain("Image prompt");
			expect(sent[0].html).toContain("A flat illustration of a retail counter, teal and navy palette");
			expect(sent[0].html).toContain("https://news.example.com/1");
			const matches = [...sent[0].html.matchAll(/https:\/\/agent\.example\.workers\.dev\/media\/([^"?]+)\?exp=\d+&amp;sig=[A-Za-z0-9_-]+/g)];
			const mediaLinks = [...new Map(matches.map((match) => [match[1], match])).values()];
			expect(mediaLinks).toHaveLength(2);

			// Every idea carries a signed feedback link pointing at its own index.
			const feedbackLinks = [...sent[0].html.matchAll(/https:\/\/agent\.example\.workers\.dev\/feedback\?run=[^"&]+&amp;item=(\d)&amp;exp=\d+&amp;sig=[A-Za-z0-9_-]+/g)];
			// Each idea renders both verdicts, so the indexes come in pairs.
			expect(feedbackLinks.map((match) => match[1])).toEqual(["0", "0", "1", "1"]);
			expect(sent[0].text).toContain("/feedback?run=");

			// The linked objects really exist in the private bucket: one direct
			// R2 read (proves the bytes landed in the binding) and one through the
			// adapter (proves the surfaced metadata round-trips).
			const store = r2Store(env.MEDIA!);
			for (const match of mediaLinks) {
				const key = decodeURIComponent(match[1]);
				expect(key).toMatch(new RegExp(`^generated/${runId}/`));
				const object = await env.MEDIA.get(key);
				expect(object).not.toBeNull();
				expect(object?.httpMetadata?.contentType).toBe("image/png");
				const viaStore = await store.get(key);
				expect(viaStore?.contentType).toBe("image/png");
				expect(repo.getMedia(key)).toMatchObject({ contentType: "image/png", runId });
			}

			// History is written only after a successful send.
			expect(repo.recentContent(0).map((row) => row.topic)).toEqual(["AI billing at the counter", "Inventory accuracy in stores"]);
			expect(repo.recentLogs(5).some((log) => log.event === "email_sent")).toBe(true);
		});
	});

	it("drops an idea that repeats recent content", async () => {
		await withRepo(async (repo) => {
			repo.recordContent("run_old", [item(9, "AI billing at the store counter")]);
			const runId = `run_${crypto.randomUUID()}`;
			const outcome = await runContentPipeline(
				{
					repo,
					config,
					env: PIPELINE_ENV,
					models: imageModels() as never,
					store: r2Store(env.MEDIA!),
					agent: fakeAgent(packageOf(item(1, "AI billing at the retail counter"), item(2, "Warehouse dispatch automation"))),
					skipReview: true,
					sendEmail: async (_smtp, message) => ({ attempts: 1, recipients: message.to }),
				},
				{ runId, slot: "evening" },
			);
			expect(outcome.items).toBe(1);
			expect(outcome.notes.join(" ")).toContain("Dropped repetitive idea(s): AI billing at the retail counter");
		});
	});

	it("removes ideas dropped by the quality review", async () => {
		await withRepo(async (repo) => {
			const runId = `run_${crypto.randomUUID()}`;
			const outcome = await runContentPipeline(
				{
					repo,
					config,
					env: PIPELINE_ENV,
					models: reviewModels('{"drop":[{"index":0,"reason":"unsupported statistic"}],"notes":["tone is good"]}', imageModels()),
					store: r2Store(env.MEDIA!),
					agent: fakeAgent(packageOf(item(1), item(2))),
					sendEmail: async (_smtp, message) => ({ attempts: 1, recipients: message.to }),
				},
				{ runId, slot: "morning" },
			);
			expect(outcome.items).toBe(1);
			expect(outcome.notes).toContain("Review: tone is good");
			expect(outcome.notes.join(" ")).toContain("Dropped by review");
		});
	});

	it("sends the package even if every image fails", async () => {
		await withRepo(async (repo) => {
			let html = "";
			const runId = `run_${crypto.randomUUID()}`;
			const outcome = await runContentPipeline(
				{
					repo,
					config: { ...config, imageModels: ["blocked"] },
					env: PIPELINE_ENV,
					models: imageModels(["blocked"]) as never,
					store: r2Store(env.MEDIA!),
					agent: fakeAgent(packageOf(item(1), item(2))),
					skipReview: true,
					sendEmail: async (_smtp, message) => {
						html = message.html;
						return { attempts: 1, recipients: message.to };
					},
				},
				{ runId, slot: "morning" },
			);
			expect(outcome.status).toBe("completed");
			expect(outcome.images).toBe(0);
			expect(outcome.notes.join(" ")).toContain("Image generation failed");
			expect(html).toContain("No image for this idea");
		});
	});

	it("reports a storage rejection separately from an image-generation failure", async () => {
		await withRepo(async (repo) => {
			let html = "";
			const runId = `run_${crypto.randomUUID()}`;
			const outcome = await runContentPipeline(
				{
					repo,
					config,
					env: PIPELINE_ENV,
					models: imageModels() as never,
					store: {
						driver: "s3",
						label: "s3:media-bucket",
						put: async () => {
							throw new ObjectStoreError("put", "generated/x.webp", 403, "<Code>SignatureDoesNotMatch</Code>");
						},
						get: async () => null,
						delete: async () => undefined,
					},
					agent: fakeAgent(packageOf(item(1, "AI billing at the counter"))),
					skipReview: true,
					sendEmail: async (_smtp, message) => {
						html = message.html;
						return { attempts: 1, recipients: message.to };
					},
				},
				{ runId, slot: "morning" },
			);
			const notes = outcome.notes.join(" ");
			expect(outcome.status).toBe("completed");
			expect(outcome.images).toBe(0);
			expect(notes).toContain("Image upload failed");
			expect(notes).not.toContain("Image generation failed");
			expect(notes).toContain("HTTP 403");
			expect(html).toContain("No image for this idea");
		});
	});

	it("fails the run when the agent never submits a package", async () => {
		await withRepo(async (repo) => {
			await expect(
				runContentPipeline(
					{
						repo,
						config,
						env: PIPELINE_ENV,
						models: imageModels() as never,
						store: r2Store(env.MEDIA!),
						agent: fakeAgent(undefined),
						skipReview: true,
						sendEmail: async () => ({ attempts: 1, recipients: [] }),
					},
					{ runId: `run_${crypto.randomUUID()}`, slot: "morning" },
				),
			).rejects.toThrow(/No content package/);
		});
	});

	it("refuses to build links without a signing secret", async () => {
		await withRepo(async (repo) => {
			await expect(
				runContentPipeline(
					{
						repo,
						config,
						env: { ...PIPELINE_ENV, DOWNLOAD_SIGNING_SECRET: "" },
						models: imageModels() as never,
						store: r2Store(env.MEDIA!),
						agent: fakeAgent(packageOf(item(1), item(2))),
						skipReview: true,
						sendEmail: async (_smtp, message) => ({ attempts: 1, recipients: message.to }),
					},
					{ runId: `run_${crypto.randomUUID()}`, slot: "morning" },
				),
			).rejects.toThrow(/DOWNLOAD_SIGNING_SECRET/);
		});
	});
});
