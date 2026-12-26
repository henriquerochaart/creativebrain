/**
 * Videos that went offline, checked and put back where possible. Run weekly by Vercel Cron
 * (/api/cron/videos) across every library.
 *
 * "Offline" is any of: the reference failed or was left queued/stuck; its video file or its picture
 * is no longer in storage; or it was understood from the caption alone because the file could not
 * be fetched back then. For each, the platform is asked again:
 *
 * - it hands over the video → the reference is watched and understood anew;
 * - it still has the post but not the file (YouTube on a serverless host) → kept as is, the picture
 *   put back if it was lost;
 * - it no longer shows the post (deleted, private, or a wall for servers: indistinguishable from
 *   here) → kept as is, recorded as `unreachable`.
 *
 * A reference that already holds an understanding is never made worse: a new run that could not
 * watch the video is rolled back to the understanding it had, since one rebuilt from a caption is
 * not a reinterpretation, it is a guess (CLAUDE.md: never save a reference without understanding
 * it). Each check is recorded in `metadata.health`, which is also what keeps a reference from
 * being checked twice in one week.
 */
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "./db/client";
import { references, type Reference } from "./db/schema";
import { resolveUrl, type ConnectorResult } from "./connectors";
import { extensionFor, getStorage, mediaPath } from "./storage";
import { processReference } from "./pipeline/ingest";
import { downloadFile, extractFrames, probeMedia, withTempFile } from "./pipeline/media";
import { rebuildRelations } from "./pipeline/relate";
import { ownerId } from "./tenant";
import { STUCK_AFTER_MS } from "./references";
import { planCheck, type VideoState } from "./health-plan";

export { planCheck, type Action, type VideoState } from "./health-plan";

export type HealthOutcome =
  /** File and picture are where they should be. */
  | "healthy"
  /** Watched again and understood anew. */
  | "reinterpreted"
  /** The picture was put back; the understanding was not touched. */
  | "picture"
  /** The platform still has the post but hands over no file; nothing to redo. */
  | "kept"
  /**
   * The platform no longer shows the post to the Brain: deleted, made private, or behind a wall for
   * servers. Which one cannot be told from outside, so the record says only that. The understanding
   * (if any) was kept as it was.
   */
  | "unreachable"
  /** Tried again and it did not work; an earlier understanding was kept. Retried next week. */
  | "failed"
  /** Not checked this week: the weekly cap on reinterpretations was reached. */
  | "deferred";

export type HealthRecord = { checkedAt: string; outcome: HealthOutcome; note: string | null };

/** Social platforms whose failed references count as videos even before their type is known. */
const VIDEO_PLATFORMS = ["instagram", "tiktok", "youtube"];
/** Platforms that never hand a file to a serverless host (yt-dlp only), so asking weekly is moot. */
const NO_FILE_PLATFORMS = new Set(["youtube"]);
/** A reference checked less than this long ago waits for the next week. */
export const RECHECK_DAYS = 6;

export type CheckBudget = {
  /** May this check start a full pipeline run? "time": not in this pass, come back; "cap": not this week. */
  mayReinterpret: "yes" | "time" | "cap";
};

export type CheckResult = { outcome: HealthOutcome; note: string | null; reinterpreted: boolean } | { outcome: "later" };

