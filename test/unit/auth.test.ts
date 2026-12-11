import { describe, expect, it } from "vitest";
import { bearerToken, guardAdmin } from "../../src/lib/auth";

const TOKEN = "unit-admin-token-0123456789abcdef";
const url = "https://agent.example.workers.dev";

function request(headers: Record<string, string> = {}): Request {
	return new Request(`${url}/status`, { headers });
}

describe("bearerToken", () => {
	it("reads a bearer token and tolerates scheme case and extra spaces", () => {
		expect(bearerToken(request({ authorization: `Bearer ${TOKEN}` }))).toBe(TOKEN);
		expect(bearerToken(request({ authorization: `bearer ${TOKEN}` }))).toBe(TOKEN);
		expect(bearerToken(request({ authorization: `Bearer   ${TOKEN}` }))).toBe(TOKEN);
	});

	it("returns null for a missing or malformed header", () => {
		expect(bearerToken(request())).toBeNull();
		expect(bearerToken(request({ authorization: `Basic ${TOKEN}` }))).toBeNull();
		expect(bearerToken(request({ authorization: "Bearer" }))).toBeNull();
		expect(bearerToken(request({ authorization: `Bearer ${TOKEN} extra` }))).toBeNull();
	});
});

describe("guardAdmin", () => {
	it("authorizes a request with the matching token", async () => {
		expect(await guardAdmin(request({ authorization: `Bearer ${TOKEN}` }), { ADMIN_TOKEN: TOKEN })).toBeNull();
	});

	it("rejects a wrong or truncated token with 401", async () => {
		const wrong = await guardAdmin(request({ authorization: "Bearer something-else" }), { ADMIN_TOKEN: TOKEN });
		expect(wrong?.status).toBe(401);
		expect(wrong?.headers.get("www-authenticate")).toContain("Bearer");

		const truncated = await guardAdmin(request({ authorization: `Bearer ${TOKEN.slice(0, -1)}` }), { ADMIN_TOKEN: TOKEN });
		expect(truncated?.status).toBe(401);
	});

	it("fails closed when ADMIN_TOKEN is unset or too short", async () => {
		const unset = await guardAdmin(request({ authorization: "Bearer whatever" }), {});
		expect(unset?.status).toBe(500);

		const short = await guardAdmin(request({ authorization: "Bearer short-token" }), { ADMIN_TOKEN: "short-token" });
		expect(short?.status).toBe(500);
	});
});
