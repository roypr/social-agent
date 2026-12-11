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
 */
export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: process.env.WRANGLER_CONFIG || "./wrangler.jsonc" },
			miniflare: { bindings: { ...readDevVars(), RUN_E2E: process.env.RUN_E2E ?? "" } },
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
