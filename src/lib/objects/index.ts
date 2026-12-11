/**
 * Pluggable object storage for generated media.
 *
 * The pipeline and the /media route depend on the ObjectStore contract only;
 * the driver (R2 native binding or any S3-compatible endpoint) is resolved
 * once per request/run from the environment.
 */

export { createObjectStore, s3ConfigFrom } from "./factory";
export { r2Store } from "./r2";
export { s3Store, type S3StoreConfig } from "./s3";
export { ObjectStoreError, type ObjectStore, type PutOptions, type StoredObject } from "./types";
