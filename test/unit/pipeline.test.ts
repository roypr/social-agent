import { describe, expect, it } from "vitest";
import { localDateKey, SCHEDULES, slotKey } from "../../src/schedule";
import { buildInstructions, buildRunPrompt, formatInTimezone, formatRecentTopic, RECENT_REASON_CHARS } from "../../src/prompt";
import { parseBrandProfile, splitBrandMarkdown } from "../../src/brand";
import { base64ToBytes, extractJsonObject, formatLocalTimestamp, reviewPackage, runContentPipeline, slugify } from "../../src/pipeline";
import { summariseTranscript } from "../../src/lib/transcript";
import { createModelGateway, generateImage, getTextModel, modelRef, piModel } from "../../src/lib/models";
import { SAMPLE_BRAND } from "../fixtures/brand";

describe("schedules", () => {
	it("expresses 09:00 and 17:00 IST as UTC cron", () => {
		expect(SCHEDULES.morning).toBe("30 3 * * *");
		expect(SCHEDULES.evening).toBe("30 11 * * *");
	});

	it("computes the local date key in Asia/Kolkata", () => {
		// 2026-12-07T19:00Z is already 08 Dec in IST.
		expect(localDateKey(new Date("2026-12-07T19:00:00Z"))).toBe("2026-12-08");
		expect(localDateKey(new Date("2026-12-08T03:30:00Z"))).toBe("2026-12-08");
	});

	it("builds one occurrence key per slot and a unique key per manual run", () => {
		expect(slotKey("morning", new Date("2026-12-08T03:30:00Z"))).toBe("2026-12-08-morning");
		expect(slotKey("evening", new Date("2026-12-08T11:30:00Z"))).toBe("2026-12-08-evening");
		expect(slotKey("manual", new Date("2026-12-08T11:30:00Z"))).toBe(`2026-12-08-manual-${Date.parse("2026-12-08T11:30:00Z")}`);
	});
});

describe("prompts", () => {
	const split = splitBrandMarkdown(SAMPLE_BRAND);
	const brand = parseBrandProfile(split.base, split.platformGuidance);

	it("formats times in IST", () => {
		expect(formatInTimezone(new Date("2026-12-08T03:30:00Z"))).toBe("8 Dec 2026, 09:00");
	});

	it("puts the brand, recency list and budget into the system instructions", () => {
		const instructions = buildInstructions({
			brand,
			recentTopics: ["AI billing at the store counter"],
			now: new Date("2026-12-08T03:30:00Z"),
			slot: "morning",
			maxItems: 3,
			platforms: ["linkedin", "facebook"],
		});
		expect(instructions).toContain("morning content package");
		expect(instructions).toContain("Northwind Retail Tools");
		expect(instructions).toContain("AI billing at the store counter");
		expect(instructions).toContain("## Platforms required this run\nlinkedin, facebook\n");
		expect(instructions).toContain("Produce 2-3 content items");
	});

	it("sends only the platform guidance for the platforms this run generates", () => {
		const instructions = buildInstructions({
			brand,
			recentTopics: [],
			now: new Date("2026-12-08T03:30:00Z"),
			slot: "morning",
			maxItems: 3,
			platforms: ["facebook"],
		});
		expect(instructions).toContain("### Facebook");
		expect(instructions).toContain("120-180 words, conversational, at most 4 hashtags.");
		// Guidance for the platforms this run does not generate must not reach the model.
		expect(instructions).not.toContain("### LinkedIn");
		expect(instructions).not.toContain("90-160 words");
		expect(instructions).not.toContain("### Reddit");
		expect(instructions).not.toContain("No hashtags, plain title.");
		expect(instructions).toContain("## Platforms required this run\nfacebook\n");
		expect(instructions).toContain("and for no others");
	});

	it("says so when there is no history yet", () => {
		const instructions = buildInstructions({ brand, recentTopics: [], now: new Date(), slot: "evening", maxItems: 2, platforms: ["reddit"] });
		expect(instructions).toContain("- none yet");
		expect(instructions).toContain("Produce 2 content items");
	});

	it("gives each recent topic a date and the reason it was written", () => {
		expect(formatRecentTopic({ topic: "AI billing at the counter", reason: "Retailers announced automated billing.", createdAt: Date.parse("2026-12-08T03:30:00Z") })).toBe(
			"- 2026-12-08 · AI billing at the counter — Retailers announced automated billing.",
		);
		// Bare strings stay supported for callers without history details.
		expect(formatRecentTopic("Warehouse robot pricing")).toBe("- Warehouse robot pricing");
	});

	it("shortens long reasons on a word boundary", () => {
		const line = formatRecentTopic({
			topic: "AI billing at the counter",
			reason: "Retailers announced automated billing this week, ".repeat(10),
		});
		const [, reason] = line.split(" — ");
		expect(reason.length).toBeLessThanOrEqual(RECENT_REASON_CHARS + 1);
		expect(reason.endsWith("…")).toBe(true);
		// No half-words at the cut: the character before the ellipsis ends a word.
		expect(reason.slice(0, -1)).toBe(reason.slice(0, -1).trimEnd());
	});

	it("builds a run prompt that names the slot", () => {
		expect(buildRunPrompt({ slot: "evening", now: new Date("2026-12-08T11:30:00Z") })).toContain("evening run");
	});

	it("carries owner feedback into the instructions, and stays quiet without it", () => {
		const feedback = [
			{
				id: 1,
				runId: "run_1",
				itemIndex: 0,
				topic: "AI billing at the store counter",
				verdict: "bad" as const,
				note: "Hype words in the first line.",
				better: "We cut the queue from four minutes to forty seconds.",
				createdAt: 1_000,
			},
		];
		const withFeedback = buildInstructions({
			brand,
			recentTopics: [],
			feedback,
			now: new Date("2026-12-08T03:30:00Z"),
			slot: "morning",
			maxItems: 3,
			platforms: ["linkedin"],
		});
		expect(withFeedback).toContain("## Owner feedback on earlier packages (apply it to this run)");
		expect(withFeedback).toContain("Hype words in the first line.");
		expect(withFeedback).toContain("instead: We cut the queue from four minutes to forty seconds.");
		// The correction must land before the budget, so it is read with the rules.
		expect(withFeedback.indexOf("Owner feedback")).toBeLessThan(withFeedback.indexOf("## Budget"));

		const withoutFeedback = buildInstructions({
			brand,
			recentTopics: [],
			now: new Date("2026-12-08T03:30:00Z"),
			slot: "morning",
			maxItems: 3,
			platforms: ["linkedin"],
		});
		expect(withoutFeedback).not.toContain("Owner feedback");
	});
});

