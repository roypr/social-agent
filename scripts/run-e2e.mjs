// Cross-platform entry for the live end-to-end suite (sets RUN_E2E=1 for the tests).
import { spawnSync } from "node:child_process";

const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.e2e.config.ts"], {
	stdio: "inherit",
	env: { ...process.env, RUN_E2E: "1" },
});
process.exit(result.status ?? 1);
