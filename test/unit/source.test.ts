import { describe, expect, it } from "vitest";
import { assertPublicUrl, extractPublishedAt, fetchSource } from "../../src/tools/source";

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