describe("pipeline helpers", () => {
	it("slugifies topics for object keys", () => {
		expect(slugify("AI billing at the counter!")).toBe("ai-billing-at-the-counter");
		expect(slugify("!!!")).toBe("content");
		expect(slugify("x".repeat(80)).length).toBe(48);
	});

	it("decodes base64 image payloads", () => {
		const bytes = base64ToBytes(btoa("PNG"));
		expect(new TextDecoder().decode(bytes)).toBe("PNG");
	});

	it("extracts JSON from fenced or chatty model output", () => {
		expect(extractJsonObject('```json\n{"drop":[],"notes":["ok"]}\n```')).toEqual({ drop: [], notes: ["ok"] });
		expect(extractJsonObject('Here you go: {"drop":[{"index":1,"reason":"unsupported"}]} thanks')).toEqual({ drop: [{ index: 1, reason: "unsupported" }] });
		expect(extractJsonObject("no json here")).toBeUndefined();
		expect(extractJsonObject("{broken")).toBeUndefined();
	});

	it("formats the local timestamp for the email", () => {
		expect(formatLocalTimestamp(new Date("2026-12-08T03:30:00Z"), "morning")).toBe("8 Dec 2026, 09:00 IST (morning)");
	});
});

describe("quality review", () => {
	const models = {
		complete: async () => ({
			content: [{ type: "text", text: '{"drop":[{"index":1,"reason":"unsupported statistic"}],"notes":["linkedin copy is strong"]}' }],
			stopReason: "stop",
		}),
		getModel: () => ({ provider: "openrouter", id: "review-model" }),
	} as never;

	it("returns drops and notes for a model response", async () => {
		const review = await reviewPackage(models, "review-model", {
			package: { items: [{ topic: "A" }, { topic: "B" }] } as never,
			brand: parseBrandProfile(SAMPLE_BRAND),
			recentTopics: [],
		});
		expect(review.drop).toEqual([{ index: 1, reason: "unsupported statistic" }]);
		expect(review.notes).toEqual(["Review: linkedin copy is strong"]);
	});

	it("never fails the run when the review call breaks", async () => {
		const failing = { complete: async () => { throw new Error("502"); }, getModel: () => ({}) } as never;
		const review = await reviewPackage(failing, "review-model", {
			package: { items: [] } as never,
			brand: parseBrandProfile(SAMPLE_BRAND),
			recentTopics: [],
		});
		expect(review.drop).toEqual([]);
		expect(review.notes[0]).toContain("Quality review failed (502)");
	});

	it("ignores out-of-range drop indexes", async () => {
		const outOfRange = { complete: async () => ({ content: [{ type: "text", text: '{"drop":[{"index":9,"reason":"x"}]}' }], stopReason: "stop" }), getModel: () => ({}) } as never;
		const review = await reviewPackage(outOfRange, "m", { package: { items: [{ topic: "A" }] } as never, brand: parseBrandProfile(SAMPLE_BRAND), recentTopics: [] });
		expect(review.drop).toEqual([]);
	});
});

