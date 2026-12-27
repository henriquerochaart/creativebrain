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
 * it). References of any kind that failed because storage refused a write are simply run again.
 *
 * Storage that does not answer (a suspended Blob store) is never read as a lost file: nothing is
 * cleared on its word, and the pipeline itself goes on without storage (ingest.ts `keep`). Each check is recorded in `metadata.health`, which is also what keeps a reference from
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

/** `spent`: the check ran the pipeline, i.e. cost model calls; the weekly cap counts these. */
export type HealthRecord = { checkedAt: string; outcome: HealthOutcome; note: string | null; spent?: boolean };

/** Social platforms whose failed references count as videos even before their type is known. */
const VIDEO_PLATFORMS = ["instagram", "tiktok", "youtube"];
/** Platforms that never hand a file to a serverless host (yt-dlp only), so asking weekly is moot. */
const NO_FILE_PLATFORMS = new Set(["youtube"]);
/** Errors that were storage's, not the material's. */
const STORAGE_FAILURE = /store has been suspended|storage unavailable/i;
/** A reference checked less than this long ago waits for the next week. */
export const RECHECK_DAYS = 6;

export type CheckBudget = {
  /** May this check start a full pipeline run? "time": not in this pass, come back; "cap": not this week. */
  mayReinterpret: "yes" | "time" | "cap";
};

/** "later": not checked, still due. `stop`: the model is out of quota or overloaded, so is every check after it today. */
export type CheckResult = { outcome: HealthOutcome; note: string | null; reinterpreted: boolean } | { outcome: "later"; stop?: string };

/** A model error that says "not now" (quota, overload) rather than anything about the video. */
export function modelUnavailable(error: string | null | undefined): boolean {
  return /RESOURCE_EXHAUSTED|"code":\s*(429|503)|\bUNAVAILABLE\b|high demand|exceeded your current quota|rate limit/i.test(error ?? "");
}

