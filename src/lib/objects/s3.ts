/**
 * S3-compatible adapter: AWS S3, OCI Object Storage (S3 Compatibility API),
 * Backblaze B2, MinIO and R2's own S3 API — all speak SigV4 PUT/GET/DELETE.
 *
 * aws4fetch signs with `fetch` + WebCrypto and adds no Node built-ins. The
 * payload hash is computed here and sent as `x-amz-content-sha256` so the
 * object is fully signed (aws4fetch would otherwise declare UNSIGNED-PAYLOAD).
 */

import { AwsClient } from "aws4fetch";
import { ObjectStoreError, type ObjectStore, type PutOptions } from "./types";

export interface S3StoreConfig {
	endpoint: string; // https://s3.eu-central-1.amazonaws.com
	region: string; // eu-central-1 | eu-frankfurt-1 (OCI)
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
	sessionToken?: string; // AWS temporary credentials only
	forcePathStyle: boolean; // true for OCI / R2 / MinIO / B2; false for AWS
}

export function s3Store(config: S3StoreConfig): ObjectStore {
	const client = new AwsClient({
		accessKeyId: config.accessKeyId,
		secretAccessKey: config.secretAccessKey,
		sessionToken: config.sessionToken,
		service: "s3",
		region: config.region,
		// Transient 5xx/429 responses are retried inside this client; a signature
		// or policy error is returned on the first attempt, since retrying cannot
		// change the outcome. PUT is idempotent (same key, same bytes), so a retry
		// never duplicates an object — which is why the run reports the result in
		// the same email instead of sending a follow-up.
		retries: 2,
	});

	const endpoint = config.endpoint.replace(/\/+$/, "");

	/** Path-style: `endpoint/bucket/key`; virtual-host style: `bucket.endpoint-host/key`. */
	function objectUrl(key: string): string {
		const path = key.split("/").map(encodeURIComponent).join("/");
		if (config.forcePathStyle) return `${endpoint}/${config.bucket}/${path}`;
		const url = new URL(endpoint);
		const base = url.pathname.replace(/\/+$/, "");
		return `${url.protocol}//${config.bucket}.${url.host}${base}/${path}`;
	}

	async function failure(operation: "put" | "get" | "delete", key: string, response: Response): Promise<never> {
		const detail = (await response.text()).slice(0, 200).trim();
		throw new ObjectStoreError(operation, key, response.status, detail || response.statusText || "request failed");
	}

	return {
		driver: "s3",
		label: `s3:${config.bucket}`,
		async put(key: string, body: Uint8Array, options: PutOptions): Promise<void> {
			const headers: Record<string, string> = {
				"content-type": options.contentType,
				"x-amz-content-sha256": await sha256Hex(body),
			};
			if (options.cacheControl) headers["cache-control"] = options.cacheControl;
			for (const [name, value] of Object.entries(options.metadata ?? {})) {
				headers[`x-amz-meta-${name.toLowerCase()}`] = asciiHeaderValue(value);
			}
			const response = await client.fetch(objectUrl(key), { method: "PUT", headers, body });
			if (!response.ok) await failure("put", key, response);
		},
		async get(key: string) {
			const response = await client.fetch(objectUrl(key), { method: "GET" });
			if (response.status === 404) return null;
			if (!response.ok) await failure("get", key, response);
			return {
				body: response.body as ReadableStream<Uint8Array>,
				contentType: response.headers.get("content-type") ?? undefined,
				cacheControl: response.headers.get("cache-control") ?? undefined,
				etag: response.headers.get("etag") ?? undefined,
				size: parseSize(response.headers.get("content-length")),
			};
		},
		async delete(key: string): Promise<void> {
			const response = await client.fetch(objectUrl(key), { method: "DELETE" });
			// A missing object is already in the state the caller wants.
			if (!response.ok && response.status !== 404) await failure("delete", key, response);
		},
	};
}

/**
 * Flattens a metadata value to printable ASCII.
 *
 * `aws4fetch` signs the JavaScript string, but workerd does not reject non-ASCII
 * header values: it silently re-encodes them as UTF-8 ("as a quirk to support
 * Unicode"). The bytes OCI receives then differ from the bytes that were
 * signed, and the PUT is refused with `403 SignatureDoesNotMatch`. Topics come
 * from the model and routinely contain em dashes, curly quotes, rupee signs or
 * non-Latin scripts, so metadata must be flattened here rather than trusted.
 */
export function asciiHeaderValue(value: string): string {
	return value
		.replace(/[^\x20-\x7E]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 512);
}

async function sha256Hex(body: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", body as unknown as ArrayBuffer);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseSize(contentLength: string | null): number | undefined {
	if (!contentLength) return undefined;
	const size = Number.parseInt(contentLength, 10);
	return Number.isFinite(size) && size >= 0 ? size : undefined;
}
