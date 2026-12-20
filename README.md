# Scheduled AI social media content agent

A persistent AI agent on [Cloudflare Workers](https://workers.cloudflare.com/) that researches current
industry news twice a day, writes platform-specific social posts, generates a matching illustration and
emails the finished package for manual review. It never publishes to social media.

You give it a brand profile in Markdown and a list of news feeds; it returns drafts you can edit and
post yourself. Every factual claim in a package has to be traceable to a fetched source, and repeated
angles are filtered out against the last two weeks of history.

- **Two runs a day:** 09:00 and 17:00 IST (`30 3 * * *` and `30 11 * * *` UTC cron)
- **Runtime:** Workers + Durable Object (`SocialAgent`, SQLite storage), Agents SDK `Lifecycle`,
  `PiHarness` + Pi Durable (agent loop: tools, retries, crash recovery), `Scheduler` (cron)
- **Models:** OpenRouter through Pi AI (text plus a cheap review pass; images from a primary model with
  two fallbacks)
- **Media:** private R2 bucket or any S3-compatible bucket, served through signed expiring links
- **Delivery:** SMTP over Cloudflare TCP sockets (`worker-mailer`), STARTTLS on 587

The wider design is written up in [PLAN.md](./PLAN.md); extra notes live in [`docs/`](./docs).

## What it does

- **Researches** a built-in Google News feed for AI coverage plus the configured RSS/Atom feeds,
  filtered by freshness, brand relevance and the brand's avoided subjects.
- **Writes** 2–3 ideas per run, each with one angle and separate copy for every platform the `PLATFORMS`
  var enables (LinkedIn, Facebook, Reddit), instead of one post trimmed three ways.
- **Reviews** its own package with a cheap model call that drops unsupported or repetitive items.
- **Illustrates** the strongest item with an image model; the image is stored privately and linked
  from the email behind an HMAC signature that expires.
- **Delivers** an HTML and plain-text email with the posts, sources and images for manual review.
- **Remembers** what it published (SQLite in the Durable Object) and refuses to repeat an angle inside
  `HISTORY_DAYS`.
- **Runs once per slot.** `runs.slot_key` is unique, so a duplicated cron event or a retried run can
  never produce the same package twice.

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

Any failure after the content is written keeps the completed work: a failed email fails the run (and is
retried by the scheduler), a failed image becomes a reviewer note.

## Configure your brand

`brand.md` is the only place the agent learns who it writes for. It ships as an empty template: a fixed
set of nine `##` headings, each with an HTML comment describing exactly what to write there.

To make it yours:

1. Fill in all nine sections. Delete each comment as you go — comments are stripped before the profile
   reaches the model, but an empty section still means the agent knows nothing about that part.
2. Keep the heading names and order. The parser matches on the heading text, so a renamed heading is
   silently ignored.
3. Write list sections (`Topics we cover`, `Topics to avoid`) as bullet lists, one entry per line;
   every other section is read as prose. `Platform guidance` is split by its `###` subheadings.

| Section | What belongs there |
|---|---|
| Brand description | What the organisation does, who it serves, what makes it different. The first sentence introduces the brand to the model. |
| Target audience | The people posts are written for: role, company size, industry, technical level, what worries them. |
| Overall tone | How the brand sounds, plus the words and moves to avoid. |
| Topics we cover | Bullets. What to look for in the news. These lines also become the keyword list used to score trend relevance. |
| Topics to avoid | Bullets. Subjects that must never appear; matched as phrases against headlines. |
| Content preferences | How many ideas per package, angles to rotate, opening lines, image style, what must stay out of the post body — rules that apply to every platform. |
| Platform guidance | One `### LinkedIn` / `### Facebook` / `### Reddit` subsection per platform with its length, structure and hashtag rules. An unsupported heading is rejected. |
| Language | Language, spelling variant, currency and units. |
| Additional instructions | Sourcing rules, compliance constraints, anything that does not fit above. |

The per-platform subsections are stored separately from the shared profile, and a run only sends the
guidance for the platforms in `PLATFORMS` (`## Platform guidance` appears in the model's instructions
with just those platforms). Empty sections are left out, and a selected platform with no guidance says
so instead of borrowing another platform's rules.

`GET /brand` shows the stored profile, the platform guidance and the exact text a run would receive for
the current `PLATFORMS`. One platform's guidance can be read and written on its own with
`GET /brand/platforms/:platform` and `PUT /brand/platforms/:platform`; `PUT /brand` with a whole
document replaces all platform guidance if the document contains a `## Platform guidance` section, and
leaves it alone if it does not.

`brand.md` is bundled into the worker and seeded into SQLite on the first run. Editing the file after
that does not overwrite an existing profile — use `PUT /brand` (or wipe the Durable Object) to update a
running agent.

## Requirements

- Node.js 20+ and a Cloudflare account with Workers and Durable Objects available
- An [OpenRouter](https://openrouter.ai/) API key for the text and image models
- An SMTP submission account (port 587 with STARTTLS expected)
- Optionally a bucket for images: the native R2 binding, or any S3-compatible endpoint

## Setup

```sh
npm install
cp .dev.vars.example .dev.vars      # then fill in the secrets
npm run dev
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

## Configuration

`wrangler.jsonc` (or one of the variants below) sets the rest as `vars`. Model ids are configuration,
not code.

| Var | Default | Effect |
|---|---|---|
| `AGENT_NAME` | `social-agent` | Durable Object instance name; also the `name` reported by `/` |
| `TEXT_MODEL` | `z-ai/glm-5.3-flash` | Model that researches and writes the package |
| `REVIEW_MODEL` | value of `TEXT_MODEL` | Model for the quality-review pass |
| `IMAGE_MODEL` | `meta/muse-image` | Primary image model |
| `IMAGE_MODEL_FALLBACKS` | two ids, comma-separated | Tried in order when the primary is unavailable |
| `MAX_OUTPUT_TOKENS` | `64000` | Per-request completion budget |
| `IMAGE_TIMEOUT_MS` | `45000` | Wall-clock budget for one image across the fallback chain |
| `MAX_TURNS` | `12` | Tool rounds one run may take |
| `HISTORY_DAYS` | `14` | How far back repetition is checked |
| `MAX_PACKAGE_ITEMS` | `3` | Upper bound on ideas per package |
| `PLATFORMS` | `linkedin,facebook,reddit` | Platforms a run writes posts for; must be supported names (`linkedin`, `facebook`, `reddit`). Only the platform guidance for these platforms reaches the model |
| `INDUSTRY_FEEDS` | two tech/retail feeds | Comma-separated RSS/Atom feeds searched every run, on top of the built-in Google News feed (`BUILT_IN_TRENDS_FEED_URL` in `src/tools/trends.ts`) |
| `PUBLIC_BASE_URL` | unset | Absolute base for media links; set it to the worker URL |
| `MEDIA_DRIVER` | unset (auto) | `r2`, `s3`, `none` |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE` | — | Required when `MEDIA_DRIVER=s3` |

## Media storage

Generated images go to a private bucket; downloads are proxied through the signed
`GET /media/:key?exp=&sig=` route, so the bucket never has to be public and no provider-specific
presigned URL ever reaches an inbox. Which provider backs the route is resolved by `createObjectStore`
(`src/lib/objects/factory.ts`):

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
between buckets and links already sitting in inboxes keep resolving. Secrets go through
`wrangler secret put`, never `vars`.

## Deploy

Three configs ship with the project and all deploy the same worker name, so they replace each other
while the Durable Object keeps its SQLite history:

| Config | Storage | Use it when |
|---|---|---|
| `wrangler.jsonc` | R2 binding (`MEDIA`) | R2 is enabled on the account (default) |
| `wrangler.s3.jsonc` | S3-compatible bucket | R2 is unavailable, or images should live elsewhere; fill in `S3_*` for your provider |
| `wrangler.demo.jsonc` | none (`MEDIA_DRIVER=none`) | Trying the agent without any media storage |

```sh
npx wrangler secret put OPENROUTER_API_KEY      # repeat for every secret in the table above
npx wrangler secret put SMTP_HOST
npx wrangler deploy                             # add -c wrangler.s3.jsonc for the S3 variant
```

Set `PUBLIC_BASE_URL` in the config before the first deploy so media links in the email are absolute,
and create the R2 bucket (`social-agent-media` by default) or the S3 bucket first. `/run`, `/brand` and
`/status` stay disabled until `ADMIN_TOKEN` is set: the auth gate fails closed instead of staying open.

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

## Repository layout

| Path | Purpose |
|---|---|
| `src/agent.ts` | Durable Object: Lifecycle, Pi harness, Scheduler, run execution, RPC surface |
| `src/index.ts` | Worker entry: `/health`, `/status`, `/run`, `/brand`, `/brand/platforms`, `/media/:key` |
| `src/pipeline.ts` | Deterministic delivery: repeat guard, review, images, object storage, email, history |
| `src/tools/*` | Tool implementations and their Pi registrations |
| `src/lib/*` | RSS/Atom parser, HTML extraction, HTTP retries, SMTP, signing, models, transcript accounting |
| `src/lib/objects/*` | `ObjectStore` contract with R2 and S3-compatible adapters, resolved by `createObjectStore` |
| `src/brand.ts` | Brand profile parser, platform-guidance split and the guide renderer the prompt uses |
| `src/content.ts` | Zod contract for a content package + repetition detection |
| `src/storage.ts` | SQLite repository (brand, runs, content, media, logs) |
| `brand.md` | Brand profile template, bundled as a text module and seeded into SQLite |
| `test/unit` | Pure logic: parsing, filtering, validation, templating, signing, SMTP retries, object-store drivers |
| `test/integration` | Real Durable Object SQLite, R2 (Miniflare), tools, pipeline, HTTP routes |
| `test/e2e` | Live OpenRouter, SMTP, RSS and a complete agent run (`RUN_E2E=1`) |

## HTTP surface

| Route | Purpose | Auth |
|---|---|---|
| `GET /health` | Liveness, platforms in use, registered schedules (cron + next run), last run | None |
| `GET /status` | Last 10 runs with stats and the 20 most recent log entries | Admin token |
| `POST /run` | Manual execution, body `{"slot":"morning"\|"evening"}`; returns the outcome (409 when the run failed) | Admin token |
| `PUT /brand` | Replace the brand profile with the Markdown body (replaces platform guidance too when the body has a `## Platform guidance` section) | Admin token |
| `GET /brand` | Stored profile, per-platform guidance and the exact text a run would receive | Admin token |
| `GET /brand/platforms` | Guidance for every stored platform, with the platforms enabled here | Admin token |
| `GET /brand/platforms/:platform` | One platform's guidance | Admin token |
| `PUT /brand/platforms/:platform` | Set one platform's guidance; an empty body clears it | Admin token |
| `GET /media/:key?exp=&sig=` | Signed, expiring download from the private media bucket | Signed link |

Protected routes expect `Authorization: Bearer <ADMIN_TOKEN>` and answer 401 without it. The gate fails
closed: an unset or too-short `ADMIN_TOKEN` disables them (500) instead of leaving them open. `/` and
`/health` stay public, and `/media` keeps its own expiring signatures so email recipients never need the
token.

## Testing

```sh
npm test              # unit + integration, offline and deterministic
npm run test:unit
npm run test:integration
npm run test:all      # also runs the live suite (spends a few cents and sends a real email)
npm run test:e2e      # live only: OpenRouter text/image, SMTP, RSS, full agent run
npm run typecheck
```

Unit and integration tests run inside the Workers runtime (`@cloudflare/vitest-plugin`) so they exercise
the real Durable Object SQLite, R2 and worker routing. The offline suite replaces the secrets with values
that fail fast (`OFFLINE_BINDINGS` in `vitest.config.ts`), so a test can never reach a paid API or a
mailbox. The e2e suite uses the real secrets from `.dev.vars` and sends a real email (to `SMTP_TO`) from
the full-agent test; its media links are signed for a throwaway `http://127.0.0.1:8787` instance, so a
test email never carries a link that looks live.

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
  each image gets a wall-clock budget (`IMAGE_TIMEOUT_MS`) so a slow render cannot swallow the run,
  image models fall back on region/availability errors, uploads retry transient 5xx/429 responses, and
  every run records tokens, cost, tool calls and duration.
- **Bearer-token gate on the operational routes.** One shared secret (`ADMIN_TOKEN`) instead of
  accounts or sessions: `/run`, `/brand` and `/status` require `Authorization: Bearer <token>`,
  compared in constant time over SHA-256 digests.

## Known limitations

- **Image spend is not in `costUsd`.** `/status` and the run log sum text tokens only; image
  generations are billed separately by the provider, so check the OpenRouter balance occasionally
  rather than relying on the per-run figure.
- **The image models are tried in order** (primary, then the two fallbacks), so a regional block or a
  402 on one model only costs a note in the run log.
- **Media links expire after 7 days** (`DOWNLOAD_SIGNING_SECRET`), but the objects themselves keep
  living; add a lifecycle rule on the bucket if generated media should not accumulate.
- **Cron in the Scheduler is UTC.** The 09:00 and 17:00 IST schedules are converted in
  `src/schedule.ts` and covered by tests.
- **No publishing.** The agent only drafts and emails; posting stays manual by design.
