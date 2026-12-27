/**
 * Pictures in Postgres (the media_objects table): thumbnails, made small before they get here.
 * Served by /api/media from the bytes, to the account whose reference they belong to.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client";
import { mediaObjects } from "../db/schema";
import type { PutResult, Storage, StoredObject } from "./common";
import { mediaPath } from "./common";

const REFERENCE = /^references\/([0-9a-fA-F-]{36})\//;

export class PostgresStorage implements Storage {
  async put(key: string, data: Buffer, mime: string): Promise<PutResult> {
    const referenceId = REFERENCE.exec(key)?.[1] ?? null;
    await db
      .insert(mediaObjects)
      .values({ key, referenceId, mime, bytes: data.length, data })
      .onConflictDoUpdate({ target: mediaObjects.key, set: { mime, bytes: data.length, data, createdAt: sql`now()` } });
    return { key, url: this.url(key) };
  }

  async get(key: string): Promise<StoredObject | null> {
    const [row] = await db.select({ data: mediaObjects.data, mime: mediaObjects.mime }).from(mediaObjects).where(eq(mediaObjects.key, key));
    return row ? { data: Buffer.from(row.data), mime: row.mime } : null;
  }

  /** Without reading the bytes. */
  async has(key: string): Promise<boolean> {
    const [row] = await db.select({ key: mediaObjects.key }).from(mediaObjects).where(eq(mediaObjects.key, key));
    return Boolean(row);
  }

  async delete(key: string): Promise<void> {
    await db.delete(mediaObjects).where(eq(mediaObjects.key, key));
  }

  url(key: string): string {
    return mediaPath(key);
  }
}
