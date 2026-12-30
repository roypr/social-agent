/**
 * The agent's tool surface. Each tool is a thin wrapper over a tested function
 * in this directory, with a run-scoped context that records calls for the run
 * statistics and captures the submitted package.
 */

import { defineTool, section, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { renderBrandGuide, type BrandProfile } from "../brand";
import type { AppConfig } from "../config";
import { validateContentPackage, type ContentPackage } from "../content";
import type { Repository } from "../storage";
import { formatRecentTopic } from "../prompt";
import { collectTrends, formatTrendsForPrompt, selectTrends, DEFAULT_MAX_AGE_DAYS, type TrendItem } from "./trends";
import { fetchSource } from "./source";

export interface ToolCallRecord {
	name: string;
	ok: boolean;
	durationMs: number;
}

export interface ToolContext {
	repo: Repository;
	config: AppConfig;
	brand: BrandProfile;
	runId: string;
	now: () => number;
	trendSource?: typeof collectTrends;
	sourceFetcher?: typeof fetchSource;
	/** Set by `submit_content_package`. */
	submitted?: ContentPackage;
	/** Trend URLs returned by `search_trends`, used to reject invented sources. */
	allowlist: Set<string>;
	calls: ToolCallRecord[];
}

const MAX_TREND_URLS = 60;

interface ToolResult {
	output: { type: "text"; text: string }[];
	isError?: true;
}

function text(value: string): ToolResult {
	return { output: [{ type: "text", text: value }] };
}

function errorText(value: string): ToolResult {
	return { output: [{ type: "text", text: value }], isError: true };
}

/**
 * Records every call for the run statistics and the log. A tool that reports a
 * failed result (`isError`) is recorded as a failure even though it returned
 * normally, so the run log reflects what actually happened.
 */
async function traced<T extends ToolResult>(ctx: ToolContext, name: string, run: () => Promise<T>): Promise<T> {
	const started = ctx.now();
	try {
		const result = await run();
		const ok = result?.isError !== true;
		ctx.calls.push({ name, ok, durationMs: ctx.now() - started });
		ctx.repo.log(ctx.runId, ok ? "info" : "warn", "tool_call", {
			name,
			ok,
			durationMs: ctx.now() - started,
			// Tool failures come back as results, so record why for the run log.
			...(ok ? {} : { error: `${result.output?.[0]?.text ?? "tool error"}`.slice(0, 200) }),
		});
		return result;
	} catch (error) {
		ctx.calls.push({ name, ok: false, durationMs: ctx.now() - started });
		ctx.repo.log(ctx.runId, "warn", "tool_call", {
			name,
			ok: false,
			durationMs: ctx.now() - started,
			error: error instanceof Error ? error.message : String(error),
		});
		throw error;
	}
}

const NoArgs = obj({});

const RecentContentArgs = obj({ limit: opt(int({ minimum: 1, maximum: 50 })) });

const SearchTrendsArgs = obj({
	max_age_days: opt(int({ minimum: 1, maximum: 60 })),
	limit: opt(int({ minimum: 5, maximum: 40 })),
});

const FetchSourceArgs = obj({ url: str({ description: "Absolute http(s) URL from the trend list." }) });

const SubmitPackageArgs = obj({
	package_json: str({ description: "The content package as a JSON string, exactly matching the output contract." }),
});

/** Builds the tool registrations for one run. */
export function createToolExtension(ctx: ToolContext): Extension {
	const getBrandInstructions = defineTool({
		name: "get_brand_instructions",
		description: "Load the current brand profile (voice, audience, covered and avoided subjects, content preferences).",
		parameters: NoArgs,
		replay: "safe",
		async execute() {
			return traced(ctx, "get_brand_instructions", async () => text(renderBrandGuide(ctx.brand, ctx.config.platforms)));
		},
	});

	const getRecentContent = defineTool({
		name: "get_recent_content",
		description:
			"List topics that were already covered recently, with the date and the reason each was written. Do not repeat these angles.",
		parameters: RecentContentArgs,
		replay: "safe",
		async execute(args: { limit?: number }) {
			return traced(ctx, "get_recent_content", async () => {
				const since = ctx.now() - ctx.config.historyDays * 86_400_000;
				const recent = ctx.repo.recentContent(since, args.limit ?? 20);
				return text(
					recent.length === 0
						? "No content has been generated in the history window."
						: recent.map(formatRecentTopic).join("\n"),
				);
			});
		},
	});

	const searchTrends = defineTool({
		name: "search_trends",
		description:
			"Collect current trends from the configured trend feeds, filtered for freshness, brand relevance and avoided subjects.",
		parameters: SearchTrendsArgs,
		replay: "safe",
		async execute(args: { max_age_days?: number; limit?: number }) {
			return traced(ctx, "search_trends", async () => {
				const collection = await (ctx.trendSource ?? collectTrends)({
					industryFeeds: ctx.config.industryFeeds,
					primaryFeedUrl: ctx.config.trendsFeedUrl,
					now: ctx.now(),
				});
				for (const feed of collection.feeds) {
					if (feed.error) ctx.repo.log(ctx.runId, "warn", "feed_error", { url: feed.url, error: feed.error });
				}
				const selected = selectTrends(collection.items, {
					keywords: ctx.brand.keywords,
					avoid: ctx.brand.avoid,
					maxAgeDays: args.max_age_days ?? DEFAULT_MAX_AGE_DAYS,
					limit: args.limit ?? 25,
				});
				for (const item of selected.slice(0, MAX_TREND_URLS)) ctx.allowlist.add(item.url);
				const failed = collection.feeds.filter((feed) => feed.error);
				const footer = failed.length ? `\n\n(unavailable feeds: ${failed.map((feed) => feed.url).join(", ")})` : "";
				return text(`${formatTrendsForPrompt(selected)}${footer}`);
			});
		},
	});

	const fetchSourceTool = defineTool({
		name: "fetch_source",
		description: "Fetch and extract the readable text of one article from the trend list, with its publication date.",
		parameters: FetchSourceArgs,
		replay: "safe",
		async execute(args: { url: string }) {
			return traced(ctx, "fetch_source", async () => {
				try {
					const doc = await (ctx.sourceFetcher ?? fetchSource)(args.url, { maxChars: 5000 });
					return text(
						[
							`URL: ${doc.url}`,
							`Title: ${doc.title ?? "(untitled)"}`,
							`Published: ${doc.publishedAt ?? "unknown"}`,
							`Words: ${doc.wordCount}`,
							"",
							doc.text,
						].join("\n"),
					);
				} catch (error) {
					return errorText(`Could not read ${args.url}: ${error instanceof Error ? error.message : String(error)}`);
				}
			});
		},
	});

	const submitContentPackage = defineTool({
		name: "submit_content_package",
		description:
			"Submit the finished content package. Call this exactly once, when the research and copy are complete. Invalid packages are rejected with the exact problems to fix.",
		parameters: SubmitPackageArgs,
		replay: "safe",
		async execute(args: { package_json: string }) {
			return traced(ctx, "submit_content_package", async () => {
				const result = validateContentPackage(args.package_json, {
					maxItems: ctx.config.maxPackageItems,
					minItems: 2,
					platforms: ctx.config.platforms,
				});
				if (!result.ok || !result.data) {
					return errorText(`Package rejected:\n- ${result.errors.join("\n- ")}\nFix these and call submit_content_package again.`);
				}
				if (ctx.allowlist.size === 0) {
					return errorText(
						"Package rejected: no trends have been collected yet. Call search_trends first, then cite the URLs it returns.",
					);
				}
				const unknownSources = result.data.items
					.flatMap((item) => item.sources.map((source) => source.url))
					.filter((url) => !ctx.allowlist.has(url));
				if (unknownSources.length > 0) {
					return errorText(
						`Package rejected: these sources were not returned by search_trends:\n- ${unknownSources.join("\n- ")}\nCite only URLs from the trend list, or fetch them first with fetch_source.`,
					);
				}
				ctx.submitted = result.data;
				return text(`Package accepted with ${result.data.items.length} idea(s). Research is complete.`);
			});
		},
	});

	return {
		name: "social_agent",
		tools: [getBrandInstructions, getRecentContent, searchTrends, fetchSourceTool, submitContentPackage] as ToolRegistration[],
		sections: [
			section(
				"role",
				() =>
					"You are the content agent for one brand. You research current developments, choose the 2-3 most useful angles for the brand's audience, and write platform-specific social posts. You deliver drafts for human review; you never publish.",
				{ tag: false },
			),
			section(
				"research_rules",
				() =>
					[
						"Work in this order: search_trends -> pick candidate angles -> fetch_source for each item you keep -> submit_content_package.",
						"Only cite URLs that search_trends returned. Never invent a source, a statistic, a study or a quote.",
						"If a source does not support a claim, state the effect qualitatively instead of adding a number.",
						"Reject trends that are popular but irrelevant to the brand's audience, and trends about avoided subjects.",
						"Do not repeat an angle from get_recent_content. A different framing of the same subject counts as repetition.",
						"Each idea must be a single, concrete angle that the reader could act on this week.",
					].join("\n"),
			),
			section("output_contract", () => {
				const platformBlocks = ctx.config.platforms
					.map((platform) => `        "${platform}": { "caption": "...", "hashtags": ["Tag"] }`)
					.join(",\n");
				return [
					"submit_content_package takes `package_json`, a JSON string with this shape:",
					`{
  "summary": "one line editorial note (optional)",
  "items": [
    {
      "topic": "the specific development and the takeaway, not just the theme (one line, max 160 chars)",
      "reason": "why this matters to the audience now (1-2 sentences)",
      "sources": [{ "title": "...", "url": "https://...", "published_at": "YYYY-MM-DD" }],
      "platforms": {
${platformBlocks}
      },
      "image_prompt": "a concrete visual description for an image model; describe style, subject and palette; stick to Image style described in system prompt.",
      "alt_text": "one sentence describing the image for accessibility"
    }
  ]
}`,
					`Include a post for each platform listed under "Platforms required this run" (${ctx.config.platforms.join(", ")}) and for no other platform. Captions must be adapted per platform, not copy-pasted. Hashtags are written without the leading '#'.`,
					"2 items is better than 3 thin ones; 3 is the maximum.",
				].join("\n");
			}),
			section("submission", () => "The run is only successful once submit_content_package returns 'Package accepted'. Do not stop before that."),
		],
	};
}

/** Trend URLs the model may cite in this run (exposed for tests and diagnostics). */
export type { TrendItem };
