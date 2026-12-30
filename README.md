# Scheduled AI social media content agent

![Social media content agent preview](./results/img/thumb.jpg)

A persistent AI agent on [Cloudflare Workers](https://workers.cloudflare.com/) that researches current
industry news twice a day, writes platform-specific social posts, generates a matching illustration and
emails the finished package for manual review. It never publishes to social media.

You give it a brand profile in Markdown and a list of news feeds; it returns drafts you can edit and
post yourself. It asks the model to support claims with fetched sources and filters repeated angles
against recent history; review the results before publishing.

- **Two runs a day:** 09:00 and 17:00 IST (`30 3 * * *` and `30 11 * * *` UTC cron)
- **Runtime:** Workers + Durable Object (`SocialAgent`, SQLite storage), Agents SDK `Lifecycle`,
  `PiHarness` + Pi Durable (agent loop: tools, retries, crash recovery), `Scheduler` (cron)
- **Models:** OpenRouter through Pi AI (text plus a cheap review pass; images from a primary model with
  two fallbacks)
- **Media:** private R2 bucket or any S3-compatible bucket, served through signed expiring links
- **Delivery:** SMTP over Cloudflare TCP sockets (`worker-mailer`), STARTTLS on 587

The wider design is written up in [PLAN.md](./PLAN.md); extra notes live in [`docs/`](./docs).

## Example output

These are actual generated email packages, including platform-specific drafts, sources and images:

- [December 22, 2026 — evening](./results/email/2016-12-22-evening.html)
- [December 23, 2026 — morning](./results/email/2026-12-23-morning.html)

GitHub may show the HTML source rather than render the email. To see it as an email, clone or download
the repository and open either HTML file in a browser, keeping the `results/email` and `results/img`
directories together. The embedded images are local; the original signed download links may expire.
The preview image above is also available for the repository's GitHub social preview; it must be set
in the repository settings, since adding it to the README does not set the Open Graph image.

## What it does

- **Researches** a primary news feed (a Google News search by default, replaceable with the
  `TRENDS_FEED_URL` var) plus the configured RSS/Atom feeds, filtered by freshness, brand relevance
  and the brand's avoided subjects.
- **Writes** 2–3 ideas per run, each with one angle and separate copy for every platform the `PLATFORMS`
  var enables (LinkedIn, Facebook, Reddit), instead of one post trimmed three ways.
- **Reviews** its own package with a cheap model call that drops unsupported or repetitive items.
- **Illustrates** ideas with an image model; images are stored privately and linked
  from the email behind signatures that expire.
- **Delivers** an HTML and plain-text email with the posts, sources and images for manual review.
- **Remembers** recent content (SQLite in the Durable Object) and filters repeated angles within
  `HISTORY_DAYS`. Each listed angle carries its date and the reason it was written, so the model and
  the reviewer can tell a repeat from a different angle on the same subject.
- **Runs once per slot.** `runs.slot_key` is unique, so a duplicated cron event or a retried run can
  never produce the same package twice.
- **Takes corrections.** Every idea in the email links to a signed feedback form; what you say there
  is stored against that idea and replayed into the next run's instructions and quality review.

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

## Prerequisites

- Node.js **22.12+** (use Node 22 LTS or 24 LTS) and npm
- A Cloudflare account with Workers and SQLite-backed Durable Objects for deployment; an R2 bucket or
  an S3-compatible bucket is needed for generated images. The no-storage demo skips images.
- An [OpenRouter](https://openrouter.ai/) API key, sufficient credit and access to the chosen models
- An SMTP submission account and a recipient mailbox (port 587 with STARTTLS expected)
- A brand profile and relevant RSS/Atom feeds; internet access is required for live runs

## Quick setup

1. Install dependencies and create local secrets:

   ```sh
   npm install
   cp .dev.vars.example .dev.vars
   ```

2. Fill in `.dev.vars` using the table below. Use your own OpenRouter and SMTP credentials, recipient,
   and two different random secrets. Never commit `.dev.vars`. To receive working local image links,
   set `PUBLIC_BASE_URL=http://127.0.0.1:8787` in `.dev.vars`.
3. Fill in [`brand.md`](./brand.md) before the first run. Review the models, platforms and feeds in
   `wrangler.jsonc`; the checked-in `PUBLIC_BASE_URL` is an example deployment, not your worker URL.
   See [configuration](#configuration) and [brand setup](#configure-your-brand).
4. Start the local worker and request its health endpoint:

   ```sh
   npm run dev
   # In another terminal:
   curl http://127.0.0.1:8787/health
   ```

5. To run immediately, send an authenticated request (replace the placeholder with your `.dev.vars`
   token in your shell). This calls live services, incurs API charges and sends a real email:

   ```sh
   export ADMIN_TOKEN='your-admin-token'
   curl -X POST http://127.0.0.1:8787/run \
     -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{"slot":"morning"}'
   ```

   Check the recipient's inbox and `GET /status` with the same bearer token. A completed slot is not
   run again for the same day; see [HTTP surface](#http-surface). Local media links require the local
   worker to be running. For production, follow [Deploy](#deploy).

### Local secrets

`.dev.vars` needs:

| Name | Notes |
|---|---|
| `OPENROUTER_API_KEY` | Text and image generation |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD` | Submission server; 587 + STARTTLS expected |
| `SMTP_FROM`, `SMTP_TO` | `SMTP_TO` accepts a comma-separated list |
| `DOWNLOAD_SIGNING_SECRET` | 16+ random characters; signs the expiring media links and the feedback links in the email |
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
| `INDUSTRY_FEEDS` | two tech/retail feeds | Comma-separated RSS/Atom feeds searched every run, on top of the primary trend feed (`TRENDS_FEED_URL`) |
| `TRENDS_FEED_URL` | built-in Google News AI search | Single feed URL every trend collection starts from; see [Changing the trend feed](#changing-the-trend-feed) |
| `PUBLIC_BASE_URL` | example workers.dev URL | Absolute base for media links; replace with your own worker URL |
| `MEDIA_DRIVER` | unset (auto) | `r2`, `s3`, `none` |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE` | — | Required when `MEDIA_DRIVER=s3` |

### Changing the trend feed

Every trend collection starts from one primary feed: by default a Google News RSS search for AI
vendor coverage from the last day. `TRENDS_FEED_URL` replaces that feed per deployment. It is an
ordinary `vars` entry, not a secret, and it always wins over the built-in default; leave it unset or
blank and the default in `src/tools/trends.ts` (`BUILT_IN_TRENDS_FEED_URL`) applies. Nothing in the
source has to change.

The URL is a Google News RSS search:

| Part | Meaning | Examples |
|---|---|---|
| `q` | Search terms; `+` stands for a space, `OR` for alternatives | `q=payments+OR+billing+when:2d` |
| `when:1d` | Freshness window inside the query (hours or days) | `when:1d`, `when:7d` |
| `hl` | Interface language | `en-US`, `en-GB`, `de` |
| `gl` | Country | `US`, `GB`, `DE` |
| `ceid` | Country and language edition | `US:en`, `GB:en`, `DE:de` |

Uncomment `TRENDS_FEED_URL` in the `wrangler*.jsonc` file you deploy with and edit it. For a German
retail brand looking at the last three days:

```jsonc
// in the "vars" block of wrangler.jsonc
"TRENDS_FEED_URL": "https://news.google.com/rss/search?q=ladenkasse+OR+kassensystem+when:3d&hl=de&gl=DE&ceid=DE:de"
```

Any other RSS 2.0 or Atom URL works too — a publication's own feed, a different search provider.
`INDUSTRY_FEEDS` adds extra feeds on top of this one rather than replacing it, so a single URL here
plus your industry feeds is the normal setup. For local runs put the same line in `.dev.vars`
(`.dev.vars.example` has a commented example), then `npm run dev`. For production redeploy:
`npx wrangler deploy` or `npx wrangler deploy -c wrangler.s3.jsonc`.

To check a query before deploying, open the URL in a browser: it is a plain RSS document, and its
`<item>` entries are what the agent sees. If it returns nothing, widen `when:` or simplify `q`.

## AI API costs

An OpenRouter activity export from December 21–23, 2026 shows the following actual charges for
four scheduled-time clusters of requests. These used different models from the defaults above; they
are an example, not a price guarantee. Amounts are in USD and use the export's `cost_total` values.

| Model | Requests | Total | Average per cluster |
|---|---:|---:|---:|
| `openai/gpt-6.1-terra-20261026` (text) | 16 | $0.08150 | $0.02038 |
| `openai/gpt-6-luna-20260922` (text) | 4 | $0.00102 | $0.00026 |
| `bytedance-seed/seedream-5-5-20261112` (images) | 8 | $0.28000 | $0.07000 |
| **Total** | **28** | **$0.36253** | **$0.09063** |

Each cluster included two image requests at $0.035 each. Individual cluster totals ranged from
about $0.0896 to $0.0922. At the observed average and two similar runs per day, the estimated AI
cost is **about $5.44 for 30 days**. This is a projection from a small sample, not a monthly bill;
model choice, token usage, caching, image count, retries, and provider prices can change the cost.
It excludes hosting, storage, email, and other non-OpenRouter charges. Image spend is not included
in the project's `costUsd` run log or `/status`; check OpenRouter for the full AI spend.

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

For the default R2 configuration, sign in, create the configured bucket, set **each** production secret
from the [local secrets table](#local-secrets), and deploy. Wrangler prompts for each value:

```sh
npx wrangler login
npx wrangler r2 bucket create social-agent-media
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put SMTP_HOST
npx wrangler secret put SMTP_PORT
npx wrangler secret put SMTP_USERNAME
npx wrangler secret put SMTP_PASSWORD
npx wrangler secret put SMTP_FROM
npx wrangler secret put SMTP_TO
npx wrangler secret put DOWNLOAD_SIGNING_SECRET
npx wrangler secret put ADMIN_TOKEN
npx wrangler deploy
```

Replace the example `PUBLIC_BASE_URL` in the chosen config with your own worker URL before deploying,
so email links are absolute. For S3, configure the endpoint and bucket, add its credential secrets,
and use `-c wrangler.s3.jsonc` for secret and deploy commands. For the no-image demo, use
`-c wrangler.demo.jsonc` instead. `/run`, `/brand` and `/status` stay disabled until `ADMIN_TOKEN` is
set: the auth gate fails closed instead of staying open.

The Durable Object starts on first request and registers both schedules. For local development and a
manual run, see [Quick setup](#quick-setup).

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
| `GET /feedback` | The 20 most recent owner feedback entries | Admin token |
| `POST /feedback` | Record feedback as JSON: `runId`, `itemIndex`, `verdict` (`good`\|`bad`), optional `platform`, `note`, `better` | Admin token |
| `GET /feedback?run=&item=&exp=&sig=&v=` | The feedback form an emailed link opens (renders only; never writes) | Signed link |
| `POST /feedback?run=&item=&exp=&sig=` | Stores what the form sent, form-encoded or JSON | Signed link |

Protected routes expect `Authorization: Bearer <ADMIN_TOKEN>` and answer 401 without it. The gate fails
closed: an unset or too-short `ADMIN_TOKEN` disables them (500) instead of leaving them open. `/` and
`/health` stay public, and `/media` keeps its own expiring signatures so email recipients never need the
token. `/feedback` behaves the same way: the signed query string in the email authorises
that one idea, so the owner can leave feedback without an account or a token.

## Testing

### Offline checks

```sh
npm test                    # unit + integration
npm run test:unit
npm run test:integration
npm run typecheck
```

Unit and integration tests run inside the Workers runtime (`@cloudflare/vitest-plugin`) and exercise
Durable Object SQLite, R2 and worker routing. They use placeholder secrets rather than real service
credentials.

### Live end-to-end tests

1. Complete [Quick setup](#quick-setup), including `.dev.vars`, brand profile, funded OpenRouter key,
   working SMTP account and recipient. Review the configured models and storage driver. The default
   test configuration uses a local Workers test runtime with an R2 binding; S3 configuration can reach
   an external bucket.
2. Run the suite:

   ```sh
   npm run test:e2e
   # Or run offline and live suites together:
   npm run test:all
   ```

   The runner enables `RUN_E2E=1` automatically; no separate environment variable is needed. To use
   the S3 configuration in a POSIX shell, run `WRANGLER_CONFIG=wrangler.s3.jsonc npm run test:e2e`
   after configuring its settings and credentials. The storage test requires a configured store, so
   the no-storage demo configuration is not suitable for the full suite.
3. Inspect the test output and the configured `SMTP_TO` inbox. The SMTP test sends a real check email,
   and the full-agent test sends a real content package. Tests call live RSS and OpenRouter, may incur
   charges, and can write to the configured storage; use test credentials, a test mailbox and a test
   bucket. The image test may be skipped for insufficient credit or regional restrictions, and the
   full-agent test can pass with an image failure reported in its notes.

The test worker is a throwaway instance and email media links use `http://127.0.0.1:8787`; those links
are not production links and may not work after the test ends. External service availability, credits,
model access and SMTP delivery can all affect the live suite.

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

- **Human review is essential.** AI-generated claims, summaries, images and relevance can be wrong;
  source checks and the review pass are not a guarantee of accuracy or compliance.
- **No publishing.** The agent drafts and emails content; posting stays manual, and it cannot know
  whether you actually published a draft.
- **Limited platforms and schedule.** Platform guidance supports LinkedIn, Facebook and Reddit. The
  two scheduled slots are fixed at 09:00 and 17:00 IST (configured as UTC cron expressions).
- **External services can fail or cost money.** Live runs depend on feeds, OpenRouter, SMTP and,
  when enabled, object storage. Model access, regional availability, rate limits and costs can change.
- **Existing brand profiles persist.** Editing `brand.md` does not update an already-seeded Durable
  Object; use `PUT /brand` or reset it as described in [brand setup](#configure-your-brand).
- **No images in the no-storage demo.** Failed image generation or upload is reported in the package;
  it does not necessarily fail the whole run.
- **Image spend is not in `costUsd`.** `/status` and the run log sum text tokens only; image
  generations are billed separately by the provider, so check the OpenRouter balance occasionally
  rather than relying on the per-run figure.
- **Image model availability varies.** The primary model and fallbacks can fail because of regional
  restrictions, insufficient credit or provider errors; check package notes and logs.
- **Media links expire after 7 days** (`DOWNLOAD_SIGNING_SECRET`), but the objects themselves keep
  living; add a lifecycle rule on the bucket if generated media should not accumulate.
- **Feedback is replayed, not learned.** The 10 most recent entries reach the prompt and the reviewer
  verbatim; there is no consolidation step, so conflicting notes are passed on as they are and older
  entries simply age out. Feedback links stay valid for 30 days.

## License

This project is licensed under the [MIT License](./LICENSE).
