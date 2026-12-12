# Scheduled AI social media content agent

A persistent AI agent on Cloudflare Workers that researches current industry news twice a day,
writes platform-specific social posts, generates images and emails the finished package for
manual review. It never publishes to social media.

Built against [PLAN.md](./PLAN.md); the task breakdown with status is in [TASKS.md](./TASKS.md).

- **Live deployment:** <https://social-agent.siphon-social-agent.workers.dev>
- **Runs:** 09:00 and 17:00 IST (`30 3 * * *` and `30 11 * * *` UTC cron)
- **Runtime:** Workers + Durable Object (`SocialAgent`, SQLite storage), Agents SDK `Lifecycle`,
  `PiHarness` + Pi Durable (agent loop: tools, retries, crash recovery), `Scheduler` (cron)
- **Models:** OpenRouter through Pi AI (`z-ai/glm-5.3-flash` for text and review; images via
  `meta/muse-image` with `recraft/recraft-v4.1-flash` and `black-forest-labs/flux-3-image-klein` as
  fallbacks)
- **Media:** OCI Object Storage through its S3 Compatibility API (`wrangler.s3.jsonc`,
  `MEDIA_DRIVER=s3`), bucket `social-agent-media` in `ap-mumbai-1`
- **Delivery:** SMTP over Cloudflare TCP sockets (`worker-mailer`), STARTTLS on 587

## How a run works

```
Scheduler (09:00 / 17:00 IST)
  └─ runScheduled("morning" | "evening")
       ├─ claim slot                    runs.slot_key is UNIQUE: a slot executes once
       ├─ pipeline: brand + recent topics from SQLite
       ├─ Pi agent (fresh session per run, max 12 tool rounds)
       │    get_brand_instructions → search_trends → fetch_source →
       │    submit_content_package (schema validated, sources allow-listed)
       ├─ repetition guard against the last 14 days
       ├─ quality review (cheap model call; drops unsupported/duplicate items)
       ├─ image generation → object storage (R2 or S3-compatible) → HMAC-signed download links
       ├─ HTML + text email through SMTP
       └─ history, media metadata, run stats and structured logs
```

Any failure after the content is written keeps the completed work: a failed email fails the run
(and is retried by the scheduler), a failed image becomes a reviewer note.

## Repository layout

| Path | Purpose |
|---|---|
| `src/agent.ts` | Durable Object: Lifecycle, Pi harness, Scheduler, run execution, RPC surface |
| `src/index.ts` | Worker entry: `/health`, `/status`, `/run`, `/brand`, `/media/:key` |
| `src/pipeline.ts` | Deterministic delivery: repeat guard, review, images, object storage, email, history |
| `src/tools/*` | Tool implementations and their Pi registrations |
| `src/lib/*` | RSS/Atom parser, HTML extraction, HTTP retries, SMTP, signing, models, transcript accounting |
| `src/lib/objects/*` | `ObjectStore` contract with R2 and S3-compatible adapters, resolved by `createObjectStore` |
| `src/content.ts` | Zod contract for a content package + repetition detection |
| `src/storage.ts` | SQLite repository (brand, runs, content, media, logs) |
| `brand.md` | Brand profile (bundled as a text module and seeded into SQLite) |
| `test/unit` | Pure logic: parsing, filtering, validation, templating, signing, SMTP retries, object-store drivers |
| `test/integration` | Real Durable Object SQLite, R2 (Miniflare), tools, pipeline, HTTP routes |
| `test/e2e` | Live OpenRouter, SMTP, RSS and a complete agent run (`RUN_E2E=1`) |

## Setup

```sh
npm install
cp .dev.vars.example .dev.vars      # then fill in the secrets
```

`.dev.vars` needs:

