import { describe, expect, it } from "vitest";
import { signMediaUrl, verifyMediaSignature } from "../../src/lib/signing";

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
