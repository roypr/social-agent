# Plan: pluggable object storage (R2 / AWS S3 / OCI)

Goal: media can be stored in Cloudflare R2 (today), AWS S3, or Oracle Cloud Object Storage
(S3 Compatibility API) without touching the agent, the prompt, the tools, the review step or the
email template.

Non-goals:

- No change to `src/agent.ts` behaviour, Pi harness, tools, scheduling, or email rendering.
- No change to object keys, so links already sitting in inboxes keep resolving.
- No dual-write / mirroring. The volume is a few images per run; copy once at cutover instead.

## 1. Why this is cheap

The R2 surface used by the app is two operations in five places:

| File | Coupling |
|---|---|
| `src/config.ts:13` | `MEDIA?: R2Bucket` |
| `src/pipeline.ts:52` | `bucket?: R2Bucket` in `PipelineDeps` |
| `src/pipeline.ts:311-320` | `put()` + `httpMetadata` / `customMetadata` |
| `src/index.ts:46-54` | `get()` + `writeHttpMetadata()` + `httpEtag` + `body` |
| `src/agent.ts:165` | passes `this.env.MEDIA` |

Downloads are already proxied through `GET /media/:key?exp=&sig=` with an HMAC signature
(`src/lib/signing.ts`), so the bucket never has to be public and no provider-specific presigned
URL ever reaches an inbox. That single decision is what makes the swap mechanical.

## 2. Target shape

```
src/lib/objects/
  types.ts       ObjectStore, StoredObject, PutOptions, ObjectStoreError
  r2.ts          r2Store(bucket)        — native binding, no network hop
  s3.ts          s3Store(config)        — S3-compatible: AWS, OCI, B2, MinIO, R2's S3 API
  factory.ts     createObjectStore(env) — resolves driver from env
  index.ts       re-exports
```

Request path stays: `pipeline -> ObjectStore.put`, `index.ts /media/:key -> ObjectStore.get`.
`aws4fetch` (~4 KB, `fetch` + WebCrypto, no Node built-ins) is the only new dependency. The AWS SDK
v3 also works under `nodejs_compat` but adds megabytes to the bundle for two calls.

One adapter covers AWS and OCI because OCI's S3 Compatibility API speaks SigV4 with the same
PUT/GET object operations (verified against Oracle's supported-operations list: `PutObject`,
`GetObject`, `HeadObject`, `DeleteObject`, `ListObjects`; no ACL APIs). Provider differences are
endpoint, region string and path-vs-virtual-host addressing — all config, not code.

## 3. Interface contract

```ts
// src/lib/objects/types.ts
export interface PutOptions {
	contentType: string;
	cacheControl?: string;
	metadata?: Record<string, string>;
}

export interface StoredObject {
	body: ReadableStream<Uint8Array>;
	contentType?: string;
	cacheControl?: string;
	etag?: string;
	size?: number;
}

export interface ObjectStore {
	readonly driver: "r2" | "s3";
	/** e.g. "s3:social-agent-media" — for run notes and logs, never includes secrets. */
	readonly label: string;
	put(key: string, body: Uint8Array, options: PutOptions): Promise<void>;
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
```

Deliberately absent: `writeHttpMetadata`, `customMetadata`, `httpEtag`, multipart, list, presign.
An interface shaped like R2's API would just move the coupling.

Header/metadata mapping the adapters must hide:

| Concern | R2 binding | S3 protocol |
|---|---|---|
| upload content type | `httpMetadata.contentType` | `Content-Type` |
| cache control | `httpMetadata.cacheControl` | `Cache-Control` |
| custom metadata | `customMetadata` | `x-amz-meta-*` |
| etag on read | `object.httpEtag` | `ETag` response header |
| missing object | `get()` returns `null` | `404` |

## 4. Adapters

### R2 (`src/lib/objects/r2.ts`)

```ts
export function r2Store(bucket: R2Bucket): ObjectStore {
	return {
		driver: "r2",
		label: "r2",
		async put(key, body, options) {
			const written = await bucket.put(key, body, {
				httpMetadata: { contentType: options.contentType, cacheControl: options.cacheControl },
				customMetadata: options.metadata,
			});
			if (!written) throw new ObjectStoreError("put", key, undefined, "bucket rejected the write");
		},
		async get(key) {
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
		async delete(key) {
			await bucket.delete(key);
		},
	};
}
```

### S3-compatible (`src/lib/objects/s3.ts`)

```ts
export interface S3StoreConfig {
	endpoint: string;        // https://s3.eu-central-1.amazonaws.com
	region: string;          // eu-central-1 | eu-frankfurt-1 (OCI)
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
	sessionToken?: string;
	forcePathStyle: boolean; // true for OCI / R2 / MinIO; false for AWS
}
```