/** Checks one video and repairs what can be repaired. Works on the row's own account. */
export async function checkVideo(ref: Reference, budget: CheckBudget): Promise<CheckResult> {
  const storage = getStorage();
  const exists = async (key: string) => (storage.locate ? (await storage.locate(key)) !== null : (await storage.get(key)) !== null);
  const pictureKey = storedPictureKey(ref.thumbnailUrl);
  const state: VideoState = {
    status: stuck(ref) ? "failed" : ref.status,
    hasUnderstanding: hasUnderstanding(ref),
    hasSource: Boolean(ref.originalUrl),
    noFilePlatform: NO_FILE_PLATFORMS.has(ref.sourcePlatform),
    hadMedia: Boolean(ref.mediaKey),
    mediaOk: ref.mediaKey ? await exists(ref.mediaKey) : false,
    pictureOk: pictureKey ? await exists(pictureKey) : false,
  };

  let resolved: ConnectorResult | null = null;
  let action = planCheck(state);
  if (action.do === "resolve") {
    resolved = await resolveUrl(ref.originalUrl!).catch(() => null);
    // A post that is there shows its picture or its file. A caption alone is not proof: a login
    // wall carries one too, and understanding that would be understanding the wall.
    state.source = { answers: Boolean(resolved && (resolved.mediaUrl || resolved.thumbnailUrl)), hasFile: Boolean(resolved?.mediaUrl) };
    action = planCheck(state);
  }
  const sourceNote = resolved?.warnings?.length ? resolved.warnings.join("; ").slice(0, 300) : null;

  switch (action.do) {
    case "healthy":
      return done("healthy");
    case "kept":
      await forgetDeadMedia(ref, state);
      return done("kept", sourceNote);
    case "restore":
      await forgetDeadMedia(ref, state);
      await markUnderstood(ref.id);
      return done("kept", "The platform no longer hands over the video; the earlier understanding was kept");
    case "gone":
      await forgetDeadMedia(ref, state);
      if (state.hasUnderstanding && state.status !== "understood") await markUnderstood(ref.id);
      return done("unreachable", ref.originalUrl ? sourceNote ?? "The platform no longer shows this post" : "The uploaded file is no longer in storage");
    case "picture": {
      await forgetDeadMedia(ref, state);
      const ok = await putPictureBack(ref, resolved, state.mediaOk);
      return ok ? done("picture") : done(state.hasSource ? "unreachable" : "kept", "No picture could be recovered");
    }
    case "reinterpret": {
      if (budget.mayReinterpret === "time") return { outcome: "later" };
      if (budget.mayReinterpret === "cap") return done("deferred", "Weekly limit on reinterpretations reached");
      return reinterpret(ref, state, action.safe);
    }
    case "resolve":
      throw new Error("planCheck asked to resolve twice");
  }
}

function done(outcome: HealthOutcome, note: string | null = null): CheckResult {
  return { outcome, note, reinterpreted: false };
}

/** Columns that make up an understanding, put back when a new run would have made it worse. */
const KEEP = [
  "title",
  "brand",
  "sourcePlatform",
  "mediaType",
  "canonicalUrl",
  "metadata",
  "content",
  "ai",
  "subjects",
  "formats",
  "tags",
  "principles",
  "concepts",
  "searchText",
  "embeddingContent",
  "embeddingVisual",
  "embeddingStrategic",
  "embeddingExecution",
  "processedAt",
] as const satisfies readonly (keyof Reference)[];

async function reinterpret(ref: Reference, state: VideoState, safe: boolean): Promise<CheckResult> {
  // Pointers to objects storage lost would stop the pipeline from fetching them again.
  const clear: Partial<Reference> = {};
  if (state.hadMedia && !state.mediaOk) Object.assign(clear, { mediaKey: null, mediaMime: null, mediaBytes: null });
  if (!state.pictureOk) clear.thumbnailUrl = null;
  if (Object.keys(clear).length) await db.update(references).set(clear).where(eq(references.id, ref.id));

  const after = await processReference(ref.id);
  const watched = after.status === "understood" && Boolean(after.mediaMime?.startsWith("video/") || after.mediaMime?.startsWith("audio/"));
  if (after.status === "understood" && (watched || !safe)) return { outcome: "reinterpreted", note: null, reinterpreted: true };
  if (!safe) return { outcome: "failed", note: (after.error ?? "Not understood").slice(0, 300), reinterpreted: true };

  // Roll back to the understanding it had. A picture the run stored is kept if the old one was lost;
  // a file it stored is not, so next week tries the whole video again rather than calling it healthy.
  const restore: Partial<Reference> = {};
  for (const k of KEEP) (restore as Record<string, unknown>)[k] = ref[k];
  await db
    .update(references)
    .set({
      ...restore,
      thumbnailUrl: state.pictureOk ? ref.thumbnailUrl : (after.thumbnailUrl ?? null),
      mediaKey: state.mediaOk ? ref.mediaKey : null,
      mediaMime: state.mediaOk ? ref.mediaMime : null,
      mediaBytes: state.mediaOk ? ref.mediaBytes : null,
      status: "understood",
      error: null,
      processingStep: null,
      updatedAt: new Date(),
    })
    .where(eq(references.id, ref.id));
  await rebuildRelations(ref.id).catch(() => null);
  const why = after.status === "understood" ? "The video could not be watched again" : (after.error ?? "Not understood");
  return { outcome: "failed", note: `${why.slice(0, 250)}; the earlier understanding was kept`, reinterpreted: true };
}

