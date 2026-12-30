/**
 * Worker entry point. There is no dashboard: the HTTP surface is limited to
 * operations (health/status), a manual trigger, brand reads and updates
 * (including per-platform guidance) and the signed media download route that
 * the email links to. The operational routes (/run, /brand, /brand/platforms,
 * /status) require the ADMIN_TOKEN bearer token (./lib/auth); /health, / and the
 * signed media downloads stay public.
 */

import { splitBrandMarkdown } from "./brand";
import { loadConfig, requireSigningSecret, type Env } from "./config";
import { isPlatform, PLATFORMS } from "./content";
import { validateFeedback } from "./feedback";
import { renderFeedbackForm, renderFeedbackProblem, renderFeedbackThanks } from "./feedback-page";
import { guardAdmin } from "./lib/auth";
import { createObjectStore, type StoredObject } from "./lib/objects";
import { verifyFeedbackSignature, verifyMediaSignature } from "./lib/signing";
import type { AgentStatus, SocialAgent } from "./agent";

export { SocialAgent } from "./agent";

const AGENT_NAME = "social-agent";

function agentFor(env: Env): DurableObjectStub<SocialAgent> {
	return env.AGENT.getByName(loadConfig(env).agentName || AGENT_NAME);
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body, null, 2), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
	});
}

function errorResponse(error: unknown, status = 500): Response {
	const message = error instanceof Error ? error.message : String(error);
	return json({ ok: false, error: message }, status);
}

async function handleMedia(request: Request, env: Env, key: string): Promise<Response> {
	const url = new URL(request.url);
	const expiresAt = Number.parseInt(url.searchParams.get("exp") ?? "", 10);
	const signature = url.searchParams.get("sig") ?? "";
	if (!signature || !Number.isFinite(expiresAt)) return new Response("Missing or invalid signature", { status: 401 });

	let secret: string;
	try {
		secret = requireSigningSecret(env);
	} catch {
		return new Response("Media links are not configured", { status: 500 });
	}
	const valid = await verifyMediaSignature({ key, expiresAt, signature, secret });
	if (!valid) return new Response("Link expired or invalid", { status: 403 });

	const store = createObjectStore(env);
	if (!store) return new Response("Media storage is not configured", { status: 503 });
	const object: StoredObject | null = await store.get(key);
	if (!object) return new Response("Not found", { status: 404 });

	const headers = new Headers();
	if (object.contentType) headers.set("content-type", object.contentType);
	else headers.set("content-type", "application/octet-stream");
	headers.set("cache-control", "private, max-age=3600");
	if (object.etag) headers.set("etag", object.etag);
	return new Response(object.body, { headers });
}

const HTML_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };

function htmlProblem(title: string, detail: string, status: number): Response {
	return new Response(renderFeedbackProblem(title, detail), { status, headers: HTML_HEADERS });
}

interface FeedbackLink {
	runId: string;
	itemIndex: number;
	/** The signed query string, reused as the form's action so the POST stays authorised. */
	query: string;
}

/**
 * Verifies the signed query string an emailed feedback link carries. The link
 * authorises one idea of one run and expires like a media link; opening it only
 * reads a form, so mail scanners that prefetch links cannot leave feedback.
 */
async function readFeedbackLink(url: URL, env: Env): Promise<FeedbackLink | Response> {
	const runId = url.searchParams.get("run") ?? "";
	const itemIndex = Number.parseInt(url.searchParams.get("item") ?? "", 10);
	const expiresAt = Number.parseInt(url.searchParams.get("exp") ?? "", 10);
	const signature = url.searchParams.get("sig") ?? "";
	if (!runId || !Number.isInteger(itemIndex) || itemIndex < 0 || !signature || !Number.isFinite(expiresAt)) {
		return htmlProblem("Invalid feedback link", "This link is incomplete. Use the button in the e-mail again.", 401);
	}
	let secret: string;
	try {
		secret = requireSigningSecret(env);
	} catch {
		return htmlProblem("Feedback is not configured", "DOWNLOAD_SIGNING_SECRET is missing on the Worker.", 500);
	}
	const valid = await verifyFeedbackSignature({ runId, itemIndex, expiresAt, signature, secret });
	if (!valid) {
		return htmlProblem("Link expired or invalid", "Feedback links stay valid for 30 days; use a link from a newer e-mail.", 403);
	}
	return { runId, itemIndex, query: url.searchParams.toString() };
}

