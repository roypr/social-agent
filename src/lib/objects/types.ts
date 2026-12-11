/**
 * Storage-agnostic object store contract for generated media.
 *
 * The pipeline writes through `ObjectStore.put` and the `/media/:key` route
 * reads through `ObjectStore.get`; neither knows which provider is behind it.
 * Deliberately small: put/get/delete. Anything provider-shaped (multipart,
 * presigning, listing) would just move the R2 coupling into a different file.
 */

export interface PutOptions {
	contentType: string;
	cacheControl?: string;
	/** Free-form metadata; `s3Store` maps these to `x-amz-meta-*` headers. */
	metadata?: Record<string, string>;
}

export interface StoredObject {
	body: ReadableStream<Uint8Array>;
	contentType?: string;
	cacheControl?: string;
	/** Verbatim provider etag (quoting style may differ between drivers). */
	etag?: string;
	size?: number;
}

export interface ObjectStore {
	readonly driver: "r2" | "s3";
	/** e.g. "s3:social-agent-media" — for run notes and logs, never includes secrets. */
	readonly label: string;
	put(key: string, body: Uint8Array, options: PutOptions): Promise<void>;
	/** Resolves `null` when the object does not exist. */
	get(key: string): Promise<StoredObject | null>;
	delete(key: string): Promise<void>;
}

export class ObjectStoreError extends Error {
	constructor(
		readonly operation: "put" | "get" | "delete",
		readonly key: string,
		readonly status: number | undefined,
		message: string,
	) {
		super(`${operation} ${key} failed${status ? ` (HTTP ${status})` : ""}: ${message}`);
		this.name = "ObjectStoreError";
	}
}
