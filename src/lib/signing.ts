/**
 * Expiring, tamper-proof download links for the private media bucket.
 * The bucket stays private; the Worker serves objects only to a valid signature.
 */

const encoder = new TextEncoder();

function base64Url(bytes: ArrayBuffer): string {
	const binary = String.fromCharCode(...new Uint8Array(bytes));
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, payload: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
	]);
	return base64Url(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
}

function payloadFor(key: string, expiresAt: number): string {
	return `${key}:${expiresAt}`;
}

export interface SignedMediaUrl {
	url: string;
	expiresAt: number;
}

/**
 * Builds `/media/<key>?exp=<unix seconds>&sig=<hmac>` for an object key.
 * `publicBaseUrl` is required for the email to contain an absolute link; a
 * relative URL is still returned when it is unknown (local development).
 */
export async function signMediaUrl(params: {
	key: string;
	secret: string;
	baseUrl?: string;
	ttlSeconds?: number;
	now?: number;
}): Promise<SignedMediaUrl> {
	const { key, secret, baseUrl = "", ttlSeconds = 7 * 24 * 60 * 60, now = Date.now() } = params;
	const expiresAt = Math.floor(now / 1000) + ttlSeconds;
	const signature = await hmac(secret, payloadFor(key, expiresAt));
	const path = `/media/${key
		.split("/")
		.map((segment) => encodeURIComponent(segment))
		.join("/")}?exp=${expiresAt}&sig=${signature}`;
	return { url: `${baseUrl}${path}`, expiresAt };
}

/** Constant-time-ish verification of a download link's signature and expiry. */
export async function verifyMediaSignature(params: {
	key: string;
	expiresAt: number;
	signature: string;
	secret: string;
	now?: number;
}): Promise<boolean> {
	const { key, expiresAt, signature, secret, now = Date.now() } = params;
	if (!Number.isFinite(expiresAt) || expiresAt * 1000 < now) return false;
	const expected = await hmac(secret, payloadFor(key, expiresAt));
	if (expected.length !== signature.length) return false;
	let diff = 0;
	for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
	return diff === 0;
}
