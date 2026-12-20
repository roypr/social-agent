import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { r2Store } from "../../src/lib/objects";
import { signMediaUrl } from "../../src/lib/signing";

const BASE = "https://agent.example.workers.dev";

function fetchWorker(path: string, init?: RequestInit): Promise<Response> {
	return exports.default.fetch(new Request(`${BASE}${path}`, init));
}

/** Same request, plus the offline admin token from OFFLINE_BINDINGS. */
function fetchAuthed(path: string, init?: RequestInit): Promise<Response> {
	const headers = new Headers(init?.headers);
	headers.set("authorization", `Bearer ${env.ADMIN_TOKEN}`);
	return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

describe("worker HTTP surface", () => {
	it("describes itself at the root", async () => {
		const response = await fetchWorker("/");
		expect(response.status).toBe(200);
		const body = (await response.json()) as { name: string; endpoints: Record<string, string> };
		expect(body.name).toBe("social-agent");
		expect(Object.keys(body.endpoints)).toContain("GET /health");
	});

	it("reports health with both schedules", async () => {
		const response = await fetchWorker("/health");
		expect(response.status).toBe(200);
		const body = (await response.json()) as { ok: boolean; schedules: { cron?: string }[] };
		expect(body.ok).toBe(true);
		expect(body.schedules).toHaveLength(2);
	});

	it("accepts a brand update, rejects an empty one and reflects the change", async () => {
		const markdown = "# Brand profile\n\n## Overall tone\nWarm but brief.\n";
		const ok = await fetchAuthed("/brand", { method: "PUT", body: markdown });
		expect(ok.status).toBe(200);

		const health = (await (await fetchWorker("/health")).json()) as { brandUpdatedAt: number };
		const saved = (await ok.json()) as { updatedAt: number };
		expect(health.brandUpdatedAt).toBe(saved.updatedAt);

		const rejected = await fetchAuthed("/brand", { method: "PUT", body: "nope" });
		expect(rejected.status).toBe(400);
	});

	it("shows the current brand instructions and what a run would receive", async () => {
		const markdown = [
			"# Brand profile",
			"",
			"## Overall tone",
			"Plain-spoken and practical.",
			"",
			"## Platform guidance",
			"",
			"### LinkedIn",
			"90-160 words, at most 3 hashtags.",
			"",
			"### Reddit",
			"No hashtags, plain title.",
		].join("\n");
		const saved = await fetchAuthed("/brand", { method: "PUT", body: markdown });
		expect(saved.status).toBe(200);
		expect(((await saved.json()) as { platformGuidanceUpdated: boolean }).platformGuidanceUpdated).toBe(true);

		const response = await fetchAuthed("/brand");
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			markdown: string;
			platforms: string[];
			platformGuidance: Record<string, { content: string }>;
			effective: string;
		};
		// The stored profile no longer carries the platform sections.
		expect(body.markdown).toContain("## Overall tone");
		expect(body.markdown).not.toContain("90-160 words");
		expect(body.platformGuidance.linkedin.content).toBe("90-160 words, at most 3 hashtags.");
		expect(body.platformGuidance.reddit.content).toBe("No hashtags, plain title.");
		// The env selects linkedin, facebook and reddit by default (wrangler.jsonc).
		expect(body.platforms).toEqual(["linkedin", "facebook", "reddit"]);
		expect(body.effective).toContain("### LinkedIn");
		expect(body.effective).toContain("### Facebook");
	});

	it("reads and writes one platform's guidance on its own", async () => {
		const put = await fetchAuthed("/brand/platforms/reddit", { method: "PUT", body: "400-600 words, no hashtags." });
		expect(put.status).toBe(200);

		const one = await fetchAuthed("/brand/platforms/reddit");
		expect(one.status).toBe(200);
		const body = (await one.json()) as { platform: string; content: string; updatedAt: number; configured: boolean };
		expect(body.platform).toBe("reddit");
		expect(body.content).toBe("400-600 words, no hashtags.");
		expect(body.updatedAt).toBeGreaterThan(0);
		expect(body.configured).toBe(true);

		const all = (await (await fetchAuthed("/brand/platforms")).json()) as {
			configured: string[];
			supported: string[];
			guidance: Record<string, { content: string }>;
		};
		expect(all.supported).toEqual(["linkedin", "facebook", "reddit"]);
		expect(all.guidance.reddit.content).toBe("400-600 words, no hashtags.");
		// Editing one platform leaves the others alone.
		expect(all.guidance.linkedin.content).toContain("90-160 words");

		// An empty body clears the platform's guidance.
		const cleared = await fetchAuthed("/brand/platforms/reddit", { method: "PUT", body: "   " });
		expect(((await cleared.json()) as { cleared: boolean }).cleared).toBe(true);
		const after = (await (await fetchAuthed("/brand/platforms/reddit")).json()) as { content: string; updatedAt: number };
		expect(after.content).toBe("");
		expect(after.updatedAt).toBe(0);

		expect((await fetchAuthed("/brand/platforms/instagram")).status).toBe(400);
		expect((await fetchAuthed("/brand/platforms/instagram", { method: "PUT", body: "x" })).status).toBe(400);
	});

	it("rejects a brand document that names an unsupported platform", async () => {
		const body = "# Brand profile\n\n## Overall tone\nPractical.\n\n## Platform guidance\n\n### Instagram\n40-90 words.\n";
		const response = await fetchAuthed("/brand", { method: "PUT", body });
		expect(response.status).toBe(400);
		expect(((await response.json()) as { error: string }).error).toContain("Instagram");
	});

	it("returns 404 for unknown routes and rejects GET on /run", async () => {
		expect((await fetchWorker("/nope")).status).toBe(404);
		expect((await fetchWorker("/run")).status).toBe(404);
	});

	it("reports a failed manual run instead of throwing", async () => {
		const response = await fetchAuthed("/run", { method: "POST", body: JSON.stringify({ slot: "evening" }) });
		// Offline sandbox key: the run is recorded as failed and the API says so.
		expect(response.status).toBe(409);
		const body = (await response.json()) as { status: string; reason?: string };
		expect(body.status).toBe("failed");
		expect(body.reason).toBeTruthy();
	});

	describe("admin token gate", () => {
		it("keeps /health, / and the signed media downloads public", async () => {
			expect((await fetchWorker("/health")).status).toBe(200);
			expect((await fetchWorker("/")).status).toBe(200);
		});

		it("rejects the protected routes without a token", async () => {
			const denied = await fetchWorker("/status");
			expect(denied.status).toBe(401);
			expect(denied.headers.get("www-authenticate")).toContain("Bearer");
			expect((await fetchWorker("/run", { method: "POST", body: "{}" })).status).toBe(401);
			expect((await fetchWorker("/brand", { method: "PUT", body: "# Brand\n\n## Tone\nWarm.\n" })).status).toBe(401);
			expect((await fetchWorker("/brand")).status).toBe(401);
			expect((await fetchWorker("/brand/platforms")).status).toBe(401);
			expect((await fetchWorker("/brand/platforms/linkedin")).status).toBe(401);
			expect((await fetchWorker("/brand/platforms/linkedin", { method: "PUT", body: "x" })).status).toBe(401);
		});

		it("rejects a wrong token, a truncated token and a non-bearer scheme", async () => {
			const truncated = { authorization: `Bearer ${env.ADMIN_TOKEN.slice(0, 8)}` };
			expect((await fetchWorker("/status", { headers: truncated })).status).toBe(401);
			expect((await fetchWorker("/status", { headers: { authorization: "Basic dXNlcjpwYXNz" } })).status).toBe(401);
		});

		it("does not touch the brand when the token is rejected", async () => {
			const ok = await fetchAuthed("/brand", { method: "PUT", body: "# Brand profile\n\n## Overall tone\nWarm but brief.\n" });
			expect(ok.status).toBe(200);

			const before = (await (await fetchWorker("/health")).json()) as { brandUpdatedAt: number };
			const denied = await fetchWorker("/brand", { method: "PUT", body: "# Hostile brand\n\n## Overall tone\nAngry.\n" });
			expect(denied.status).toBe(401);

			const after = (await (await fetchWorker("/health")).json()) as { brandUpdatedAt: number };
			expect(after.brandUpdatedAt).toBe(before.brandUpdatedAt);
		});

		it("accepts /status with the token", async () => {
			const response = await fetchAuthed("/status");
			expect(response.status).toBe(200);
			const body = (await response.json()) as { name: string };
			expect(body.name).toBe("social-agent");
		});
	});

	describe("media downloads", () => {
		const key = `generated/test-${crypto.randomUUID()}/1-sample.png`;
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

		it("serves an object with a valid signature", async () => {
			await r2Store(env.MEDIA).put(key, bytes, { contentType: "image/png" });
			const signed = await signMediaUrl({ key, secret: env.DOWNLOAD_SIGNING_SECRET, baseUrl: BASE, ttlSeconds: 600 });
			const response = await fetchWorker(new URL(signed.url).pathname + new URL(signed.url).search);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toContain("image/png");
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
		});

		it("rejects a missing, invalid or expired signature", async () => {
			const signed = await signMediaUrl({ key, secret: env.DOWNLOAD_SIGNING_SECRET, baseUrl: BASE, ttlSeconds: 600 });
			const url = new URL(signed.url);
			const path = url.pathname;

			expect((await fetchWorker(path)).status).toBe(401);
			expect((await fetchWorker(`${path}?exp=${url.searchParams.get("exp")}&sig=deadbeef`)).status).toBe(403);

			const expired = await signMediaUrl({ key, secret: env.DOWNLOAD_SIGNING_SECRET, baseUrl: BASE, ttlSeconds: -60 });
			const expiredUrl = new URL(expired.url);
			expect((await fetchWorker(`${path}?exp=${expiredUrl.searchParams.get("exp")}&sig=${expiredUrl.searchParams.get("sig")}`)).status).toBe(403);
		});

		it("returns 404 for a signed but missing object", async () => {
			const missingKey = "generated/does-not-exist.png";
			const signed = await signMediaUrl({ key: missingKey, secret: env.DOWNLOAD_SIGNING_SECRET, baseUrl: BASE });
			const url = new URL(signed.url);
			expect((await fetchWorker(`${url.pathname}?exp=${url.searchParams.get("exp")}&sig=${url.searchParams.get("sig")}`)).status).toBe(404);
		});
	});
});
