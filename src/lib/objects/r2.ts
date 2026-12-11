/**
 * Native R2 binding adapter. No network hop and no credentials: the Worker
 * runtime does the work, so this remains the cheapest driver.
 */

import type { ObjectStore, PutOptions } from "./types";
import { ObjectStoreError } from "./types";

export function r2Store(bucket: R2Bucket): ObjectStore {
	return {
		driver: "r2",
		label: "r2",
		async put(key: string, body: Uint8Array, options: PutOptions): Promise<void> {
			const written = await bucket.put(key, body, {
				httpMetadata: { contentType: options.contentType, cacheControl: options.cacheControl },
				customMetadata: options.metadata,
			});
			if (!written) throw new ObjectStoreError("put", key, undefined, "bucket rejected the write");
		},
		async get(key: string) {
			const object = await bucket.get(key);
			if (!object) return null;
			return {
				body: object.body as ReadableStream<Uint8Array>,
				contentType: object.httpMetadata?.contentType,
				cacheControl: object.httpMetadata?.cacheControl,
				etag: object.httpEtag,
				size: object.size,
			};
		},
		async delete(key: string): Promise<void> {
			await bucket.delete(key);
		},
	};
}