| Name | Notes |
|---|---|
| `OPENROUTER_API_KEY` | Text and image generation |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD` | Submission server; 587 + STARTTLS expected |
| `SMTP_FROM`, `SMTP_TO` | `SMTP_TO` accepts a comma-separated list |
| `DOWNLOAD_SIGNING_SECRET` | 16+ random characters; signs the expiring media links |
| `ADMIN_TOKEN` | 16+ random characters; bearer token for `/run`, `/brand` and `/status` |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Only with `MEDIA_DRIVER=s3` (the S3 variant); never in `vars` |
| `S3_SESSION_TOKEN` | Only for AWS temporary credentials |

`wrangler.jsonc` sets the rest as `vars` (models, turn budget, feeds, base URL). Model ids are
configuration, not code.

### Deploy

Production is the **S3 variant** (`wrangler.s3.jsonc`) against OCI Object Storage:

```sh
npx wrangler secret put OPENROUTER_API_KEY -c wrangler.s3.jsonc   # repeat for each secret above
npx wrangler secret put S3_ACCESS_KEY_ID -c wrangler.s3.jsonc
npx wrangler secret put S3_SECRET_ACCESS_KEY -c wrangler.s3.jsonc
npx wrangler deploy -c wrangler.s3.jsonc
```

`wrangler.jsonc` is the R2 variant (`npx wrangler deploy`), and `wrangler.demo.jsonc` the same worker
**without media storage at all** (`MEDIA_DRIVER=none`, images are skipped and reported in the email,
`/media` returns 503) — for accounts where R2 has not been enabled:
`npx wrangler deploy -c wrangler.demo.jsonc`. All three deploy the same worker name, so they replace
each other; the Durable Object keeps its SQLite history across the switch.

Until `ADMIN_TOKEN` is set in production, `/run`, `/brand` and `/status` answer 500: the
auth gate fails closed instead of staying open.

After the first deploy set `PUBLIC_BASE_URL` in the config to the worker URL so media links in the
email are absolute, and deploy again.

## Media storage

Generated images go to a private bucket; downloads are proxied through the signed
`GET /media/:key?exp=&sig=` route, so the bucket never has to be public and no provider-specific
presigned URL ever reaches an inbox. Which provider backs the route is resolved by
`createObjectStore` (`src/lib/objects/factory.ts`):

| `MEDIA_DRIVER` | Effect |
|---|---|
| `r2` | The native R2 binding (`MEDIA`); cheapest, no network hop, no credentials |
| `s3` | Any S3-compatible endpoint; requires `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` + key secrets |
| `none` | No storage: images are skipped and reported in the email, `/media` answers 503 |
| unset | Auto: R2 binding if present, else a complete S3 configuration, else none |

An incomplete `MEDIA_DRIVER=s3` configuration fails loudly (the missing variable names appear in the
run log) instead of silently dropping images.

Provider recipes:

| Provider | `S3_ENDPOINT` | `S3_REGION` | `S3_FORCE_PATH_STYLE` |
|---|---|---|---|
| AWS S3 | `https://s3.<region>.amazonaws.com` | e.g. `eu-central-1` | `false` |
| OCI Object Storage | `https://<namespace>.compat.objectstorage.<region>.oraclecloud.com` | e.g. `eu-frankfurt-1` | `true` |
| R2 (S3 API) | `https://<account-id>.r2.cloudflarestorage.com` | `auto` | `true` |
| MinIO / Backblaze B2 | own endpoint | own region | `true` |

Object keys (`generated/<runId>/…`) are identical across drivers, so switching providers is a copy
(`rclone sync r2:social-agent-media oci:social-agent-media`) — links already sitting in inboxes keep
resolving. Secrets go through `wrangler secret put`, never `vars`; the bucket name plus driver is the
only thing that appears in notes and logs.

Deploying the S3 variant (`wrangler.s3.jsonc` already carries the production OCI endpoint, region and
bucket; only the credentials are secrets):

```sh
npx wrangler secret put S3_ACCESS_KEY_ID -c wrangler.s3.jsonc
npx wrangler secret put S3_SECRET_ACCESS_KEY -c wrangler.s3.jsonc
npx wrangler deploy -c wrangler.s3.jsonc
```

Verify live with `RUN_E2E=1 WRANGLER_CONFIG=wrangler.s3.jsonc npm run test:e2e -- storage`.

### Local development

```sh
npm run dev
# ADMIN_TOKEN lives in .dev.vars; send it as a bearer token:
curl -X POST localhost:8787/run \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $ADMIN_TOKEN" \
  -d '{"slot":"morning"}'
```

The Durable Object starts on first request and registers both schedules.

## HTTP surface

| Route | Purpose | Auth |
|---|---|---|
| `GET /health` | Liveness, registered schedules (cron + next run), last run | None |
| `GET /status` | Last 10 runs with stats and the 20 most recent log entries | Admin token |
| `POST /run` | Manual execution, body `{"slot":"morning"\|"evening"}`; returns the outcome (409 when the run failed) | Admin token |
| `PUT /brand` | Replace the brand profile with the Markdown body | Admin token |
| `GET /media/:key?exp=&sig=` | Signed, expiring download from the private media bucket | Signed link |

Protected routes expect `Authorization: Bearer <ADMIN_TOKEN>` and answer 401 without it.
The gate fails closed: an unset or too-short `ADMIN_TOKEN` disables them (500) instead of leaving
them open. `/` and `/health` stay public, and `/media` keeps its own expiring signatures so email
recipients never need the token.

## Testing

```sh
npm test              # 147 unit + integration tests, offline and deterministic
npm run test:unit
npm run test:integration
npm run test:all       # also runs the live suite (spends a few cents and sends a real email)
npm run test:e2e       # live only: OpenRouter text/image, SMTP, RSS, full agent run
npm run typecheck
```

Unit and integration tests run inside the Workers runtime (`@cloudflare/vitest-plugin`) so they
exercise the real Durable Object SQLite, R2 and worker routing. The offline suite replaces the
secrets with values that fail fast (`OFFLINE_BINDINGS` in `vitest.config.ts`), so a test can never
reach a paid API or a mailbox. The e2e suite uses the real secrets from `.dev.vars`.