/** GET /feedback?run=&item=&exp=&sig=&v= — the form an emailed link opens. */
async function handleFeedbackForm(agent: DurableObjectStub<SocialAgent>, url: URL, env: Env): Promise<Response> {
	const link = await readFeedbackLink(url, env);
	if (link instanceof Response) return link;
	const target = await agent.feedbackTarget(link.runId, link.itemIndex);
	if (!target) return htmlProblem("Idea not found", "This idea is no longer in the history, so there is nothing to comment on.", 404);
	const verdict = url.searchParams.get("v") === "good" ? "good" : "bad";
	return new Response(
		renderFeedbackForm({ topic: target.topic, platforms: target.platforms, verdict, query: link.query }),
		{ status: 200, headers: HTML_HEADERS },
	);
}

/** POST /feedback?run=&item=&exp=&sig= — stores what the form sent. */
async function handleFeedbackSubmit(
	agent: DurableObjectStub<SocialAgent>,
	request: Request,
	url: URL,
	env: Env,
): Promise<Response> {
	const link = await readFeedbackLink(url, env);
	if (link instanceof Response) return link;

	const contentType = request.headers.get("content-type") ?? "";
	const isJson = contentType.includes("application/json");
	const raw: Record<string, unknown> = isJson
		? ((await request.json().catch(() => ({}))) as Record<string, unknown>)
		: Object.fromEntries(new URLSearchParams(await request.text()));
	const wantsHtml = !isJson && (request.headers.get("accept") ?? "").includes("text/html");

	const result = validateFeedback({ ...raw, runId: link.runId, itemIndex: link.itemIndex });
	if (!result.ok || !result.data) {
		if (!wantsHtml) return json({ ok: false, errors: result.errors }, 400);
		const target = await agent.feedbackTarget(link.runId, link.itemIndex);
		if (!target) return htmlProblem("Idea not found", "This idea is no longer in the history.", 404);
		return new Response(
			renderFeedbackForm({
				topic: target.topic,
				platforms: target.platforms,
				verdict: raw.verdict === "good" ? "good" : "bad",
				query: link.query,
				note: typeof raw.note === "string" ? raw.note : undefined,
				better: typeof raw.better === "string" ? raw.better : undefined,
				errors: result.errors,
			}),
			{ status: 400, headers: HTML_HEADERS },
		);
	}

	try {
		const record = await agent.recordFeedback(result.data);
		return wantsHtml
			? new Response(renderFeedbackThanks({ topic: record.topic, verdict: record.verdict }), { status: 200, headers: HTML_HEADERS })
			: json({ ok: true, feedback: record });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return wantsHtml ? htmlProblem("Could not save feedback", message, 404) : errorResponse(error, 404);
	}
}
type RawLog = { ts: number; level: string; event: string; data?: string };

type NormalizedLog = {
  time: string;            // ISO 8601, UTC
  level: string;
  event: string;
  data: Record<string, unknown>;
};

function parseData(raw: string): Record<string, unknown> {
  // Remove raw line breaks that some entries contain inside the string
  const cleaned = raw.replace(/[\r\n]+/g, "");
  try {
    return JSON.parse(cleaned);
  } catch {
    return { raw }; // keep the original if it isn't valid JSON
  }
}