- `new AwsClient({ accessKeyId, secretAccessKey, sessionToken, service: "s3", region })`
- URL: `endpoint/bucket/<encoded key>` (path-style) or `<bucket>.endpoint/<encoded key>`.
  Encode per path segment (`key.split("/").map(encodeURIComponent).join("/")`) so `generated/…` survives.
- `put`: `PUT` with body = the `Uint8Array` (aws4fetch signs the payload hash; do not stream).
- `get`: `GET`; `404 → null`; map `content-type`, `cache-control`, `etag`, `content-length`.
- `delete`: `DELETE`; `404` counts as success.
- Any other non-2xx → `ObjectStoreError` carrying status and the first ~200 chars of the XML body.
- No retries inside the adapter. `pipeline` already treats a failed image as a note, and the
  scheduler retries the run; a retry layer here would only add latency to a doomed call.

## 5. Configuration

New `Env` fields in `src/config.ts` (all optional, so tests and the demo deploy keep compiling):

```ts
MEDIA_DRIVER?: string;         // "r2" | "s3" | "none"
S3_ENDPOINT?: string;
S3_REGION?: string;
S3_BUCKET?: string;
S3_FORCE_PATH_STYLE?: string;  // default "true"
S3_ACCESS_KEY_ID?: string;     // secret
S3_SECRET_ACCESS_KEY?: string; // secret
S3_SESSION_TOKEN?: string;     // secret, AWS temporary credentials only
```

Resolution rules in `createObjectStore(env)`:

1. `MEDIA_DRIVER=none` → `undefined` → pipeline records "media storage is not configured".
2. `MEDIA_DRIVER=s3` → require endpoint, region, bucket, keys; **throw a named config error** if
   any is missing. Explicit-but-incomplete config is an operator error, and this repo already
   prefers loud failure over silent degradation (`loadSmtpConfig` does exactly this).
3. `MEDIA_DRIVER=r2` → require `env.MEDIA`; throw if the binding is absent.
4. Unset → auto: `env.MEDIA` present ? R2 : complete S3 config ? S3 : `undefined`.

Secrets go through `wrangler secret put`, never `vars`. `label` (bucket + driver, no credentials)
is the only thing exposed in notes/logs.

Provider recipes:

| | `S3_ENDPOINT` | `S3_REGION` | path style |
|---|---|---|---|
| AWS | `https://s3.<region>.amazonaws.com` | `eu-central-1` | `false` |
| OCI | `https://<namespace>.compat.objectstorage.<region>.oraclecloud.com` | `eu-frankfurt-1` | `true` |
| R2 (S3 API) | `https://<account-id>.r2.cloudflarestorage.com` | `auto` | `true` |
| MinIO/B2 | own endpoint | own region | `true` |

## 6. Steps

Each step is independently shippable and leaves the suite green.

### Step 0 — baseline (30 min)

- `npm test`, `npm run typecheck`; record the pass count.
- `git tag pre-storage-abstraction` so the refactor can be diffed in isolation.

### Step 1 — interface + R2 adapter + rewire (half day)

Files: add `src/lib/objects/{types,r2,index}.ts`; edit `src/pipeline.ts`, `src/index.ts`,
`src/agent.ts`, `test/integration/pipeline.test.ts`, `test/integration/worker.test.ts`.

- `PipelineDeps.bucket?: R2Bucket` → `store?: ObjectStore`.
- `pipeline.ts:311`: note becomes driver-agnostic: `"Media storage is not configured; images were skipped."`
- `pipeline.ts:317-320`: `store.put(key, bytes, { contentType, cacheControl, metadata })`.
- `agent.ts:165`: `store: createObjectStore(this.env)`.
- `index.ts:46-54`: resolve the store, `const object = await store.get(key)`, then set
  `content-type` (fallback `application/octet-stream`), `etag` if present, `cache-control`.
  The HMAC check stays first and unchanged.
- Tests: replace `bucket: env.MEDIA` with `store: r2Store(env.MEDIA!)` (6 call sites); keep one
  direct `env.MEDIA.get()` assertion in the pipeline test so the test still proves bytes landed in
  the real binding, and add one assertion through `store.get()` to prove the adapter's content-type.

Gate: full suite green, typecheck clean, and `git diff` for step 1 contains no logic change beyond
delegation. This is the commit to review for "behaviour-neutral".

### Step 2 — S3 adapter (half day)

Files: add `src/lib/objects/s3.ts`, `test/unit/objects-s3.test.ts`.

Unit tests stub `globalThis.fetch` and assert:

- path-style URL and per-segment encoding;
- virtual-host URL when `forcePathStyle: false`;
- `authorization` header carries the credential scope `/<region>/s3/aws4_request`;
- `x-amz-meta-*` and `content-type` headers on PUT;
- `404 → null`, `500 → ObjectStoreError` with status;
- `delete` swallows 404.

