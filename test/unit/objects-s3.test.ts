import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectStoreError } from "../../src/lib/objects/types";
import { type S3StoreConfig, s3Store } from "../../src/lib/objects/s3";

const config: S3StoreConfig = {
	endpoint: "https://objects.example.com",
	region: "eu-central-1",
	bucket: "media-bucket",
	accessKeyId: "AKIAEXAMPLE",
	secretAccessKey: "secret",
	forcePathStyle: true,
};

interface LoggedRequest {
	method: string;
	url: string;
	headers: Headers;
	body: Uint8Array | null;
}

type Responder = (request: LoggedRequest) => Response | Promise<Response>;

/** Replaces globalThis.fetch with a recorder so the signed request can be asserted. */
function stubFetch(responder: Responder): LoggedRequest[] {
	const requests: LoggedRequest[] = [];
	vi.stubGlobal("fetch", async (input: Request | URL | string) => {
		const request = input instanceof Request ? input : new Request(input.toString());
		const body = request.method === "PUT" ? new Uint8Array(await request.arrayBuffer()) : null;
		const logged: LoggedRequest = { method: request.method, url: request.url, headers: request.headers, body };
		requests.push(logged);
		return responder(logged);
	});
	return requests;
}

afterEach(() => vi.unstubAllGlobals());

describe("s3Store", () => {
	it("puts to the path-style URL with per-segment encoding and signed payload", async () => {
		const requests = stubFetch(() => new Response(null, { status: 200, headers: { etag: '"abc123"' } }));
		const store = s3Store(config);
		const bytes = new TextEncoder().encode("image-bytes");

		await store.put("generated/run_1/my topic.png", bytes, {
			contentType: "image/png",
			cacheControl: "private, max-age=3600",
			metadata: { runId: "run_1", model: "some-model" },
		});

		const [put] = requests;
		expect(put.method).toBe("PUT");
		expect(put.url).toBe("https://objects.example.com/media-bucket/generated/run_1/my%20topic.png");
		expect(put.headers.get("content-type")).toBe("image/png");
		expect(put.headers.get("cache-control")).toBe("private, max-age=3600");
		expect(put.headers.get("x-amz-meta-runid")).toBe("run_1");
		expect(put.headers.get("x-amz-meta-model")).toBe("some-model");
		expect(put.headers.get("x-amz-content-sha256")).toBe(await sha256Hex(bytes));
		expect(new TextDecoder().decode(put.body!)).toBe("image-bytes");

		// The credential scope names region, service and the terminal signature version.
		const authorization = put.headers.get("authorization") ?? "";
		expect(authorization).toContain("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/");
		expect(authorization).toContain("/eu-central-1/s3/aws4_request");
	});

	it("uses virtual-host addressing when forcePathStyle is false", async () => {
		const requests = stubFetch(() => new Response(null, { status: 200 }));
		const store = s3Store({ ...config, forcePathStyle: false });

		await store.put("generated/a.png", new Uint8Array([1]), { contentType: "image/png" });

		expect(requests[0].url).toBe("https://media-bucket.objects.example.com/generated/a.png");
	});

	it("get maps response headers and resolves null on 404", async () => {
		stubFetch(() =>
			new Response("data", {
				status: 200,
				headers: {
					"content-type": "image/png",
					"cache-control": "private, max-age=3600",
					etag: '"abc123"',
					"content-length": "4",
				},
			}),
		);
		const store = s3Store(config);

		const object = await store.get("generated/a.png");
		expect(object).toMatchObject({
			contentType: "image/png",
			cacheControl: "private, max-age=3600",
			etag: '"abc123"',
			size: 4,
		});
		expect(await new Response(object!.body).text()).toBe("data");

		stubFetch(() => new Response(null, { status: 404 }));
		await expect(store.get("generated/missing.png")).resolves.toBeNull();
	});

	it("throws ObjectStoreError with the status and XML detail on a failed get", async () => {
		stubFetch(() => new Response('<Error><Code>InternalError</Code></Error>', { status: 500 }));
		const store = s3Store(config);

		const error = await store.get("generated/a.png").catch((caught) => caught);
		expect(error).toBeInstanceOf(ObjectStoreError);
		const storageError = error as ObjectStoreError;
		expect(storageError.operation).toBe("get");
		expect(storageError.status).toBe(500);
		expect(storageError.message).toContain("HTTP 500");
		expect(storageError.message).toContain("<Code>InternalError</Code>");
	});

	it("treats 404 as success on delete but surfaces other failures", async () => {
		let status = 404;
		stubFetch(() => new Response(null, { status }));
		const store = s3Store(config);

		await expect(store.delete("generated/gone.png")).resolves.toBeUndefined();

		status = 403;
		await expect(store.delete("generated/gone.png")).rejects.toThrow(/HTTP 403/);
	});

	it("flattens non-ASCII metadata to ASCII so the SigV4 signature survives", async () => {
		// workerd sends non-ASCII header values as UTF-8 even though aws4fetch signed
		// the JS string, so OCI answers 403 SignatureDoesNotMatch. A model-written
		// topic with typographic punctuation must not reach the wire verbatim.
		const requests = stubFetch(() => new Response(null, { status: 200 }));
		const store = s3Store(config);

		await store.put("generated/run_1/a.webp", new Uint8Array([1]), {
			contentType: "image/webp",
			metadata: {
				topic: "Retail automation \u2014 \u201cAI\u201d at \u20b999 \u0930\u0947\u091f\u0932",
				model: "recraft/recraft-v4.1-flash",
			},
		});

		const [put] = requests;
		for (const [name, value] of put.headers) {
			expect(name, `${name}: ${value}`).toMatch(/^[\x20-\x7E]*$/);
		}
		expect(put.headers.get("x-amz-meta-topic")).toBe("Retail automation AI at 99");
		expect(put.headers.get("x-amz-meta-model")).toBe("recraft/recraft-v4.1-flash");
	});

	it("retries a transient upload failure but never a signature rejection", async () => {
		let attempt = 0;
		const retried = stubFetch(() => (++attempt === 1 ? new Response("", { status: 500 }) : new Response(null, { status: 200 })));
		await expect(s3Store(config).put("generated/a.png", new Uint8Array([1]), { contentType: "image/png" })).resolves.toBeUndefined();
		expect(retried).toHaveLength(2);

		// A 403 is deterministic: retrying cannot fix a signature or a policy, so it
		// must surface on the first attempt rather than delay the run.
		const rejected = stubFetch(() => new Response("<Error><Code>SignatureDoesNotMatch</Code></Error>", { status: 403 }));
		await expect(s3Store(config).put("generated/b.png", new Uint8Array([1]), { contentType: "image/png" })).rejects.toThrow(
			/HTTP 403/,
		);
		expect(rejected).toHaveLength(1);
	});

	it("keeps the bucket name out of the label", () => {
		expect(s3Store(config).label).toBe("s3:media-bucket");
	});
});

async function sha256Hex(data: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", data as unknown as ArrayBuffer);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
