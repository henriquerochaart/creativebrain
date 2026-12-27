/**
 * Object storage for reference media: originals, thumbnails and extracted frames.
 *
 * Three drivers behind one interface. `local` writes to a directory and serves through
 * /api/media — fine for a single long-lived box, useless on serverless where the disk is
 * recreated on every deploy. `s3` targets any S3-compatible bucket (AWS S3, Cloudflare R2).
 * `blob` is Vercel Blob, the plainest choice when the app itself runs on Vercel. Either of the
 * last two persists there; `local` does not.
 *
 * Thumbnails are kept apart, in Postgres (postgres.ts), made small first: Vercel Blob's free tier
 * suspended the store once (limits exceeded) and every picture in the library went with it, while
 * the database is there whenever the app is. `STORAGE_PICTURES=driver` keeps them with the driver
 * instead (an S3 bucket has no such limits); the default is Postgres unless the driver is S3.
 */
import { env } from "../env";
import type { Storage } from "./common";
import { LocalStorage } from "./local";
import { S3Storage } from "./s3";
import { BlobStorage } from "./blob";
import { PostgresStorage } from "./postgres";
import { shrinkPicture } from "./shrink";
import { mediaPath } from "./common";

export type { PutResult, Storage, StoredObject } from "./common";
export { extensionFor, mediaPath, mimeForKey } from "./common";

declare global {
  // eslint-disable-next-line no-var
  var __brainStorage: Storage | undefined;
  // eslint-disable-next-line no-var
  var __brainFiles: Storage | undefined;
  // eslint-disable-next-line no-var
  var __brainPictures: PostgresStorage | null | undefined;
}

/** A reference's thumbnail: the one kind of object kept in Postgres. */
export function isThumbnailKey(key: string): boolean {
  return /^references\/[0-9a-fA-F-]{36}\/thumbnail\.[a-z0-9]+$/.test(key);
}

/**
 * Thumbnails to Postgres, everything else to the driver. Reads look in Postgres first, so a
 * thumbnail still sitting with the driver from before keeps working until it is fetched again.
 */
export class TieredStorage implements Storage {
  constructor(
    readonly pictures: PostgresStorage,
    readonly files: Storage,
  ) {}

  async put(key: string, data: Buffer, mime: string) {
    if (isThumbnailKey(key) && mime.startsWith("image/") && mime !== "image/svg+xml") {
      const small = await shrinkPicture(data, mime);
      return this.pictures.put(key, small.data, small.mime);
    }
    return this.files.put(key, data, mime);
  }

  async get(key: string) {
    return (await this.pictures.get(key)) ?? (await this.files.get(key));
  }

  /** Our own media path for a picture in Postgres; the driver's answer otherwise. */
  async locate(key: string): Promise<string | null> {
    if (await this.pictures.has(key)) return this.url(key);
    if (this.files.locate) return this.files.locate(key);
    return (await this.files.get(key)) ? this.url(key) : null;
  }

  async delete(key: string) {
    await this.pictures.delete(key);
    await this.files.delete(key);
  }

  url(key: string) {
    return mediaPath(key);
  }
}

/** Where thumbnails live when not with the driver; null when they are. */
export function getPictures(): PostgresStorage | null {
  if (globalThis.__brainPictures !== undefined) return globalThis.__brainPictures;
  const mode = process.env.STORAGE_PICTURES?.trim() || (env.storage.driver === "s3" ? "driver" : "postgres");
  globalThis.__brainPictures = mode === "driver" ? null : new PostgresStorage();
  return globalThis.__brainPictures;
}

/**
 * One driver per process. Misconfiguration throws here rather than at the first upload, so a
 * bucket that was never filled in fails loudly on boot instead of silently losing files.
 */
export function getStorage(): Storage {
  if (globalThis.__brainStorage) return globalThis.__brainStorage;
  const files = getFiles();
  const pictures = getPictures();
  globalThis.__brainStorage = pictures ? new TieredStorage(pictures, files) : files;
  return globalThis.__brainStorage;
}

/** The driver alone: originals and videos. /api/media redirects to it when it has its own CDN. */
export function getFiles(): Storage {
  if (globalThis.__brainFiles) return globalThis.__brainFiles;

  if (env.storage.driver === "s3") {
    const { bucket, accessKeyId, secretAccessKey } = env.storage.s3;
    const missing = [
      !bucket && "S3_BUCKET",
      !accessKeyId && "S3_ACCESS_KEY_ID",
      !secretAccessKey && "S3_SECRET_ACCESS_KEY",
    ].filter(Boolean);
    if (missing.length) {
      throw new Error(`STORAGE_DRIVER=s3 but ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not set.`);
    }
    globalThis.__brainFiles = new S3Storage(env.storage.s3);
  } else if (env.storage.driver === "blob") {
    if (!env.storage.blobToken) throw new Error("STORAGE_DRIVER=blob but BLOB_READ_WRITE_TOKEN is not set. Connect a Blob store to the project.");
    globalThis.__brainFiles = new BlobStorage(env.storage.blobToken);
  } else {
    globalThis.__brainFiles = new LocalStorage(env.storage.localDir);
  }

  return globalThis.__brainFiles;
}