export function normalizeLogs(logs: RawLog[]): NormalizedLog[] {
  return logs.map((log) => ({
    time: new Date(log.ts).toISOString(),
    level: log.level,
    event: log.event,
	data: parseData(log.data ?? ""),
  }));
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname.replace(/\/+$/, "") || "/";

		try {
			if (path === "/health") return json(await agentFor(env).health());

			if (path === "/status") {
				const denied = await guardAdmin(request, env);
				if (denied) return denied;
				const status = await agentFor(env).status();
				return json({ ...status, logs: normalizeLogs(status.logs ?? []) });
			}

			if (path === "/brand") {
				const denied = await guardAdmin(request, env);
				if (denied) return denied;
				const agent = agentFor(env);
				if (request.method === "GET") return json(await agent.brandProfile());
				if (request.method === "PUT") {
					const markdown = await request.text();
					let split: { base: string };
					try {
						split = splitBrandMarkdown(markdown);
					} catch (error) {
						return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
					}
					if (split.base.trim().length < 20) return json({ ok: false, error: "Brand profile looks empty" }, 400);
					return json(await agent.setBrand(markdown));
				}
				return json({ ok: false, error: "Method not allowed" }, 405);
			}

			if (path === "/brand/platforms" && request.method === "GET") {
				const denied = await guardAdmin(request, env);
				if (denied) return denied;
				const agent = agentFor(env);
				const [profile, guidance] = await Promise.all([agent.brandProfile(), agent.platformGuidance()]);
				return json({ configured: profile.platforms, supported: [...PLATFORMS], guidance });
			}

			if (path.startsWith("/brand/platforms/")) {
				const denied = await guardAdmin(request, env);
				if (denied) return denied;
				const platform = decodeURIComponent(path.slice("/brand/platforms/".length)).toLowerCase();
				if (!isPlatform(platform)) {
					return json({ ok: false, error: `Unsupported platform; supported: ${PLATFORMS.join(", ")}` }, 400);
				}
				const agent = agentFor(env);
				if (request.method === "GET") {
					const [profile, guidance] = await Promise.all([agent.brandProfile(), agent.platformGuidance()]);
					const row = guidance[platform];
					return json({
						platform,
						configured: profile.platforms.includes(platform),
						content: row?.content ?? "",
						updatedAt: row?.updatedAt ?? 0,
					});
				}
				if (request.method === "PUT") {
					return json(await agent.setPlatformGuidance(platform, await request.text()));
				}
				return json({ ok: false, error: "Method not allowed" }, 405);
			}

			if (path === "/run" && request.method === "POST") {
				const denied = await guardAdmin(request, env);
				if (denied) return denied;
				const body = (await request.json().catch(() => ({}))) as { slot?: "morning" | "evening" };
				const slot = body.slot === "evening" ? "evening" : "morning";
				const outcome = await agentFor(env).runNow(slot);
				return json(outcome, outcome.status === "completed" ? 200 : 409);
			}

			if (path === "/feedback") {
				const agent = agentFor(env);
				// A signed link from the email carries its own authority; everything
				// else on this path is the admin view.
				if (request.method === "GET" && url.searchParams.has("sig")) return handleFeedbackForm(agent, url, env);
				if (request.method === "POST" && url.searchParams.has("sig")) return handleFeedbackSubmit(agent, request, url, env);

				const denied = await guardAdmin(request, env);
				if (denied) return denied;
				if (request.method === "GET") {
					const feedback = await agent.listFeedback(20);
					return json({ count: feedback.length, feedback });
				}
				if (request.method === "POST") {
					const body = await request.text();
					const result = validateFeedback(body);
					if (!result.ok || !result.data) return json({ ok: false, errors: result.errors }, 400);
					return json({ ok: true, feedback: await agent.recordFeedback(result.data) });
				}
				return json({ ok: false, error: "Method not allowed" }, 405);
			}

			if (path.startsWith("/media/")) {
				const key = decodeURIComponent(path.slice("/media/".length));
				return handleMedia(request, env, key);
			}

			if (path === "/") {
				const status = (await agentFor(env).status()) as AgentStatus;
				return json({
					name: status.name,
					scheduled: status.schedules,
					lastRun: status.lastRun,
					endpoints: {
						"GET /health": "agent liveness, schedules and last run",
						"GET /status": "recent runs and logs (admin token)",
						"POST /run": 'manual content run, body {"slot":"morning"|"evening"} (admin token)',
						"GET /brand": "current brand profile, platform guidance and the text a run receives (admin token)",
						"PUT /brand": "replace the brand profile with a Markdown body (admin token)",
						"GET /brand/platforms": "per-platform guidance for every stored platform (admin token)",
						"GET /brand/platforms/:platform": "one platform's guidance (admin token)",
						"PUT /brand/platforms/:platform": "set one platform's guidance; an empty body clears it (admin token)",
						"GET /media/:key?exp=&sig=": "signed media download used by the email",
						"GET /feedback": "recent owner feedback on delivered packages (admin token)",
						"POST /feedback": "record feedback as JSON, runId + itemIndex + verdict (admin token)",
						"GET /feedback?run=&item=&exp=&sig=&v=": "feedback form linked from the email (signed, no token)",
						"POST /feedback?run=&item=&exp=&sig=": "store the form's feedback for one idea (same signed link)",
					},
				});
			}

			return json({ ok: false, error: "Not found" }, 404);
		} catch (error) {
			console.error("request_failed", { path, error: error instanceof Error ? error.message : String(error) });
			return errorResponse(error);
		}
	},
};
