import { describe, expect, it } from "vitest";
import type { Env } from "../../src/config";
import { createObjectStore, s3ConfigFrom } from "../../src/lib/objects";

const COMPLETE_S3: Partial<Env> = {
	S3_ENDPOINT: "https://objects.example.com",
	S3_REGION: "eu-central-1",
	S3_BUCKET: "media-bucket",
	S3_ACCESS_KEY_ID: "AKIAEXAMPLE",
	S3_SECRET_ACCESS_KEY: "secret",
};

const R2_ENV = { MEDIA: {} as R2Bucket } as Partial<Env>;

describe("createObjectStore", () => {
	it("resolves nothing when MEDIA_DRIVER=none", () => {
		expect(createObjectStore({ ...R2_ENV, ...COMPLETE_S3, MEDIA_DRIVER: "none" })).toBeUndefined();
	});

	it("resolves the R2 binding when MEDIA_DRIVER=r2", () => {
		const store = createObjectStore({ ...R2_ENV, MEDIA_DRIVER: "r2" });
		expect(store).toMatchObject({ driver: "r2", label: "r2" });
	});

	it("throws when MEDIA_DRIVER=r2 and the binding is missing", () => {
		expect(() => createObjectStore({ MEDIA_DRIVER: "r2" })).toThrow(/MEDIA_DRIVER is "r2" but the MEDIA R2 binding/);
	});

	it("resolves the S3 adapter when MEDIA_DRIVER=s3 with complete configuration", () => {
		const store = createObjectStore({ ...COMPLETE_S3, MEDIA_DRIVER: "s3" });
		expect(store).toMatchObject({ driver: "s3", label: "s3:media-bucket" });
	});

	it("names the missing variables when MEDIA_DRIVER=s3 is incomplete", () => {
		expect(() => createObjectStore({ MEDIA_DRIVER: "s3" })).toThrow(/Missing S3 media configuration/);
		expect(() => createObjectStore({ ...COMPLETE_S3, S3_ENDPOINT: undefined, MEDIA_DRIVER: "s3" })).toThrow(
			/Missing S3 media configuration: S3_ENDPOINT/,
		);
	});

	it("auto-detects the R2 binding when MEDIA_DRIVER is unset", () => {
		const store = createObjectStore({ ...R2_ENV, ...COMPLETE_S3 });
		expect(store).toMatchObject({ driver: "r2", label: "r2" });
	});

	it("auto-detects complete S3 configuration when there is no R2 binding", () => {
		const store = createObjectStore({ ...COMPLETE_S3 });
		expect(store).toMatchObject({ driver: "s3", label: "s3:media-bucket" });
	});

	it("auto-detects nothing without any storage configuration", () => {
		expect(createObjectStore({})).toBeUndefined();
	});

	it("rejects an unknown MEDIA_DRIVER value", () => {
		expect(() => createObjectStore({ MEDIA_DRIVER: "s3x" })).toThrow(/MEDIA_DRIVER "s3x" is not one of/);
	});
});

describe("s3ConfigFrom", () => {
	it("defaults to path-style addressing", () => {
		expect(s3ConfigFrom(COMPLETE_S3).forcePathStyle).toBe(true);
	});

	it("is false only for the exact value false", () => {
		expect(s3ConfigFrom({ ...COMPLETE_S3, S3_FORCE_PATH_STYLE: "false" }).forcePathStyle).toBe(false);
		expect(s3ConfigFrom({ ...COMPLETE_S3, S3_FORCE_PATH_STYLE: "0" }).forcePathStyle).toBe(true);
	});

	it("carries the credentials and optional session token", () => {
		const withoutToken = s3ConfigFrom(COMPLETE_S3);
		expect(withoutToken.sessionToken).toBeUndefined();
		expect(withoutToken.accessKeyId).toBe("AKIAEXAMPLE");
		expect(withoutToken.secretAccessKey).toBe("secret");

		const withToken = s3ConfigFrom({ ...COMPLETE_S3, S3_SESSION_TOKEN: "  token  " });
		expect(withToken.sessionToken).toBe("token");
	});
});
