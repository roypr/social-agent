import { describe, expect, it } from "vitest";
import { assertPublicUrl, extractPublishedAt, fetchSource, parseTechmemePermalink } from "../../src/tools/source";

describe("assertPublicUrl", () => {
	it("accepts public http(s) URLs", () => {
		expect(assertPublicUrl("https://example.com/a?b=1").hostname).toBe("example.com");
		expect(assertPublicUrl("http://news.example.org").protocol).toBe("http:");
	});

	it("rejects invalid, non-http and private targets", () => {
		expect(() => assertPublicUrl("not a url")).toThrow(/valid URL/);
		expect(() => assertPublicUrl("file:///etc/passwd")).toThrow(/Unsupported protocol/);
		for (const host of ["http://localhost:8787/x", "http://127.0.0.1/x", "http://10.1.2.3/x", "http://192.168.0.5/x", "http://169.254.169.254/latest/meta-data", "http://172.20.0.1/x", "http://service.internal/x", "http://printer.local/x"]) {
			expect(() => assertPublicUrl(host), host).toThrow(/private address/);
		}
	});
});

describe("extractPublishedAt", () => {
	it("reads common publication date formats", () => {
		expect(extractPublishedAt('<meta property="article:published_time" content="2026-12-07T10:00:00Z" />')).toBe("2026-12-07T10:00:00.000Z");
		expect(extractPublishedAt('<script type="application/ld+json">{"datePublished":"2026-12-06"}</script>')).toBe("2026-12-06T00:00:00.000Z");
		expect(extractPublishedAt('<time datetime="2026-12-05T08:00:00+05:30">then</time>')).toBe("2026-12-05T02:30:00.000Z");
		expect(extractPublishedAt("<html></html>")).toBeUndefined();
		expect(extractPublishedAt('<meta property="article:published_time" content="nonsense" />')).toBeUndefined();
	});
});

describe("fetchSource", () => {
	const page = `<html><head><title>Retailers automate billing</title>
		<meta property="article:published_time" content="2026-12-07T06:00:00Z" /></head>
		<body><script>track()</script><p>${"Retail chains are replacing manual billing with automated systems. ".repeat(10)}</p></body></html>`;

	it("returns readable text, title and publication date", async () => {
		const doc = await fetchSource("https://news.example.com/retail", {
			fetcher: async (url) => ({ url, status: 200, contentType: "text/html", body: page }),
		});
		expect(doc.title).toBe("Retailers automate billing");
		expect(doc.publishedAt).toBe("2026-12-07T06:00:00.000Z");
		expect(doc.text).toContain("automated systems");
		expect(doc.text).not.toContain("track()");
		expect(doc.wordCount).toBeGreaterThan(50);
	});

	it("refuses binary payloads and pages with too little text", async () => {
		await expect(
			fetchSource("https://example.com/file.pdf", { fetcher: async (url) => ({ url, status: 200, contentType: "application/pdf", body: "%PDF" }) }),
		).rejects.toThrow(/Unsupported content type/);
		await expect(
			fetchSource("https://example.com/empty", { fetcher: async (url) => ({ url, status: 200, contentType: "text/html", body: "<html><body>hi</body></html>" }) }),
		).rejects.toThrow(/Not enough readable text/);
	});

	it("validates the URL before fetching", async () => {
		await expect(fetchSource("http://169.254.169.254/latest")).rejects.toThrow(/private address/);
	});
});

/**
 * Techmeme's feed links to a permalink anchor inside the day page, which holds
 * every story of the day. These fixtures mirror that layout: a river of unrelated
 * headlines, the story the anchor marks, and the publisher page it links to.
 */
const techmemeItemUrl = "https://www.bloomberg.com/news/articles/2026-12-11/texas-data-centers";

