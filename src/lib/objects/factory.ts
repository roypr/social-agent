/**
 * Resolves the media object store from the Worker environment.
 *
 * Resolution rules (see docs/object-storage-plan.md):
 * 1. `MEDIA_DRIVER=none` → no store: images are skipped and reported.
 * 2. `MEDIA_DRIVER=s3` → S3-compatible adapter; missing config fails loudly.
 * 3. `MEDIA_DRIVER=r2` → R2 binding; a missing binding fails loudly.
 * 4. Unset → auto-detect: R2 binding wins, else complete S3 config, else none.
 */

import type { Env } from "../../config";
import { r2Store } from "./r2";
import { s3Store, type S3StoreConfig } from "./s3";
import type { ObjectStore } from "./types";

const REQUIRED_S3_KEYS = ["S3_ENDPOINT", "S3_REGION", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;

export function createObjectStore(env: Partial<Env>): ObjectStore | undefined {
	const driver = env.MEDIA_DRIVER?.trim();
	if (driver === "none") return undefined;
	if (driver === "s3") return s3Store(s3ConfigFrom(env));
	if (driver === "r2") {
		if (!env.MEDIA) throw new Error('MEDIA_DRIVER is "r2" but the MEDIA R2 binding is not configured');
		return r2Store(env.MEDIA);
	}
	if (driver) throw new Error(`MEDIA_DRIVER "${driver}" is not one of "r2", "s3" or "none"`);

	// Unset: R2 binding first, else a complete S3 configuration, else none.
	if (env.MEDIA) return r2Store(env.MEDIA);
	if (isCompleteS3Config(env)) return s3Store(s3ConfigFrom(env));
	return undefined;
}

function isCompleteS3Config(env: Partial<Env>): boolean {
	return REQUIRED_S3_KEYS.every((key) => env[key]?.trim());
}

/**
 * Builds the S3 adapter config from env, failing loudly when required keys are
 * absent: an explicit-but-incomplete configuration is an operator error.
 */
export function s3ConfigFrom(env: Partial<Env>): S3StoreConfig {
	const missing = REQUIRED_S3_KEYS.filter((key) => !env[key]?.trim());
	if (missing.length > 0) throw new Error(`Missing S3 media configuration: ${missing.join(", ")}`);

	return {
		endpoint: env.S3_ENDPOINT!.trim(),
		region: env.S3_REGION!.trim(),
		bucket: env.S3_BUCKET!.trim(),
		accessKeyId: env.S3_ACCESS_KEY_ID!.trim(),
		secretAccessKey: env.S3_SECRET_ACCESS_KEY!.trim(),
		sessionToken: env.S3_SESSION_TOKEN?.trim() || undefined,
		forcePathStyle: (env.S3_FORCE_PATH_STYLE?.trim() || "true").toLowerCase() !== "false",
	};
}
