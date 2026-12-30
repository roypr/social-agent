import { describe, expect, it } from "vitest";
import { formatFeedbackForPrompt, validateFeedback, type FeedbackRecord } from "../../src/feedback";

const base = { runId: "run_1", itemIndex: 0, verdict: "bad" };

function record(overrides: Partial<FeedbackRecord> = {}): FeedbackRecord {
	return {
		id: 1,
		runId: "run_1",
		itemIndex: 0,
		topic: "AI billing at the store counter",
		verdict: "bad",
		createdAt: 1_000,
		...overrides,
	};
}

describe("feedback contract", () => {
	it("accepts a rejection that says what was wrong", () => {
		const result = validateFeedback({ ...base, note: "Two hashtags too many and the hook is a question." });
		expect(result.ok).toBe(true);
		expect(result.data?.note).toContain("hashtags");
	});

	it("rejects a rejection that says nothing at all", () => {
		const result = validateFeedback({ ...base });
		expect(result.ok).toBe(false);
		expect(result.errors.join(" | ")).toContain("say what was wrong");
	});

	it("accepts a bare approval, which needs no explanation", () => {
		expect(validateFeedback({ ...base, verdict: "good" }).ok).toBe(true);
	});

	it("treats empty form fields as absent and coerces the index", () => {
		const result = validateFeedback({ ...base, itemIndex: "2", platform: "", note: "  ", better: "Say it plainer." });
		expect(result.ok).toBe(true);
		expect(result.data).toMatchObject({ itemIndex: 2, platform: undefined, note: undefined, better: "Say it plainer." });
	});

	it("rejects an unsupported platform and an unknown verdict", () => {
		expect(validateFeedback({ ...base, note: "x", platform: "myspace" }).ok).toBe(false);
		expect(validateFeedback({ ...base, note: "x", verdict: "meh" }).ok).toBe(false);
	});

	it("parses a JSON body the way the tool receives it", () => {
		expect(validateFeedback(JSON.stringify({ ...base, note: "too hypey" })).ok).toBe(true);
		expect(validateFeedback("{not json").errors[0]).toContain("invalid JSON");
	});
});

describe("feedback prompt lines", () => {
	it("names the topic, the complaint and the correction", () => {
		const lines = formatFeedbackForPrompt([
			record({ note: "Hype words in the first line.", better: "We cut the queue from four minutes to forty seconds." }),
		]);
		expect(lines).toEqual([
			'- Rejected: "AI billing at the store counter" — why: Hype words in the first line. — instead: We cut the queue from four minutes to forty seconds.',
		]);
	});

	it("marks the platform when the note is about one post", () => {
		const lines = formatFeedbackForPrompt([record({ platform: "reddit", note: "Title reads like an ad." })]);
		expect(lines[0]).toContain('"AI billing at the store counter" (reddit)');
	});

	it("records an approval as something to keep doing", () => {
		const lines = formatFeedbackForPrompt([record({ verdict: "good", note: undefined, better: undefined })]);
		expect(lines[0]).toContain("Keep: ");
		expect(lines[0]).toContain("the owner approved this angle");
	});

	it("shortens a long correction instead of pasting the whole post", () => {
		const [line] = formatFeedbackForPrompt([record({ better: "Build the queue that never stops moving. ".repeat(20) })]);
		expect(line).toContain("instead: Build the queue");
		expect(line.length).toBeLessThan(500);
		expect(line.endsWith("…")).toBe(true);
	});
});