const techmemePage = `<html><head><title>Techmeme</title></head><body>
	<div>Top News ${"OpenAI releases a model and partners announce data centers. ".repeat(10)}</div>
	<DIV CLASS="clus"><A NAME="a261212p10"></A>
	<DIV CLASS="item"><CITE><A HREF="http://www.bloomberg.com/">Bloomberg</A>:</CITE>
	<DIV CLASS="ii"><A HREF="${techmemeItemUrl}"><IMG CLASS="ill" SRC="/i10.jpg"></A>
	<STRONG CLASS="L1"><A CLASS="ourh" HREF="${techmemeItemUrl}">Texas grid operator says 286 of 429 data center projects lack a customer</A></STRONG></DIV>
	<DIV CLASS="dbpt"><DIV CLASS="di"><A HREF="https://x.com/reporter/status/1">Two-thirds of the projects seeking grid connections don't yet have a customer&hellip;</A></DIV></DIV>
	</DIV></DIV>
	<DIV CLASS="clus"><A NAME="a261212p9"></A>
	<DIV CLASS="item"><STRONG CLASS="L1"><A CLASS="ourh" HREF="https://example.org/unrelated">An unrelated story from earlier in the day</A></STRONG></DIV></DIV>
	</body></html>`;

const techmemeArticle = `<html><head><title>ERCOT: most Texas data centers lack customers</title>
	<meta property="article:published_time" content="2026-12-11T14:00:00Z" /></head>
	<body><p>${"ERCOT said most data center projects asking for grid connections have no customer yet. ".repeat(10)}</p></body></html>`;

describe("parseTechmemePermalink", () => {
	it("reads the anchor and day of Techmeme permalinks only", () => {
		expect(parseTechmemePermalink("https://www.techmeme.com/261212/p10#a261212p10")).toEqual({ anchor: "a261212p10", day: "2026-12-12" });
		expect(parseTechmemePermalink("https://techcrunch.com/2026/12/11/story/")).toBeUndefined();
	});
});

describe("fetchSource on Techmeme permalinks", () => {
	it("returns the publisher article instead of the day page", async () => {
		const requested: string[] = [];
		const doc = await fetchSource("https://www.techmeme.com/261212/p10#a261212p10", {
			maxChars: 5000,
			fetcher: async (url) => {
				requested.push(url);
				const body = url === techmemeItemUrl ? techmemeArticle : techmemePage;
				return { url, status: 200, contentType: "text/html", body };
			},
		});

		expect(requested).toEqual(["https://www.techmeme.com/261212/p10#a261212p10", techmemeItemUrl]);
		expect(doc.title).toBe("ERCOT: most Texas data centers lack customers");
		expect(doc.publishedAt).toBe("2026-12-11T14:00:00.000Z");
		expect(doc.text).toContain("ERCOT said most data center projects");
		expect(doc.text).not.toContain("Top News");
		expect(doc.text).not.toContain("unrelated story");
		// Citations are checked against the trend URL, so keep the permalink here.
		expect(doc.url).toBe("https://www.techmeme.com/261212/p10#a261212p10");
	});

	it("falls back to the Techmeme summary when the publisher refuses the fetch", async () => {
		const doc = await fetchSource("https://www.techmeme.com/261212/p10#a261212p10", {
			fetcher: async (url) => {
				if (url === techmemeItemUrl) throw new Error("HTTP 403");
				return { url, status: 200, contentType: "text/html", body: techmemePage };
			},
		});

		expect(doc.title).toBe("Texas grid operator says 286 of 429 data center projects lack a customer");
		expect(doc.text).toContain("don't yet have a customer");
		expect(doc.text).not.toContain("Top News");
		expect(doc.text).not.toContain("unrelated story");
		expect(doc.publishedAt).toBe("2026-12-12");
	});

	it("ignores a publisher link that would be an SSRF target", async () => {
		const requested: string[] = [];
		const doc = await fetchSource("https://www.techmeme.com/261212/p10#a261212p10", {
			fetcher: async (url) => {
				requested.push(url);
				const body = techmemePage.replaceAll(techmemeItemUrl, "http://169.254.169.254/latest/meta-data");
				return { url, status: 200, contentType: "text/html", body };
			},
		});

		expect(requested).toHaveLength(1);
		expect(doc.text).toContain("don't yet have a customer");
	});
});
