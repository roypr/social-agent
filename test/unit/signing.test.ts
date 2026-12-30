import { describe, expect, it } from "vitest";
import { signFeedbackUrl, signMediaUrl, verifyFeedbackSignature, verifyMediaSignature } from "../../src/lib/signing";

const SECRET = "test-signing-secret-0123456789";
const KEY = "generated/run_1/1-ai-billing.png";

describe("signed media links", () => {
	it("builds an absolute, encoded, expiring URL", async () => {
		const signed = await signMediaUrl({ key: KEY, secret: SECRET, baseUrl: "https://agent.example.workers.dev", now: 1_000_000 });
		expect(signed.expiresAt).toBe(1_000 + 7 * 24 * 60 * 60);
		expect(signed.url).toContain("https://agent.example.workers.dev/media/generated/run_1/1-ai-billing.png?exp=");
		expect(signed.url).toMatch(/&sig=[A-Za-z0-9_-]+$/);
	});

	it("verifies its own signature", async () => {
		const signed = await signMediaUrl({ key: KEY, secret: SECRET, now: 0, ttlSeconds: 60 });
		const url = new URL(signed.url, "https://x.test");
		await expect(
			verifyMediaSignature({
				key: KEY,
				expiresAt: Number(url.searchParams.get("exp")),
				signature: url.searchParams.get("sig") ?? "",
				secret: SECRET,
				now: 1_000,
			}),
		).resolves.toBe(true);
	});

	it("rejects an expired link", async () => {
		const signed = await signMediaUrl({ key: KEY, secret: SECRET, now: 0, ttlSeconds: 60 });
		const url = new URL(signed.url, "https://x.test");
		await expect(
			verifyMediaSignature({
				key: KEY,
				expiresAt: Number(url.searchParams.get("exp")),
				signature: url.searchParams.get("sig") ?? "",
				secret: SECRET,
				now: 120_000,
			}),
		).resolves.toBe(false);
	});

	it("rejects a tampered key, signature or secret", async () => {
		const signed = await signMediaUrl({ key: KEY, secret: SECRET, now: 0, ttlSeconds: 600 });
		const url = new URL(signed.url, "https://x.test");
		const expiresAt = Number(url.searchParams.get("exp"));
		const signature = url.searchParams.get("sig") ?? "";

		await expect(verifyMediaSignature({ key: "generated/other.png", expiresAt, signature, secret: SECRET, now: 0 })).resolves.toBe(false);
		await expect(verifyMediaSignature({ key: KEY, expiresAt, signature: signature.slice(0, -2) + "aa", secret: SECRET, now: 0 })).resolves.toBe(false);
		await expect(verifyMediaSignature({ key: KEY, expiresAt, signature, secret: "another-secret-0123456789", now: 0 })).resolves.toBe(false);
	});
});

describe("signed feedback links", () => {
	const LINK = { runId: "run_1", itemIndex: 2 };

	async function parse(params: { verdict?: "good" | "bad" } = {}) {
		const signed = await signFeedbackUrl({ ...LINK, secret: SECRET, baseUrl: "https://agent.example.workers.dev", now: 0, ttlSeconds: 600, ...params });
		const url = new URL(signed.url);
		return {
			signed,
			url,
			expiresAt: Number(url.searchParams.get("exp")),
			signature: url.searchParams.get("sig") ?? "",
		};
	}

	it("builds an absolute link that carries the run, the idea and the verdict prefill", async () => {
		const { signed, url } = await parse({ verdict: "bad" });
		expect(signed.expiresAt).toBe(600);
		expect(url.pathname).toBe("/feedback");
		expect(url.searchParams.get("run")).toBe("run_1");
		expect(url.searchParams.get("item")).toBe("2");
		expect(url.searchParams.get("v")).toBe("bad");
		expect(url.searchParams.get("sig")).toMatch(/^[A-Za-z0-9_-]+$/);
	});

	it("verifies its own signature and rejects an expired one", async () => {
		const { expiresAt, signature } = await parse();
		await expect(verifyFeedbackSignature({ ...LINK, expiresAt, signature, secret: SECRET, now: 1_000 })).resolves.toBe(true);
		await expect(verifyFeedbackSignature({ ...LINK, expiresAt, signature, secret: SECRET, now: 900_000 })).resolves.toBe(false);
	});

	it("rejects another idea, another run or a tampered signature", async () => {
		const { expiresAt, signature } = await parse();
		await expect(verifyFeedbackSignature({ runId: "run_1", itemIndex: 3, expiresAt, signature, secret: SECRET, now: 0 })).resolves.toBe(false);
		await expect(verifyFeedbackSignature({ runId: "run_2", itemIndex: 2, expiresAt, signature, secret: SECRET, now: 0 })).resolves.toBe(false);
		await expect(
			verifyFeedbackSignature({ ...LINK, expiresAt, signature: signature.slice(0, -2) + "aa", secret: SECRET, now: 0 }),
		).resolves.toBe(false);
	});

	it("keeps feedback tokens and media signatures in separate domains", async () => {
		const { expiresAt, signature } = await parse();
		// The same bytes are not accepted as a media signature for any key.
		await expect(verifyMediaSignature({ key: `fb1|run_1|2|${expiresAt}`, expiresAt, signature, secret: SECRET, now: 0 })).resolves.toBe(false);

		const media = await signMediaUrl({ key: KEY, secret: SECRET, now: 0, ttlSeconds: 600 });
		const mediaUrl = new URL(media.url, "https://x.test");
		const mediaExpires = Number(mediaUrl.searchParams.get("exp"));
		await expect(
			verifyFeedbackSignature({
				runId: "run_1",
				itemIndex: 2,
				expiresAt: mediaExpires,
				signature: mediaUrl.searchParams.get("sig") ?? "",
				secret: SECRET,
				now: 0,
			}),
		).resolves.toBe(false);
	});
});
