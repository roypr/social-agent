# Scheduled AI social media content agent

A persistent AI agent on Cloudflare Workers that researches current industry news twice a day,
writes platform-specific social posts, generates images and emails the finished package for
manual review. It never publishes to social media.

Built against [PLAN.md](./PLAN.md); the task breakdown with status is in [TASKS.md](./TASKS.md).

- **Live deployment:** <https://social-agent.siphon-social-agent.workers.dev>
- **Runs:** 09:00 and 17:00 IST (`30 3 * * *` and `30 11 * * *` UTC cron)
- **Runtime:** Workers + Durable Object (`SocialAgent`, SQLite storage), Agents SDK `Lifecycle`,
  `PiHarness` + Pi Durable (agent loop: tools, retries, crash recovery), `Scheduler` (cron)
- **Models:** OpenRouter through Pi AI (`anthropic/claude-haiku-5.5` by default, image models via
  `recraft/recraft-v4.1-flash` with fallbacks)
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
       ├─ image generation → R2 → HMAC-signed download links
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
| `src/pipeline.ts` | Deterministic delivery: repeat guard, review, images, R2, email, history |
| `src/tools/*` | Tool implementations and their Pi registrations |
| `src/lib/*` | RSS/Atom parser, HTML extraction, HTTP retries, SMTP, signing, models, transcript accounting |
| `src/content.ts` | Zod contract for a content package + repetition detection |
| `src/storage.ts` | SQLite repository (brand, runs, content, media, logs) |
| `brand.md` | Brand profile (bundled as a text module and seeded into SQLite) |
| `test/unit` | Pure logic: parsing, filtering, validation, templating, signing, SMTP retries |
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

`wrangler.jsonc` sets the rest as `vars` (models, turn budget, feeds, base URL). Model ids are
configuration, not code.

### Deploy

```sh
npx wrangler secret put OPENROUTER_API_KEY   # repeat for each secret above
npx wrangler r2 bucket create social-agent-media
npx wrangler deploy
```

Until `ADMIN_TOKEN` is set in production, `/run`, `/brand` and `/status` answer 500: the
auth gate fails closed instead of staying open.

`wrangler.demo.jsonc` is the same worker **without** the R2 binding, for accounts where R2 has not
been enabled: images are skipped and reported in the email, `/media` returns 503. Deploy it with
`npx wrangler deploy -c wrangler.demo.jsonc`.

After the first deploy set `PUBLIC_BASE_URL` in the config to the worker URL so media links in the
email are absolute, and deploy again.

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
| `GET /media/:key?exp=&sig=` | Signed, expiring download from the private R2 bucket | Signed link |

Protected routes expect `Authorization: Bearer <ADMIN_TOKEN>` and answer 401 without it.
The gate fails closed: an unset or too-short `ADMIN_TOKEN` disables them (500) instead of leaving
them open. `/` and `/health` stay public, and `/media` keeps its own expiring signatures so email
recipients never need the token.

## Testing

```sh
npm test              # 129 unit + integration tests, offline and deterministic
npm run test:unit
npm run test:integration
npm test:all          # also runs the live suite (spends a few cents and sends a real email)
npm run test:e2e      # live only: OpenRouter text/image, SMTP, RSS, full agent run
npm run typecheck
```

Unit and integration tests run inside the Workers runtime (`@cloudflare/vitest-plugin`) so they
exercise the real Durable Object SQLite, R2 and worker routing. The offline suite replaces the
secrets with values that fail fast (`OFFLINE_BINDINGS` in `vitest.config.ts`), so a test can never
reach a paid API or a mailbox. The e2e suite uses the real secrets from `.dev.vars`.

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
  image models fall back on region/availability errors, and every run records tokens, cost, tool
  calls and duration.
- **Bearer-token gate on the operational routes.** One shared secret (`ADMIN_TOKEN`) instead of
  accounts or sessions: `/run`, `/brand` and `/status` require `Authorization: Bearer <token>`,
  compared in constant time over SHA-256 digests. An unset or too-short token fails closed (500),
  `/health` and `/` stay public for uptime checks, and `/media` keeps its expiring signatures.

## Known limitations

- **R2 is not enabled on the deployment account.** The deployed build uses `wrangler.demo.jsonc`:
  media storage is skipped and reported. The code path and tests are complete; creating the bucket
  and running `npx wrangler deploy` switches it on.
- **OpenRouter credit is nearly exhausted** on the provided key (~$1). Text generation works;
  image endpoints reserve credit per request and currently return 402, so images are skipped with a
  note. `test/e2e/openrouter.test.ts` reports this as a skip rather than a failure.
- `meta/muse-image` (the model named in `keys.txt`) is geo-restricted from this region (403), which
  is why the default is `recraft/recraft-v4.1-flash` with fallbacks.
- Cron in the Scheduler is UTC; IST times are converted in `src/schedule.ts` and covered by tests.
