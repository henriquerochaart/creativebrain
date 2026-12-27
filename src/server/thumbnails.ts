/**
 * Thumbnails fetched again from the platforms into Postgres (storage/index.ts), for every reference
 * whose picture is not there yet: those stored on Vercel Blob before its store was suspended, and
 * those whose only picture was the platform's signed address, which expires. The picture is always
 * the post's own, asked of the platform again (pipeline/thumbnail.ts); never a stand-in.
 *
 * Run by /api/cron/thumbnails every day until every picture is in. A reference the platform did
 * not answer for is tried again a week later (`metadata.thumbnailTry`).
 */
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "./db/client";
import { references, type Reference } from "./db/schema";
import { getPictures } from "./storage";
import { refreshThumbnail } from "./pipeline/thumbnail";

const RETRY_DAYS = 7;

export type ThumbnailSweep = { checked: number; stored: number; failed: number; more: boolean; reasons: string[] };

/** References with an address to ask the platform with and no picture in Postgres, newest first. */
function missing(retryDays = RETRY_DAYS) {
  return and(
    isNotNull(references.originalUrl),
    sql`${references.status} not in ('queued', 'processing')`,
    sql`not exists (select 1 from media_objects m where m.reference_id = ${references.id} and m.key like '%/thumbnail.%')`,
    sql`coalesce((${references.metadata}->'thumbnailTry'->>'at')::timestamptz, 'epoch') < now() - make_interval(days => ${retryDays})`,
  );
}

export async function sweepThumbnails({ budgetMs, concurrency = 3, limit = 300 }: { budgetMs: number; concurrency?: number; limit?: number }): Promise<ThumbnailSweep> {
  const result: ThumbnailSweep = { checked: 0, stored: 0, failed: 0, more: false, reasons: [] };
  if (!getPictures()) return result;
  const started = Date.now();
  const due = await db.select().from(references).where(missing()).orderBy(desc(references.createdAt)).limit(limit + 1);
  const queue = due.slice(0, limit);
  result.more = due.length > limit;

  async function worker() {
    for (let ref = queue.shift(); ref; ref = queue.shift()) {
      if (Date.now() - started > budgetMs) {
        result.more = true;
        return;
      }
      result.checked++;
      const outcome = await fetchAgain(ref);
      if (outcome === null) result.stored++;
      else {
        result.failed++;
        if (result.reasons.length < 8) result.reasons.push(`${ref.sourcePlatform}: ${outcome}`.slice(0, 160));
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (queue.length) result.more = true;
  return result;
}

/** Null when the picture is in; otherwise why not, recorded so the reference waits a week. */
async function fetchAgain(ref: Reference): Promise<string | null> {
  let reason: string;
  try {
    const done = await refreshThumbnail(ref, { force: true });
    if (done.status === "stored") {
      await db.update(references).set({ metadata: sql`${references.metadata} - 'thumbnailTry'` }).where(eq(references.id, ref.id));
      return null;
    }
    reason = done.reason ?? done.status;
  } catch (err) {
    reason = err instanceof Error ? err.message : String(err);
  }
  const at = new Date().toISOString();
  await db
    .update(references)
    .set({ metadata: sql`${references.metadata} || ${JSON.stringify({ thumbnailTry: { at, reason: reason.slice(0, 300) } })}::jsonb` })
    .where(eq(references.id, ref.id));
  return reason;
}

/** How far the move has come: pictures in Postgres, still due, and those waiting after a failure. */
export async function thumbnailReport() {
  const [row] = await db
    .select({
      withAddress: sql<number>`count(*) filter (where ${references.originalUrl} is not null)::int`,
      inDatabase: sql<number>`count(*) filter (where exists (select 1 from media_objects m where m.reference_id = ${references.id} and m.key like '%/thumbnail.%'))::int`,
      due: sql<number>`count(*) filter (where ${missing()})::int`,
      waiting: sql<number>`count(*) filter (where ${references.metadata} ? 'thumbnailTry')::int`,
    })
    .from(references);
  const reasons = await db
    .select({ platform: references.sourcePlatform, reason: sql<string>`${references.metadata}->'thumbnailTry'->>'reason'` })
    .from(references)
    .where(sql`${references.metadata} ? 'thumbnailTry'`)
    .limit(10);
  return { ...row, reasons };
}
