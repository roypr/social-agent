import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { createModelGateway, generateImage, getTextModel } from "../../src/lib/models";
import { completeText } from "../../src/lib/models";

/** `RUN_E2E=1` opts into the live suites; everything else stays offline. */
export const ENABLED = (env as unknown as Record<string, string>).RUN_E2E === "1";

const config = loadConfig(env as never);

describe.skipIf(!ENABLED)("live OpenRouter", () => {
	const models = createModelGateway({ apiKey: env.OPENROUTER_API_KEY, maxOutputTokens: 512 });

	it("completes a text prompt with the configured model", async () => {
		const reply = await completeText(models, getTextModel(models, config.textModel), {
			system: "Answer with one word.",
			prompt: "Reply with pong.",
			maxTokens: 64,
			temperature: 0,
		});
		expect(reply.toLowerCase()).toContain("pong");
	}, 60_000);

	it("generates an image with the configured image model", async (ctx) => {
		let image;
		try {
			image = await generateImage(models, config.imageModels, "A flat vector illustration of a shop counter, teal and navy, no text");
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			// The image endpoints reserve credit per request and some models are
			// geo-restricted, so an exhausted account or blocked region is reported
			// rather than failing the suite. Configure credits to run this fully.
			if (/insufficient credits|not available in your region|402|403/i.test(message)) {
				console.warn(`image e2e skipped: ${message.slice(0, 240)}`);
				ctx.skip();
				return;
			}
			throw error;
		}
		expect(image.model).toBeTruthy();
		expect(image.mimeType).toMatch(/^image\//);
		// Real PNG/JPEG payloads are far larger than a few hundred bytes.
		expect(atob(image.data).length).toBeGreaterThan(5_000);
	}, 120_000);
});
