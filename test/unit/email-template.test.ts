import { describe, expect, it } from "vitest";
import { emailSubject, escapeHtml, formatHashtags, renderEmail, type EmailPayload } from "../../src/email/template";

const payload: EmailPayload = {
	generatedAt: "8 Dec 2026, 09:00 IST (morning)",
	slot: "morning",
	linkTtlDays: 7,
	notes: ["Review: the second idea repeats last week's angle."],
	items: [
		{
			topic: "AI billing at the counter <script>alert(1)</script>",
			reason: "Queues are the bottleneck & owners know it.",
			sources: [{ title: "Retailers automate billing", url: "https://news.example.com/retail?q=1&x=2", publishedAt: "2026-12-07" }],
			posts: [
				{ platform: "linkedin", label: "LinkedIn", caption: "Four seconds per bill.\nThat is the whole story.", hashtags: ["RetailAI", "billing"] },
				{ platform: "reddit", label: "Reddit", caption: "Shorter queues. Happier customers.", hashtags: [] },
			],
			imageUrl: "https://agent.example.workers.dev/media/generated/1.png?exp=1&sig=abc",
			altText: "A store counter with a billing tablet",
			imagePrompt: "A flat illustration of a store counter <b>at rush hour</b> & warm light",
		},
	],
};

describe("email rendering", () => {
	it("builds a dated subject with the idea count", () => {
		expect(emailSubject(payload)).toBe("Content package · 8 Dec 2026, 09:00 IST (morning) · 1 idea");
		expect(emailSubject({ ...payload, items: [payload.items[0], payload.items[0]] })).toContain("2 ideas");
	});

	it("escapes HTML in every user-visible field", () => {
		const { html } = renderEmail(payload);
		expect(html).not.toContain("<script>alert(1)</script>");
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).toContain("Queues are the bottleneck &amp; owners know it.");
		expect(html).toContain("q=1&amp;x=2");
	});

	it("includes captions, hashtags, sources, notes, image and download link", () => {
		const { html } = renderEmail(payload);
		expect(html).toContain("Four seconds per bill.");
		expect(html).toContain("#RetailAI #billing");
		expect(html).toContain("Retailers automate billing");
		expect(html).toContain("2026-12-07");
		expect(html).toContain("Reviewer notes");
		expect(html).toContain("the second idea repeats last week&#39;s angle");
		expect(html).toContain('<img src="https://agent.example.workers.dev/media/generated/1.png?exp=1&amp;sig=abc"');
		expect(html).toContain("Image links expire in 7 days");
	});

	it("renders a plain-text alternative with the same facts", () => {
		const { text } = renderEmail(payload);
		expect(text).toContain("1. AI billing at the counter <script>alert(1)</script>");
		expect(text).toContain("[LinkedIn]");
		expect(text).toContain("#RetailAI #billing");
		expect(text).toContain("https://news.example.com/retail?q=1&x=2");
		expect(text).toContain("Image: https://agent.example.workers.dev/media/generated/1.png?exp=1&sig=abc");
	});

	it("explains a missing image instead of rendering a broken tag", () => {
		const withoutImage = { ...payload, items: [{ ...payload.items[0], imageUrl: undefined }] };
		const { html } = renderEmail(withoutImage);
		expect(html).toContain("No image for this idea");
		expect(html).not.toContain("<img");
	});

	it("carries the image prompt so a missing image can be recreated by hand", () => {
		const { html, text } = renderEmail(payload);
		expect(html).toContain("Image prompt");
		expect(html).toContain("A flat illustration of a store counter &lt;b&gt;at rush hour&lt;/b&gt; &amp; warm light");
		expect(html).not.toContain("<b>at rush hour</b>");
		expect(text).toContain("Image prompt: A flat illustration of a store counter <b>at rush hour</b> & warm light");

		// The prompt is the fallback for a failed image, so it must survive one.
		const failed = renderEmail({ ...payload, items: [{ ...payload.items[0], imageUrl: undefined }] });
		expect(failed.html).toContain("Image prompt");
		expect(failed.text).toContain("Image prompt:");
	});

	it("renders a feedback link per idea when one was signed", () => {
		const url = "https://agent.example.workers.dev/feedback?run=run_1&item=0&exp=99&sig=abc";
		const { html, text } = renderEmail({ ...payload, items: [{ ...payload.items[0], feedbackUrl: url }] });

		// The template appends the verdict prefill; the link itself is escaped.
		expect(html).toContain("run=run_1&amp;item=0&amp;exp=99&amp;sig=abc&amp;v=good");
		expect(html).toContain("run=run_1&amp;item=0&amp;exp=99&amp;sig=abc&amp;v=bad");
		expect(text).toContain("Good idea: https://agent.example.workers.dev/feedback?run=run_1&item=0&exp=99&sig=abc&v=good");
		expect(text).toContain("Not good: https://agent.example.workers.dev/feedback?run=run_1&item=0&exp=99&sig=abc&v=bad");

		// Without a public base URL there is no link, and no dangling prompt either.
		const { html: bare } = renderEmail(payload);
		expect(bare).not.toContain("Was this idea useful?");
	});

	it("exposes small helpers", () => {
		expect(escapeHtml(`"'&<>`)).toBe("&quot;&#39;&amp;&lt;&gt;");
		expect(formatHashtags(["#one", "two"])).toBe("#one #two");
		expect(formatHashtags([])).toBe("");
	});
});
