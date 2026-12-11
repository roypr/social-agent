/**
 * Bearer-token gate for the operational HTTP routes. There is no dashboard and
 * no user management, so a single shared secret (`ADMIN_TOKEN`) is the whole
 * access model: `/run`, `/brand` and `/status` require
 * `Authorization: Bearer <ADMIN_TOKEN>`, while `/health`, `/` and the signed
 * media downloads stay public.
 *
 * The gate fails closed: an unset or too-short `ADMIN_TOKEN` disables the
 * protected routes (500) instead of leaving them open.
 */

import type { Env } from "../config";

const encoder = new TextEncoder();
const MIN_TOKEN_LENGTH = 16;

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body, null, 2), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
	});
}

/** Reads the `Authorization: Bearer <token>` header; null when absent or malformed. */
export function bearerToken(request: Request): string | null {
	const header = request.headers.get("authorization");
	if (!header) return null;
	const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
	return match ? match[1] : null;
}

/**
 * Constant-time comparison. Both sides are digested first, so the loop always
 * runs over the same fixed number of bytes.
 */
async function tokensMatch(presented: string, expected: string): Promise<boolean> {
	const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
	const [presentedBytes, expectedBytes] = await Promise.all([digest(presented), digest(expected)]);
	let diff = presentedBytes.length ^ expectedBytes.length;
	for (let i = 0; i < presentedBytes.length; i++) diff |= presentedBytes[i] ^ expectedBytes[i];
	return diff === 0;
}

/**
 * Guard for the operational routes. Returns `null` when the request carries the
 * configured admin token; otherwise a ready-to-send 401 (missing/wrong token)
 * or 500 (`ADMIN_TOKEN` not configured, so the surface stays closed).
 */
export async function guardAdmin(request: Request, env: Partial<Env>): Promise<Response | null> {
	const expected = env.ADMIN_TOKEN?.trim() ?? "";
	if (expected.length < MIN_TOKEN_LENGTH) {
		return json(
			{ ok: false, error: `ADMIN_TOKEN must be set (${MIN_TOKEN_LENGTH}+ characters); protected routes stay closed until it is` },
			500,
		);
	}

	const presented = bearerToken(request);
	if (presented && (await tokensMatch(presented, expected))) return null;

	console.warn("admin_token_rejected", { path: new URL(request.url).pathname, hasToken: Boolean(presented) });
	return json({ ok: false, error: "A valid admin token is required (Authorization: Bearer <ADMIN_TOKEN>)" }, 401, {
		"www-authenticate": 'Bearer realm="social-agent"',
	});
}
