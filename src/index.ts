/**
 * Worker entry point. There is no dashboard: the HTTP surface is limited to
 * operations (health/status), a manual trigger, brand updates and the signed
 * media download route that the email links to. The operational routes
 * (/run, /brand, /status) require the ADMIN_TOKEN bearer token (./lib/auth);
 * /health, / and the signed media downloads stay public.
 */

import { loadConfig, requireSigningSecret, type Env } from "./config";
import { guardAdmin } from "./lib/auth";
import { createObjectStore, type StoredObject } from "./lib/objects";
import { verifyMediaSignature } from "./lib/signing";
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

			if (path === "/brand" && request.method === "PUT") {
				const denied = await guardAdmin(request, env);
				if (denied) return denied;
				const markdown = await request.text();
				if (markdown.trim().length < 20) return json({ ok: false, error: "Brand profile looks empty" }, 400);
				return json(await agentFor(env).setBrand(markdown));
			}

			if (path === "/run" && request.method === "POST") {
				const denied = await guardAdmin(request, env);
				if (denied) return denied;
				const body = (await request.json().catch(() => ({}))) as { slot?: "morning" | "evening" };
				const slot = body.slot === "evening" ? "evening" : "morning";
				const outcome = await agentFor(env).runNow(slot);
				return json(outcome, outcome.status === "completed" ? 200 : 409);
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
						"PUT /brand": "replace the brand profile with a Markdown body (admin token)",
						"GET /media/:key?exp=&sig=": "signed media download used by the email",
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