The e2e suite does send a real email (to `SMTP_TO`) from the full-agent test, but its media links are
signed with the local `DOWNLOAD_SIGNING_SECRET` for a throwaway worker instance. `vitest.e2e.config.ts`
therefore pins `PUBLIC_BASE_URL` to `http://127.0.0.1:8787`, so a test email never contains a
production-looking `/media` link that the deployed worker would reject with "Link expired or invalid".
Only links from a real run (scheduled, or `POST /run` against the deployment) are signed with the
deployed secret and resolve against the live worker.

What the suites cover, mapped to the plan's testing guide:

| Plan test | Where |
|---|---|
| RSS parser, trend filtering, source fetcher | `test/unit/rss.test.ts`, `trends.test.ts`, `source.test.ts` |
| Brand loader, history lookup | `test/unit/brand.test.ts`, `test/integration/storage.test.ts`, `tools.test.ts` |
| Content validator (malformed output) | `test/unit/content.test.ts`, `test/integration/tools.test.ts` |
| Image storage (upload + retrieve) | `test/integration/pipeline.test.ts`, `worker.test.ts` (signed download) |
| SMTP sender | `test/unit/smtp.test.ts` (retries, TLS modes), `test/e2e/smtp.test.ts` (live) |
| Agent behaviour (irrelevant trends, repetition, budgets) | `tools.test.ts`, `pipeline.test.ts`, `test/e2e/agent.test.ts` |
| Scheduling, dedupe, recovery | `test/integration/agent.test.ts` (idempotent schedules across eviction, slot claims, stale takeover) |
| Cost and resource logging | `stats` assertions in `pipeline.test.ts` and `/status` output |

## Design decisions

- **Agentic where it helps, deterministic where it must be reliable.** The agent decides what to
  publish (research, angle, copy) through tools and a schema-validated `submit_content_package`.
  Images, storage, signing, email and history are a pipeline, so delivery cannot be skipped by a
  model that forgets a step, and every step is testable without a model.
- **Tool subset sent to the model.** `get_brand_instructions`, `get_recent_content`,
  `search_trends`, `fetch_source` and `submit_content_package` are registered on the harness.
  `generate_image`, `save_media` and `send_email` are the same pipeline functions, invoked after the
  package is accepted, which bounds cost and keeps delivery idempotent.
- **Fresh session per run.** Each run creates a Pi session with run-specific instructions (brand,
  recent topics, budget); history comes from SQLite, not from an unbounded transcript.
- **One execution per slot.** `runs.slot_key` is unique in IST (`2026-12-08-morning`). A completed
  slot is refused, a live one is refused, a failed or stale (>20 min) one is retried.
- **Source allow-listing.** The model may only cite URLs that `search_trends` returned, so a
  hallucinated link is rejected at submission time. `fetch_source` refuses private addresses.
- **Cost controls.** Completion budgets are clamped (`MAX_OUTPUT_TOKENS`), turn count is capped,
  each image gets a wall-clock budget (`IMAGE_TIMEOUT_MS`, 45 s by default) so a slow render cannot
  swallow the run, image models fall back on region/availability errors, uploads retry transient
  5xx/429 responses, and every run records tokens, cost, tool calls and duration.
- **Bearer-token gate on the operational routes.** One shared secret (`ADMIN_TOKEN`) instead of
  accounts or sessions: `/run`, `/brand` and `/status` require `Authorization: Bearer <token>`,
  compared in constant time over SHA-256 digests. An unset or too-short token fails closed (500),
  `/health` and `/` stay public for uptime checks, and `/media` keeps its expiring signatures.

## Known limitations

- **R2 is not enabled on the deployment account**, so production runs the S3 variant against OCI
  Object Storage (`wrangler.s3.jsonc`). `wrangler.jsonc` (R2) and `wrangler.demo.jsonc` (no media at
  all) remain available; switching is a `wrangler deploy -c <config>` away.
- **OCI Object Storage has no free egress and no lifecycle rule yet.** Generated media accumulates in
  `social-agent-media`; add an expiry rule on `generated/` if the bucket should stay small. Download
  links expire after 7 days (`DOWNLOAD_SIGNING_SECRET`), but the objects themselves keep living.
- **Image spend is not in `costUsd`.** `/status` and the run log sum text tokens only; image
  generations are billed separately by OpenRouter (a live e2e run with one `meta/muse-image` image
  came to ≈$0.04 in total). With `MAX_PACKAGE_ITEMS=3` and two runs a day, check the OpenRouter
  balance occasionally rather than relying on the per-run figure.
- The image models are tried in order (`meta/muse-image`, then `recraft/recraft-v4.1-flash`, then
  `black-forest-labs/flux-3-image-klein`), so a regional block or 402 on one model only costs a note
  in the run log.
- Cron in the Scheduler is UTC; IST times are converted in `src/schedule.ts` and covered by tests.
