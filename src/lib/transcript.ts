/** Token and tool accounting for one agent run, read from the Pi transcript. */

import type { EntryRecord } from "@earendil-works/pi-durable";

export interface TranscriptSummary {
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
	toolResults: number;
	assistantTurns: number;
}

/**
 * Sums usage across the assistant messages in a transcript. Providers report
 * cost in USD, so this is what the run log records for Cost testing.
 */
export function summariseTranscript(entries: readonly EntryRecord[]): TranscriptSummary {
	const summary: TranscriptSummary = { inputTokens: 0, outputTokens: 0, costUsd: 0, toolResults: 0, assistantTurns: 0 };
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if (message.role === "assistant") {
				summary.assistantTurns++;
				const usage = message.usage;
				if (!usage) continue;
				// Cached prompt tokens are still prompt tokens; report everything sent.
				summary.inputTokens += (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
				summary.outputTokens += usage.output ?? 0;
				summary.costUsd += usage.cost?.total ?? 0;
			} else if (message.role === "toolResult") {
				summary.toolResults++;
			}
		}
	}
	return summary;
}
