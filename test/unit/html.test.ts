import { describe, expect, it } from "vitest";
import { decodeEntities, extractDescription, extractReadable, extractTitle, htmlToText, truncate } from "../../src/lib/html";

describe("decodeEntities", () => {
	it("decodes named, decimal and hex entities", () => {
		expect(decodeEntities("A &amp; B &quot;quoted&quot; &#39;x&#39; &#x2014; end")).toBe("A & B \"quoted\" 'x' — end");
	});

	it("leaves unknown entities untouched", () => {
		expect(decodeEntities("&unknown; &amp;")).toBe("&unknown; &");
	});
});

describe("htmlToText", () => {
	it("drops scripts, styles and markup but keeps paragraphs", () => {
		const html = `
			<html><head><style>.a{color:red}</style><script>var x = "<p>no</p>";</script></head>
			<body><!-- comment --><h1>Head &amp; line</h1><p>First paragraph.</p><p>Second&nbsp;paragraph.</p></body></html>`;
		const text = htmlToText(html);
		expect(text).not.toContain("color:red");
		expect(text).not.toContain("var x");
		expect(text).not.toContain("comment");
		expect(text).toContain("Head & line");
		expect(text).toContain("First paragraph.");
		expect(text).toContain("Second paragraph.");
	});

	it("turns break tags into newlines and collapses runs of whitespace", () => {
		expect(htmlToText("<p>One</p><br/><p>Two    three</p>")).toBe("One\n\nTwo three");
	});
});

describe("title and description extraction", () => {
	const html = `
		<html><head>
			<title>Fallback title | Site</title>
			<meta property="og:title" content="OG title &amp; more" />
			<meta name="description" content="A short description." />
		</head><body><h1>Body heading</h1></body></html>`;

	it("prefers og:title then falls back", () => {
		expect(extractTitle(html)).toBe("OG title & more");
		expect(extractTitle("<html><head><title>Only title</title></head></html>")).toBe("Only title");
		expect(extractTitle("<html><body><h1>Heading <em>here</em></h1></body></html>")).toBe("Heading here");
		expect(extractTitle("<html></html>")).toBeUndefined();
	});

	it("reads the meta description", () => {
		expect(extractDescription(html)).toBe("A short description.");
		expect(extractDescription("<html></html>")).toBeUndefined();
	});
});

describe("truncate and extractReadable", () => {
	it("truncates on a word boundary with an ellipsis", () => {
		const text = "alpha beta gamma delta epsilon";
		expect(truncate(text, 100)).toBe(text);
		expect(truncate(text, 12)).toBe("alpha beta…");
	});

	it("assembles the readable parts of a page", () => {
		const page = extractReadable(`<html><head><title>Title</title></head><body><script>x()</script><p>${"word ".repeat(50)}</p></body></html>`, 60);
		expect(page.title).toBe("Title");
		expect(page.text.length).toBeLessThanOrEqual(61);
		expect(page.text).not.toContain("x()");
	});
});
