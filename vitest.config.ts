import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { readDevVars } from "./test/test-bindings.ts";

/**
 * Local secrets come from `.dev.vars` (git-ignored) and are passed to Miniflare
 * as bindings, so tests can exercise the same code paths as the deployed Worker.
 */

/**
 * Unit and integration tests must never reach a paid or stateful service, so the
 * real secrets from `.dev.vars` are replaced with values that fail fast. The e2e
 * suite (vitest.e2e.config.ts) uses the real ones.
 */
export const OFFLINE_BINDINGS: Record<string, string> = {
	OPENROUTER_API_KEY: "sk-or-offline-test-key",
	SMTP_HOST: "smtp.invalid",
	SMTP_PORT: "587",
	SMTP_USERNAME: "offline",
	SMTP_PASSWORD: "offline",
	SMTP_FROM: "agent@example.test",
	SMTP_TO: "owner@example.test",
	DOWNLOAD_SIGNING_SECRET: "offline-signing-secret-0123456789",
	ADMIN_TOKEN: "offline-admin-token-0123456789",
};

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: { bindings: { ...readDevVars(), ...OFFLINE_BINDINGS } },
		}),
	],
	test: {
		include: ["test/unit/**/*.test.ts", "test/integration/**/*.test.ts"],
		testTimeout: 30_000,
		hookTimeout: 30_000,
		pool: "forks",
	},
});