/** A media key whose object is gone only promises a player that will not play. */
async function forgetDeadMedia(ref: Reference, state: VideoState) {
  if (state.hadMedia && !state.mediaOk) await db.update(references).set({ mediaKey: null, mediaMime: null, mediaBytes: null }).where(eq(references.id, ref.id));
}

async function markUnderstood(id: string) {
  await db.update(references).set({ status: "understood", error: null, processingStep: null, updatedAt: new Date() }).where(eq(references.id, id));
}

/** The post's own picture from the platform, else a frame of the stored video. Never a stand-in. */
async function putPictureBack(ref: Reference, resolved: ConnectorResult | null, mediaOk: boolean): Promise<boolean> {
  const storage = getStorage();
  let image: { data: Buffer; mime: string } | null = null;
  if (resolved?.thumbnailUrl) {
    const got = await downloadFile(resolved.thumbnailUrl, 5 * 1024 * 1024).catch(() => null);
    if (got?.mime.startsWith("image/")) image = got;
  }
  if (!image && mediaOk && ref.mediaKey && ref.mediaMime?.startsWith("video/")) {
    const media = await storage.get(ref.mediaKey);
    if (media) {
      const frame = await withTempFile(media.data, extensionFor(media.mime), async (file) => {
        const probe = await probeMedia(file);
        return (await extractFrames(file, probe.durationSeconds, 1))[0] ?? null;
      }).catch(() => null);
      if (frame) image = { data: frame, mime: "image/jpeg" };
    }
  }
  if (!image) return false;
  const stored = await storage.put(`references/${ref.id}/thumbnail.${extensionFor(image.mime)}`, image.data, image.mime);
  const metadata = resolved?.thumbnailUrl ? { ...ref.metadata, sourceThumbnailUrl: resolved.thumbnailUrl } : ref.metadata;
  await db.update(references).set({ thumbnailUrl: stored.url, metadata, updatedAt: new Date() }).where(eq(references.id, ref.id));
  return true;
}

function hasUnderstanding(ref: Reference): boolean {
  return Boolean(ref.ai?.summary) && ref.embeddingContent != null;
}

function stuck(ref: Reference): boolean {
  return (ref.status === "processing" || ref.status === "queued") && Date.now() - new Date(ref.updatedAt).getTime() > STUCK_AFTER_MS;
}

/** The storage key behind a picture we serve ourselves (/api/media/<key>), or null for an outside URL. */
export function storedPictureKey(url: string | null): string | null {
  if (!url) return null;
  const prefix = mediaPath("");
  const i = url.indexOf(prefix);
  return i >= 0 ? url.slice(i + prefix.length) || null : null;
}

async function record(id: string, result: { outcome: HealthOutcome; note: string | null }) {
  const health: HealthRecord = { checkedAt: new Date().toISOString(), outcome: result.outcome, note: result.note };
  await db.execute(sql`UPDATE "references" SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('health', ${JSON.stringify(health)}::jsonb) WHERE id = ${id}`);
}

/** Videos due a check, the owner's library first, then failures, newest first. */
async function due(limit: number, skip: string[]): Promise<Reference[]> {
  const owner = await ownerId();
  const conds = [
    or(eq(references.mediaType, "video"), and(ne(references.status, "understood"), inArray(references.sourcePlatform, VIDEO_PLATFORMS))),
    // Not being understood right now (a run left hanging past the stuck mark counts as failed).
    or(inArray(references.status, ["understood", "failed"]), sql`${references.updatedAt} < now() - make_interval(secs => ${STUCK_AFTER_MS / 1000})`),
    sql`coalesce((${references.metadata}->'health'->>'checkedAt')::timestamptz, 'epoch'::timestamptz) < now() - make_interval(days => ${RECHECK_DAYS})`,
  ];
  if (skip.length) conds.push(sql`${references.id} NOT IN (${sql.join(skip.map((s) => sql`${s}`), sql`, `)})`);
  return db
    .select()
    .from(references)
    .where(and(...conds))
    .orderBy(sql`coalesce(${references.userId} = ${owner}, false) DESC`, sql`(${references.status} <> 'understood') DESC`, desc(references.createdAt))
    .limit(limit);
}