describe("model gateway", () => {
	const gateway = createModelGateway({ apiKey: "sk-test", maxOutputTokens: 1024 });

	it("clamps completion budgets so a request cannot reserve more credit than configured", () => {
		const model = getTextModel(gateway, "anthropic/claude-sonnet-5");
		expect(model.maxTokens).toBe(1024);
		expect(modelRef("x")).toEqual({ provider: "openrouter", modelId: "x" });
		expect(piModel("x")).toEqual({ provider: "openrouter", id: "x" });
	});

	it("throws for an unknown model id", () => {
		expect(() => getTextModel(gateway, "not/a-model")).toThrow(/Unknown OpenRouter text model/);
	});

	it("fails over to the next image model when one is unavailable", async () => {
		const calls: string[] = [];
		const stub = {
			getModelOfType: (_type: string, _provider: string, id: string) => ({ id }),
			generateImages: async (model: { id: string }) => {
				calls.push(model.id);
				if (model.id === "blocked-model") return { stopReason: "error", errorMessage: "403 region blocked", output: [] };
				return { stopReason: "stop", output: [{ type: "image", data: btoa("img"), mimeType: "image/png" }] };
			},
		} as never;

		const image = await generateImage(stub, ["blocked-model", "good-model"], "a prompt");
		expect(calls).toEqual(["blocked-model", "good-model"]);
		expect(image).toEqual({ data: btoa("img"), mimeType: "image/png", model: "good-model" });
	});

	it("reports every failure when no image model works", async () => {
		const stub = {
			getModelOfType: () => undefined,
			generateImages: async () => ({ stopReason: "error", output: [] }),
		} as never;
		await expect(generateImage(stub, ["a", "b"], "prompt")).rejects.toThrow(/not in the OpenRouter image catalog/);
	});

	it("gives up after the configured timeout instead of stalling the run", async () => {
		const calls: string[] = [];
		const stub = {
			getModelOfType: (_type: string, _provider: string, id: string) => ({ id }),
			generateImages: (model: { id: string }, _context: unknown, options?: { signal?: AbortSignal }) => {
				calls.push(model.id);
				return new Promise((resolve) => {
					const finish = () => resolve({ stopReason: "aborted", output: [] });
					if (options?.signal?.aborted) finish();
					else options?.signal?.addEventListener("abort", finish, { once: true });
				});
			},
		} as never;

		await expect(generateImage(stub, ["slow-model", "fallback-model"], "a prompt", { timeoutMs: 25 })).rejects.toThrow(
			/timed out after 25ms/,
		);
		// One deadline covers the whole chain: the fallback gets no fresh budget.
		expect(calls).toEqual(["slow-model"]);
	});

	it("arms no deadline when no timeout is configured", async () => {
		const seen: unknown[] = [];
		const stub = {
			getModelOfType: () => ({ id: "m" }),
			generateImages: async (_model: unknown, _context: unknown, options?: unknown) => {
				seen.push(options);
				return { stopReason: "stop", output: [{ type: "image", data: btoa("img"), mimeType: "image/png" }] };
			},
		} as never;

		await generateImage(stub, ["m"], "prompt");
		expect(seen).toEqual([undefined]);
	});
});

describe("transcript summary", () => {
	it("sums usage across assistant turns and counts tool results", () => {
		const summary = summariseTranscript([
			{ model: [{ role: "assistant", usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { total: 0.001 } } }] },
			{ model: [{ role: "toolResult" }] },
			{ model: [{ role: "assistant", usage: { input: 200, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 230, cost: { total: 0.002 } } }] },
			{ model: [{ role: "user" }] },
		] as never);
		expect(summary).toEqual({ inputTokens: 300, outputTokens: 50, costUsd: expect.closeTo(0.003, 6), toolResults: 1, assistantTurns: 2 });
	});

	it("handles entries without messages or usage", () => {
		expect(summariseTranscript([{ model: [{ role: "assistant" }] }, {}] as never).assistantTurns).toBe(1);
	});
});

describe("pipeline entry", () => {
	it("is exported as a function (covered in depth by the integration suite)", () => {
		expect(typeof runContentPipeline).toBe("function");
	});
});
