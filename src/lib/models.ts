/**
 * OpenRouter access through Pi AI's provider.
 *
 * Keeping model access here means the agent code never depends on provider
 * details, and model identifiers stay configuration (see `loadConfig`).
 */

import type { Api, AssistantMessage, ImageModel, Model } from "@earendil-works/pi-ai";
import { createModels, type MutableModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";

export const PROVIDER_ID = "openrouter";
export const IMAGE_API = "openrouter-images";

/**
 * Builds a model registry authenticated with the Worker's OpenRouter key.
 *
 * Completion budgets are clamped to `maxOutputTokens`: the catalog advertises
 * very large maxima, and OpenRouter reserves credit for the requested maximum,
 * so an unclamped request can be rejected with a 402 on a small balance.
 */
export function createModelGateway(input: { apiKey: string; maxOutputTokens: number }): MutableModels {
	const { apiKey, maxOutputTokens } = input;
	const models = createModels({
		authContext: {
			env: async (name) => (name === "OPENROUTER_API_KEY" ? apiKey : undefined),
			fileExists: async () => false,
		},
	});

	const base = openrouterProvider();
	models.setProvider({
		...base,
		getModels: () =>
			base.getModels().map((model) => ({
				...model,
				maxTokens: Math.min(model.maxTokens || maxOutputTokens, maxOutputTokens),
			})),
	});
	return models;
}

/** Session-level model reference, the shape `AgentChange.model` takes. */
export function modelRef(id: string): { provider: string; modelId: string } {
	return { provider: PROVIDER_ID, modelId: id };
}

/** Model reference for `PiHarness` session defaults. */
export function piModel(id: string): { provider: string; id: string } {
	return { provider: PROVIDER_ID, id };
}

export function getTextModel(models: MutableModels, id: string): Model<Api> {
	const model = models.getModel(PROVIDER_ID, id);
	if (!model) throw new Error(`Unknown OpenRouter text model "${id}"`);
	return model;
}

export interface GeneratedImage {
	/** Base64 image bytes, as returned by the provider. */
	data: string;
	mimeType: string;
	model: string;
}

/**
 * Generates one image, trying each configured model in order. A model that is
 * unavailable in the caller's region (OpenRouter returns 403) falls through to
 * the next candidate instead of failing the run.
 *
 * `timeoutMs` is one deadline for the whole chain, not per attempt: a slow
 * primary must not leave the fallbacks a fresh budget each, which would let a
 * single image outrun the run.
 */
export async function generateImage(
	models: MutableModels,
	modelIds: string[],
	prompt: string,
	options: { timeoutMs?: number } = {},
): Promise<GeneratedImage> {
	const { timeoutMs } = options;
	const failures: string[] = [];
	const signal = timeoutMs && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
	for (const id of modelIds) {
		const model = models.getModelOfType("image", PROVIDER_ID, id) as ImageModel<typeof IMAGE_API> | undefined;
		if (!model) {
			failures.push(`${id}: not in the OpenRouter image catalog`);
			continue;
		}
		const result = await models.generateImages(
			model,
			{ input: [{ type: "text", text: prompt }] },
			signal ? { signal } : undefined,
		);
		const part = result.output?.find((entry) => entry.type === "image");
		if (result.stopReason === "stop" && part?.type === "image" && part.data) {
			return { data: part.data, mimeType: part.mimeType || "image/png", model: id };
		}
		const reason = signal?.aborted ? `timed out after ${timeoutMs}ms` : (result.errorMessage ?? `stopped with ${result.stopReason}`);
		failures.push(`${id}: ${truncateError(reason)}`);
		if (signal?.aborted) break; // no budget left for the remaining candidates
	}
	throw new Error(`Image generation failed. ${failures.join(" | ")}`);
}

/** Concatenated text of one assistant message. */
export function messageText(message: Pick<AssistantMessage, "content">): string {
	return message.content
		.filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
		.map((part) => part.text)
		.join("\n")
		.trim();
}

/** Single-turn completion used for the final quality review. */
export async function completeText(
	models: MutableModels,
	model: Model<Api>,
	input: { system: string; prompt: string; maxTokens?: number; temperature?: number },
): Promise<string> {
	const message = await models.complete(model, {
		systemPrompt: input.system,
		messages: [{ role: "user", content: input.prompt, timestamp: Date.now() }],
	}, {
		maxTokens: input.maxTokens,
		temperature: input.temperature,
	});
	if (message.stopReason === "error") throw new Error(`Model error: ${message.errorMessage ?? "unknown"}`);
	if (message.stopReason === "length") throw new Error("Model output was truncated at maxTokens");
	return messageText(message);
}

function truncateError(message: string): string {
	const compact = message.replace(/\s+/g, " ").trim();
	return compact.length > 200 ? `${compact.slice(0, 200)}…` : compact;
}
