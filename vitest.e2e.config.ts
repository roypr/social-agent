import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { readDevVars } from "./test/test-bindings.ts";

/**
 * End-to-end tests run against the real services (OpenRouter, SMTP, live RSS,
 * object storage) using the credentials in `.dev.vars`. They are skipped unless
 * RUN_E2E=1 so a normal `npm test` never spends money or sends mail.
 *
 * WRANGLER_CONFIG overrides the deployment variant, e.g.
 * RUN_E2E=1 WRANGLER_CONFIG=wrangler.s3.jsonc npm run test:e2e -- storage
 *
 * Media links in an e2e email are signed with the local `DOWNLOAD_SIGNING_SECRET`
 * while the worker under test is a throwaway instance, so `PUBLIC_BASE_URL` is
 * pinned to a local origin: a link from a test email must never look like a
 * production download it cannot validate. Real emails come from real runs.
 */
export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: process.env.WRANGLER_CONFIG || "./wrangler.jsonc" },
			miniflare: {
				bindings: {
					...readDevVars(),
					PUBLIC_BASE_URL: "http://127.0.0.1:8787",
					RUN_E2E: process.env.RUN_E2E ?? "",
				},
			},
		}),
	],
	test: {
		include: ["test/e2e/**/*.test.ts"],
		testTimeout: 180_000,
		hookTimeout: 60_000,
		pool: "forks",
		fileParallelism: false,
	},
});
