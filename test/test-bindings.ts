import { existsSync, readFileSync } from "node:fs";

/** Reads `.dev.vars` (git-ignored) so tests can use the same local secrets as `wrangler dev`. */
export function readDevVars(path = ".dev.vars"): Record<string, string> {
	if (!existsSync(path)) return {};
	const bindings: Record<string, string> = {};
	for (const line of readFileSync(path, "utf8").split("\n")) {
		const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
		if (!match) continue;
		bindings[match[1]] = match[2].replace(/^["']|["']$/g, "");
	}
	return bindings;
}
