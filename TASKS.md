# Task list — Scheduled AI Social Media Content Agent

Derived from [PLAN.md](./PLAN.md). Each task names its concrete deliverable.

## Phase 0 — Project foundation
- [x] T01 Scaffold Workers project (`package.json`, `wrangler.jsonc`, `tsconfig.json`, `.gitignore`, `.dev.vars`).
- [x] T02 Confirm Cloudflare credentials/account and R2 bucket provisioning; pin dependency versions.
      R2 is not enabled on the provided account (API returns 10042), so `wrangler.demo.jsonc` deploys the
      agent without media storage; `wrangler.jsonc` is the R2-enabled configuration.
- [x] T03 `src/config.ts` — typed environment access, model identifiers, execution budgets.

## Phase 1 — Persistent agent
- [x] T04 `src/agent.ts` — Durable Object with `Lifecycle` + `PiHarness` on SQLite storage.
- [x] T05 `src/index.ts` — Worker entry, agent routing, `/health`, manual invoke endpoint.
- [x] T06 Agent state/history persistence verified across repeated invocations.

## Phase 2 — Scheduling
- [x] T07 Register 09:00 + 17:00 IST schedules (UTC cron) idempotently in `onStart()`.
- [x] T08 Occurrence keys + `runs` table so a slot never executes twice.
- [x] T09 Manual trigger route for development (`POST /agent/run`), execution timing recorded.

## Phase 3 — Brand config and memory
- [x] T10 `brand.md` template + `get_brand_instructions` tool (SQLite-backed, editable at runtime).
- [x] T11 `get_recent_content` tool + topic history written after every successful run.

## Phase 4 — Trend research
- [x] T12 Dependency-free RSS/Atom parser (`src/lib/rss.ts`).
- [x] T13 `search_trends` tool — built-in Google News feed for AI coverage + configurable industry feeds.
- [x] T14 `fetch_source` tool — fetch, extract title/text, keep URL + publication date.

## Phase 5 — Content generation
- [x] T15 OpenRouter text client (fetch, timeouts, retries) + Pi AI provider wiring.
- [x] T16 Content schema (`zod`) + validator used by the terminal `submit_content_package` tool.
- [x] T17 Final quality-review pass over the generated package.

## Phase 6 — Images and R2
- [x] T18 `generate_image` via OpenRouter image models (`meta/muse-image`).
- [x] T19 `save_media` to private R2 bucket + metadata row.
- [x] T20 `GET /media/:key` download endpoint with HMAC-signed expiring links.

## Phase 7 — Email
- [x] T21 `send_email` via Workers-compatible SMTP (`worker-mailer`), retry transient failures.
- [x] T22 HTML + text email template with captions, hashtags, sources, image previews and download links.

## Phase 8 — Integration and reliability
- [x] T23 Pipeline orchestration: research → content → images → email → history/logs, partial-failure safe.
- [x] T24 Structured logging + `runs` record (tokens, cost, tool calls, duration, errors).
- [x] T25 Execution budgets (max turns, timeout, retry caps).

## Phase 9 — Tests
- [x] T26 Unit tests: RSS parser, trend filtering, HTML extraction, brand loader, history, validator, email template, signed media URLs, SMTP config.
- [x] T27 Integration tests (workerd + Miniflare R2/SQLite): tools, pipeline with stubbed model, scheduler registration, slot dedupe.
- [x] T28 End-to-end tests against live services (OpenRouter text + image, SMTP delivery, R2 round-trip), gated by `RUN_E2E=1`.
- [x] T29 `npm run typecheck` clean; full suite green.

## Phase 10 — Delivery
- [x] T30 README with setup, secrets, deploy and operations instructions.
- [x] T31 Deploy to Cloudflare (Worker + DO), verify scheduled registration and a live run.
      Deployed at https://social-agent.siphon-social-agent.workers.dev (S3 variant, see T36).

## Phase 11 — Pluggable object storage (R2 / AWS S3 / OCI)
Derived from [docs/object-storage-plan.md](./docs/object-storage-plan.md).
- [x] T32 `src/lib/objects/{types,r2,index}.ts` — `ObjectStore` contract, R2 adapter, re-exports.
      `PipelineDeps.bucket` replaced by `store`; `/media/:key` reads through the store.
- [x] T33 `src/lib/objects/s3.ts` — S3-compatible adapter (AWS, OCI compat API, B2, MinIO) via
      `aws4fetch`, with unit tests asserting addressing, signing, metadata and error mapping.
- [x] T34 `src/lib/objects/factory.ts` + `Env` additions — driver resolution (`MEDIA_DRIVER`:
      `r2` | `s3` | `none`, auto-detect otherwise) with loud failure on incomplete config;
      `wrangler.s3.jsonc` deployment variant; `wrangler.demo.jsonc` sets `MEDIA_DRIVER=none`.
- [x] T35 `test/e2e/storage.test.ts` — live put/get/delete round-trip gated by `RUN_E2E=1`
      (`WRANGLER_CONFIG=wrangler.s3.jsonc` selects the S3 variant).

## Phase 12 — Production cutover to OCI Object Storage
- [x] T36 Configure `wrangler.s3.jsonc` for OCI (`ap-mumbai-1`, bucket `social-agent-media`,
  path-style) and deploy it over the demo deployment; the DO kept its SQLite history and schedules.
- [x] T37 Preferred models wired as configuration: `z-ai/glm-5.3-flash` for text and review,
  `meta/muse-image` for images with recraft and flux fallbacks.
- [x] T38 Verified live: `RUN_E2E=1 WRANGLER_CONFIG=wrangler.s3.jsonc npm run test:e2e` green
  (agent run, image, SMTP, RSS, OCI round-trip) and a signed `/media/:key` link served an OCI object
  from production with the right content type.
- [x] T39 `ADMIN_TOKEN` gate live on `/run`, `/brand`, `/status` (401 without a token; `/` and
  `/health` public).
