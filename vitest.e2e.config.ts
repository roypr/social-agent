import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { readDevVars } from "./test/test-bindings.ts";

/**
 * End-to-end tests run against the real services (OpenRouter, SMTP, live RSS)
 * using the credentials in `.dev.vars`. They are skipped unless RUN_E2E=1 so a
 * normal `npm test` never spends money or sends mail.
 */
export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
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
