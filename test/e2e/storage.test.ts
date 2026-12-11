import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createObjectStore } from "../../src/lib/objects";

const ENABLED = (env as unknown as Record<string, string>).RUN_E2E === "1";

/**
 * Live object-storage round-trip for whatever driver the deployment resolves
 * (R2 by default, S3-compatible when MEDIA_DRIVER=s3 with the S3_* settings).
 * Verifies put → get → delete against the real provider, including that the
 * content type survives the round-trip.
 *
 * Run with: RUN_E2E=1 npm run test:e2e -- storage
 */
describe.skipIf(!ENABLED)("live object storage", () => {
	it("stores, reads back and deletes an object through the configured driver", async () => {
		const store = createObjectStore(env);
		if (!store) throw new Error("No object store resolved; check MEDIA_DRIVER and the S3_* configuration");

		const key = `e2e/probe-${Date.now()}.txt`;
		const body = new TextEncoder().encode("social-agent object storage probe");
		await store.put(key, body, {
			contentType: "text/plain",
			cacheControl: "private, max-age=600",
			metadata: { runId: "e2e-probe" },
		});

		const object = await store.get(key);
		expect(object).not.toBeNull();
		expect(object!.contentType).toContain("text/plain");
		expect(await new Response(object!.body).text()).toBe("social-agent object storage probe");

		await store.delete(key);
		await expect(store.get(key)).resolves.toBeNull();
	}, 60_000);
});