/** Checks one video and repairs what can be repaired. Works on the row's own account. */
export async function checkVideo(ref: Reference, budget: CheckBudget): Promise<CheckResult> {
  const pictureKey = storedPictureKey(ref.thumbnailUrl);
  // "missing" only when storage says so. A store that does not answer (suspended, down) is not
  // evidence of a lost file, and nothing is cleared on its word.
  const media = ref.mediaKey ? await stored(ref.mediaKey) : "missing";
  const picture = pictureKey ? await stored(pictureKey) : "missing";
  const state: VideoState = {
    status: stuck(ref) ? "failed" : ref.status,
    hasUnderstanding: hasUnderstanding(ref),
    hasSource: Boolean(ref.originalUrl),
    noFilePlatform: NO_FILE_PLATFORMS.has(ref.sourcePlatform),
    hadMedia: Boolean(ref.mediaKey),
    mediaOk: media !== "missing",
    pictureOk: picture !== "missing",
  };
  const lost = { media: ref.mediaKey !== null && media === "missing", picture: pictureKey !== null && picture === "missing" };

  let resolved: ConnectorResult | null = null;
  // Failed because storage refused a write (the Blob store suspended): the material was never the
  // problem, so run it again as it is, whatever kind of reference it is.
  let action = state.status !== "understood" && STORAGE_FAILURE.test(ref.error ?? "") ? ({ do: "reinterpret", safe: state.hasUnderstanding } as const) : planCheck(state);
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
      return media === "unknown" || picture === "unknown" ? done("kept", "Storage did not answer; checked again next week") : done("healthy");
    case "kept":
      await forgetDeadMedia(ref, lost.media);
      return done("kept", sourceNote);
    case "restore":
      await forgetDeadMedia(ref, lost.media);
      await markUnderstood(ref.id);
      return done("kept", "The platform no longer hands over the video; the earlier understanding was kept");
    case "gone":
      await forgetDeadMedia(ref, lost.media);
      if (state.hasUnderstanding && state.status !== "understood") await markUnderstood(ref.id);
      return done("unreachable", ref.originalUrl ? sourceNote ?? "The platform no longer shows this post" : "The uploaded file is no longer in storage");
    case "picture": {
      await forgetDeadMedia(ref, lost.media);
      const ok = await putPictureBack(ref, resolved, state.mediaOk);
      return ok ? done("picture") : done(state.hasSource ? "unreachable" : "kept", "No picture could be recovered");
    }
    case "reinterpret": {
      if (budget.mayReinterpret === "time") return { outcome: "later" };
      if (budget.mayReinterpret === "cap") return done("deferred", "Weekly limit on reinterpretations reached");
      return reinterpret(ref, state, lost, action.safe);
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

async function reinterpret(ref: Reference, state: VideoState, lost: { media: boolean; picture: boolean }, safe: boolean): Promise<CheckResult> {
  // Pointers to objects storage confirmed lost would stop the pipeline from fetching them again.
  // Anything else stays: an outside picture address is replaced only by a newer one.
  const clear: Partial<Reference> = {};
  if (lost.media) Object.assign(clear, { mediaKey: null, mediaMime: null, mediaBytes: null });
  if (lost.picture) clear.thumbnailUrl = null;
  if (Object.keys(clear).length) await db.update(references).set(clear).where(eq(references.id, ref.id));

  const after = await processReference(ref.id);
  const unavailable = after.status !== "understood" && modelUnavailable(after.error);
  // Watched: the model saw frames or heard the audio, whether or not storage kept the file.
  const seen = (after.metadata as { frames?: number }).frames ?? 0;
  const watched = after.status === "understood" && (seen > 0 || Boolean(after.content.transcript));
  if (after.status === "understood" && (watched || !safe)) return { outcome: "reinterpreted", note: null, reinterpreted: true };
  if (!safe) return unavailable ? { outcome: "later", stop: (after.error ?? "").slice(0, 200) } : { outcome: "failed", note: (after.error ?? "Not understood").slice(0, 300), reinterpreted: true };

  // Roll back to the understanding it had. A picture the run got is kept (it is the post's current
  // one); a file it stored is not, so next week tries the whole video again rather than calling it
  // healthy.
  const restore: Partial<Reference> = {};
  for (const k of KEEP) (restore as Record<string, unknown>)[k] = ref[k];
  await db
    .update(references)
    .set({
      ...restore,
      thumbnailUrl: after.thumbnailUrl ?? (lost.picture ? null : ref.thumbnailUrl),
      mediaKey: lost.media ? null : ref.mediaKey,
      mediaMime: lost.media ? null : ref.mediaMime,
      mediaBytes: lost.media ? null : ref.mediaBytes,
      status: "understood",
      error: null,
      processingStep: null,
      updatedAt: new Date(),
    })
    .where(eq(references.id, ref.id));
  await rebuildRelations(ref.id).catch(() => null);
  // Out of quota or overloaded: nothing was learnt about the video, so it stays due.
  if (unavailable) return { outcome: "later", stop: (after.error ?? "").slice(0, 200) };
  // The run's own warnings say why (a refused download, a size limit); the rollback drops them from the row.
  const warnings = ((after.metadata as { warnings?: string[] }).warnings ?? []).filter((w) => !/^Storage unavailable/.test(w)).slice(0, 3);
  const why = after.status === "understood" ? `The video could not be watched again${warnings.length ? ` (${warnings.join(" · ")})` : ""}` : (after.error ?? "Not understood");
  return { outcome: "failed", note: `${why.slice(0, 450)}; the earlier understanding was kept`, reinterpreted: true };
}

/** A media key whose object storage confirmed gone only promises a player that will not play. */
async function forgetDeadMedia(ref: Reference, lost: boolean) {
  if (lost) await db.update(references).set({ mediaKey: null, mediaMime: null, mediaBytes: null }).where(eq(references.id, ref.id));
}

/** Whether storage holds a key: "missing" only on its word; "unknown" when it does not answer. */
async function stored(key: string): Promise<"yes" | "missing" | "unknown"> {
  const storage = getStorage();
  try {
    const found = storage.locate ? (await storage.locate(key)) !== null : (await storage.get(key)) !== null;
    return found ? "yes" : "missing";
  } catch (err) {
    console.warn(`[health] storage did not answer for ${key}:`, err instanceof Error ? err.message : err);
    return "unknown";
  }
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
  const metadata = resolved?.thumbnailUrl ? { ...ref.metadata, sourceThumbnailUrl: resolved.thumbnailUrl } : ref.metadata;
  let url: string;
  try {
    url = (await storage.put(`references/${ref.id}/thumbnail.${extensionFor(image.mime)}`, image.data, image.mime)).url;
  } catch (err) {
    // Storage down: the platform's current address (good for weeks); next week stores it for good.
    if (!resolved?.thumbnailUrl) throw err;
    url = resolved.thumbnailUrl;
  }
  await db.update(references).set({ thumbnailUrl: url, metadata, updatedAt: new Date() }).where(eq(references.id, ref.id));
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

async function record(id: string, result: { outcome: HealthOutcome; note: string | null; reinterpreted: boolean }) {
  const health: HealthRecord = { checkedAt: new Date().toISOString(), outcome: result.outcome, note: result.note, ...(result.reinterpreted ? { spent: true } : {}) };
  await db.execute(sql`UPDATE "references" SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('health', ${JSON.stringify(health)}::jsonb) WHERE id = ${id}`);
}

/** Videos due a check, the owner's library first, then failures, newest first. */
async function due(limit: number, skip: string[]): Promise<Reference[]> {
  const owner = await ownerId();
  const conds = [
    or(
      eq(references.mediaType, "video"),
      and(ne(references.status, "understood"), inArray(references.sourcePlatform, VIDEO_PLATFORMS)),
      and(eq(references.status, "failed"), sql`${references.error} ~* 'store has been suspended|storage unavailable'`),
    ),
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

/** `stopped`: "model" when Gemini (or another provider) was out of quota or overloaded. */
export type SweepResult = { checked: number; reinterpreted: number; outcomes: Partial<Record<HealthOutcome, number>>; more: boolean; stopped?: "model" };

/**
 * Videos checked at once in a pass. One: Gemini's free tier allows 5 model requests a minute, and a
 * video can take two (transcript and understanding).
 */
const CONCURRENCY = 1;

/** One pass: checks due videos until the time budget runs out. `more` says whether some are left. */
export async function sweepVideos(opts: SweepOptions): Promise<SweepResult> {
  const start = Date.now();
  const result: SweepResult = { checked: 0, reinterpreted: 0, outcomes: {}, more: false };
  const skip: string[] = [];
  for (;;) {
    const elapsed = Date.now() - start;
    if (elapsed > opts.budgetMs) return { ...result, more: true };
    // Never more checks at once than model calls left, so the batch cannot overshoot the cap.
    const left = opts.reinterpretLeft - result.reinterpreted;
    const batch = await due(left > 0 ? Math.min(CONCURRENCY, left) : CONCURRENCY, skip);
    if (!batch.length) return result;
    const mayReinterpret = left <= 0 ? "cap" : elapsed > opts.reinterpretWithinMs ? "time" : "yes";
    const checks = await Promise.all(
      batch.map(async (ref): Promise<CheckResult> => {
        try {
          return await checkVideo(ref, { mayReinterpret });
        } catch (err) {
          return { outcome: "failed", note: (err instanceof Error ? err.message : String(err)).slice(0, 300), reinterpreted: false };
        }
      }),
    );
    let later = false;
    for (const [i, checked] of checks.entries()) {
      // A full run must wait for a fresh pass with time to finish it; a model out of quota, for tomorrow.
      if (checked.outcome === "later") {
        if (checked.stop) {
          console.warn(`[health] model unavailable, stopping until the next run: ${checked.stop}`);
          return { ...result, more: false, stopped: "model" };
        }
        later = true;
        continue;
      }
      await record(batch[i].id, checked);
      skip.push(batch[i].id);
      result.checked++;
      if (checked.reinterpreted) result.reinterpreted++;
      result.outcomes[checked.outcome] = (result.outcomes[checked.outcome] ?? 0) + 1;
    }
    if (later) return { ...result, more: true };
  }
}

/** Pipeline runs the checks spent in the last `hours`, across every library. */
export async function spentWithin(hours: number): Promise<number> {
  const rows = await db.execute<{ count: number }>(sql`
    SELECT count(*)::int AS count FROM "references"
    WHERE metadata->'health'->>'spent' = 'true' AND (metadata->'health'->>'checkedAt')::timestamptz > now() - make_interval(hours => ${hours})`);
  return rows.rows[0]?.count ?? 0;
}

export const spentThisWeek = () => spentWithin(24 * 7);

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
    WHERE (media_type = 'video' OR (status <> 'understood' AND source_platform IN ('instagram','tiktok','youtube'))
           OR (status = 'failed' AND error ~* 'store has been suspended|storage unavailable'))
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