Gate: `npm run test:unit` green; no network access in unit tests.

### Step 3 — factory + config + deployment variants (half day)

Files: `src/lib/objects/factory.ts`, `src/config.ts`, new `wrangler.s3.jsonc`,
`.dev.vars.example`, `wrangler.demo.jsonc` (add `MEDIA_DRIVER: "none"` for clarity).

- `wrangler.s3.jsonc` = copy of `wrangler.jsonc` **without** the `r2_buckets` block, with
  `MEDIA_DRIVER: "s3"` and `S3_*` vars.
- `wrangler.demo.jsonc` stays the "no storage at all" variant.
- Add `test/unit/objects-factory.test.ts`: each resolution rule, including the two throw cases.
- `npm run cf-typegen` — the generated `worker-configuration.d.ts` will change; commit or ignore
  per existing convention, but be aware the generated global `Env` is separate from the
  hand-written one in `src/config.ts`.

Gate: `npx wrangler deploy --dry-run -c wrangler.s3.jsonc` and `-c wrangler.jsonc` both succeed.

### Step 4 — live verification (1 h, after IAM setup)

Add `test/e2e/storage.test.ts`, gated like the existing e2e files (`RUN_E2E=1`): put a small
object via `createObjectStore(env)`, read it back, assert content type, delete it. Run with the
real provider:

```bash
RUN_E2E=1 npm run test:e2e -- -t storage
```

Then a real run (`POST /run`) and click a media link from the email.

### Step 5 — cutover (1 h)

1. Copy existing objects, keys unchanged: `rclone sync r2:social-agent-media oci:social-agent-media`
   (rclone OCI config: provider `Other`, endpoint = compat endpoint, region, path style on).
   Verify object count matches the `media` table.
2. Set the three secrets, flip `MEDIA_DRIVER=s3`, deploy the S3 variant.
3. Soak for a week with the R2 binding still configured — rollback is flipping the var back.
4. Afterwards, delete the R2 bucket and drop the binding.

## 7. Risks

| Risk | Mitigation |
|---|---|
| Content-type lost on read → browser downloads the image | Adapter round-trip test asserting `image/png` survives (steps 1 and 4) |
| Existing email links break | Keys are unchanged and generated in `pipeline.ts:315`; migration preserves keys |
| ETag format differs (quoted, multipart suffix) | Pass through verbatim; drop the header rather than synthesise one |
| OCI auth confusion (API signing key vs Customer Secret Key) | Documented in the setup guide; adapter only ever sees an access key + secret |
| Region mismatch → signature errors | `S3_REGION` is part of the credential scope; e2e test surfaces it immediately |
| Wrong addressing style → `NoSuchBucket` | `S3_FORCE_PATH_STYLE` per provider table; OCI path-style |
| Extra egress cost vs R2's free egress | Called out in the plan: this is a portability move, not a cost optimisation |
| `aws4fetch` adds a dependency | ~4 KB, no Node built-ins; the alternative is ~120 lines of hand-rolled SigV4 |

## 8. Definition of done

- [x] `npm test` and `npm run typecheck` green.
- [x] Default deploy (`wrangler.jsonc`, R2) behaves byte-identically: same keys, same links, same notes.
- [x] `wrangler deploy --dry-run -c wrangler.s3.jsonc` succeeds.
- [x] e2e round-trip (`test/e2e/storage.test.ts`) passes against the configured provider — verified
      live against R2; run it with `WRANGLER_CONFIG=wrangler.s3.jsonc` for OCI/AWS (needs credentials).
- [x] A scheduled run stores images in OCI and `/media/:key` serves them. *(Verified 2026-12-11:
      `wrangler.s3.jsonc` deployed against OCI `ap-mumbai-1`; signed `/media/:key` served an object
      from the OCI bucket with the stored content type.)*
- [x] `README.md` (architecture diagram, route table, storage section), `PLAN.md`, `TASKS.md`,
      `.dev.vars.example` and this doc updated.

## 9. Implementation status (v0.3.0)

Steps 1–3 shipped as described above; deltas:

- `aws4fetch` 1.0.20 (not v2): `retries: 0` is passed explicitly because the client retries 5xx/429
  by default; the plan forbids a retry layer inside the adapter.
- The S3 adapter always sends the real payload hash as `x-amz-content-sha256` (fully signed) instead
  of aws4fetch's `UNSIGNED-PAYLOAD` default — works on AWS, OCI, R2 and MinIO.
- `s3ConfigFrom` is exported from `factory.ts` so the path-style default and session-token trimming
  are unit-testable without stubbing `fetch`.
- The `/media` route keeps its own `cache-control: private, max-age=3600` policy (as before) rather
  than forwarding the stored cache control, so R2 responses stay byte-identical.
- Unknown `MEDIA_DRIVER` values throw (loud failure), which the plan did not specify explicitly.