export type SweepOptions = {
  /** Stop picking up new checks after this long. */
  budgetMs: number;
  /** Start a full pipeline run only this early in the pass, so it can finish within the function. */
  reinterpretWithinMs: number;
  /** Reinterpretations left this week (each one is a model call). */
  reinterpretLeft: number;
};

export type SweepResult = { checked: number; reinterpreted: number; outcomes: Partial<Record<HealthOutcome, number>>; more: boolean };

/** One pass: checks due videos until the time budget runs out. `more` says whether some are left. */
export async function sweepVideos(opts: SweepOptions): Promise<SweepResult> {
  const start = Date.now();
  const result: SweepResult = { checked: 0, reinterpreted: 0, outcomes: {}, more: false };
  const skip: string[] = [];
  for (;;) {
    const batch = await due(5, skip);
    if (!batch.length) return result;
    for (const ref of batch) {
      const elapsed = Date.now() - start;
      if (elapsed > opts.budgetMs) return { ...result, more: true };
      const mayReinterpret = result.reinterpreted >= opts.reinterpretLeft ? "cap" : elapsed > opts.reinterpretWithinMs ? "time" : "yes";
      let checked: CheckResult;
      try {
        checked = await checkVideo(ref, { mayReinterpret });
      } catch (err) {
        checked = { outcome: "failed", note: (err instanceof Error ? err.message : String(err)).slice(0, 300), reinterpreted: false };
      }
      // A full run must wait for a fresh pass with time to finish it.
      if (checked.outcome === "later") return { ...result, more: true };
      await record(ref.id, checked);
      skip.push(ref.id);
      result.checked++;
      if (checked.reinterpreted) result.reinterpreted++;
      result.outcomes[checked.outcome] = (result.outcomes[checked.outcome] ?? 0) + 1;
    }
  }
}

export type HealthReport = {
  /** Every library, last check within the week, counted by outcome. */
  totals: Partial<Record<HealthOutcome, number>>;
  /** Videos never checked or due again. */
  due: number;
  /** The owner's own videos that did not come back healthy, for the owner to see. */
  owner: { id: string; title: string | null; url: string | null; outcome: HealthOutcome; note: string | null; checkedAt: string }[];
};

/** What the last week of checks found. Counts span every library; titles only the owner's. */
export async function healthReport(): Promise<HealthReport> {
  const owner = await ownerId();
  const totals = await db.execute<{ outcome: HealthOutcome; count: number }>(sql`
    SELECT metadata->'health'->>'outcome' AS outcome, count(*)::int AS count FROM "references"
    WHERE metadata ? 'health' AND (metadata->'health'->>'checkedAt')::timestamptz > now() - make_interval(days => ${RECHECK_DAYS + 1})
    GROUP BY 1`);
  const pending = await db.execute<{ count: number }>(sql`
    SELECT count(*)::int AS count FROM "references"
    WHERE (media_type = 'video' OR (status <> 'understood' AND source_platform IN ('instagram','tiktok','youtube')))
      AND coalesce((metadata->'health'->>'checkedAt')::timestamptz, 'epoch'::timestamptz) < now() - make_interval(days => ${RECHECK_DAYS})`);
  const mine = owner
    ? await db.execute<{ id: string; title: string | null; url: string | null; outcome: HealthOutcome; note: string | null; checked_at: string }>(sql`
        SELECT id, title, coalesce(canonical_url, original_url) AS url, metadata->'health'->>'outcome' AS outcome,
               metadata->'health'->>'note' AS note, metadata->'health'->>'checkedAt' AS checked_at
        FROM "references"
        WHERE user_id = ${owner} AND metadata ? 'health' AND metadata->'health'->>'outcome' NOT IN ('healthy', 'kept')
          AND (metadata->'health'->>'checkedAt')::timestamptz > now() - make_interval(days => ${RECHECK_DAYS + 1})
        ORDER BY checked_at DESC LIMIT 200`)
    : { rows: [] };
  return {
    totals: Object.fromEntries(totals.rows.map((r) => [r.outcome, r.count])),
    due: pending.rows[0]?.count ?? 0,
    owner: mine.rows.map((r) => ({ id: r.id, title: r.title, url: r.url, outcome: r.outcome, note: r.note, checkedAt: r.checked_at })),
  };
}
