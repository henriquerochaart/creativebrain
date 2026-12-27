/** Data access used by both the API routes and the server components. */
import { useQuota } from "./limits";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "./db/client";
import { collectionItems, collections, referenceRelations, references, type Reference } from "./db/schema";
import { detectPlatform, isProbablyUrl, normalizeUrl } from "./connectors";
import { enqueueIngest } from "./queue";
import { extensionFor, getStorage } from "./storage";
import { AREAS, SIMILARITY_KINDS, slugify, type SimilarityKind } from "./taxonomy";
import { nearest } from "./pipeline/relate";
import { mapRow } from "./search";
import { userId } from "./tenant";
import { storageKeysOf } from "./storage-keys";

export type PublicReference = Omit<Reference, "embeddingContent" | "embeddingVisual" | "embeddingStrategic" | "embeddingExecution" | "searchText" | "fts">;

export { LIST_COLUMNS, LIST_SQL } from "./db/columns";
import { LIST_COLUMNS } from "./db/columns";

/** A reference still `processing` after this long is stuck (a function killed mid-run), not working. */
export const STUCK_AFTER_MS = 20 * 60_000;

export function toPublic(r: Reference | PublicReference): PublicReference {
  const { embeddingContent: _a, embeddingVisual: _b, embeddingStrategic: _c, embeddingExecution: _d, searchText: _e, fts: _f, ...rest } = r as Reference;
  return rest;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(id: string): boolean {
  return UUID_RE.test(id);
}

/** A reference in the signed-in account's library, or null (also for someone else's). */
export async function getReference(id: string): Promise<Reference | null> {
  if (!isUuid(id)) return null;
  const [row] = await db.select().from(references).where(and(eq(references.id, id), eq(references.userId, await userId())));
  return row ?? null;
}

export async function listReferences(opts: { status?: string; limit?: number; offset?: number; saved?: boolean; area?: string; done?: boolean } = {}) {
  const conds = [eq(references.userId, await userId())];
  if (opts.status) conds.push(eq(references.status, opts.status));
  if (opts.saved !== undefined) conds.push(eq(references.saved, opts.saved));
  if (opts.area) conds.push(sql`${opts.area} = ANY(${references.areas})`);
  if (opts.done !== undefined) conds.push(opts.done ? sql`${references.doneAt} IS NOT NULL` : sql`${references.doneAt} IS NULL`);
  return db
    .select(LIST_COLUMNS)
    .from(references)
    .where(and(...conds))
    // Done ones newest-done first; everything else newest first.
    .orderBy(...(opts.done ? [desc(references.doneAt)] : []), desc(references.createdAt))
    .limit(opts.limit ?? 60)
    .offset(opts.offset ?? 0);
}

/** Why a reference is waiting for an agent's understanding. */
export type PendingReason = "failed" | "not_watched" | "offline";

/**
 * The caller's references an agent could understand: failed ones, and videos the Brain never watched
 * (understood from the caption, or the weekly check could not get the file again). Failed first.
 */
export async function pendingUnderstanding(limit = 20) {
  const notWatched = sql`(${references.mediaType} = 'video' AND ${references.status} = 'understood'
    AND coalesce((${references.metadata}->>'frames')::int, 0) = 0 AND coalesce(${references.content}->>'transcript', '') = '')`;
  const offline = sql`(${references.metadata}->'health'->>'outcome' IN ('failed', 'unreachable'))`;
  const rows = await db
    .select({
      id: references.id,
      url: references.originalUrl,
      platform: references.sourcePlatform,
      mediaType: references.mediaType,
      title: references.title,
      status: references.status,
      error: references.error,
      caption: sql<string | null>`${references.content}->>'description'`,
      notWatched: sql<boolean>`${notWatched}`,
      offline: sql<boolean>`${offline}`,
    })
    .from(references)
    .where(and(eq(references.userId, await userId()), sql`(${references.status} = 'failed' OR ${notWatched} OR ${offline})`))
    .orderBy(sql`(${references.status} = 'failed') DESC`, desc(references.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));
  return rows.map(({ notWatched: nw, offline: off, error, caption, ...r }) => ({
    ...r,
    why: (r.status === "failed" ? "failed" : nw ? "not_watched" : "offline") as PendingReason,
    error: error?.slice(0, 200) ?? null,
    caption: caption?.slice(0, 600) ?? null,
  }));
}

export async function findByUrl(url: string): Promise<Reference | null> {
  const [row] = await db
    .select()
    .from(references)
    .where(and(eq(references.userId, await userId()), sql`(${references.originalUrl} = ${url} OR ${references.canonicalUrl} = ${url})`))
    .limit(1);
  return row ?? null;
}

/**
 * Capture from the big input: a URL becomes a reference to resolve; free text becomes a "text" reference
 * (an idea, a piece of copy, a note) that still gets understood and embedded.
 */
/** `defer`: the caller runs the pipeline itself (with an agent's understanding), so nothing is queued. */
export async function captureInput(input: string, opts: { note?: string; collectionId?: string; defer?: boolean } = {}) {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Empty input");
  const uid = await userId();
  let inserted: Reference;
  if (isProbablyUrl(trimmed)) {
    const url = normalizeUrl(trimmed);
    const existing = await findByUrl(url);
    if (existing) return { reference: existing, duplicate: true as const };
    await useQuota("capture");
    const platform = detectPlatform(url);
    const mediaType = platform === "pdf" ? "pdf" : platform === "image" ? "image" : platform === "video" || platform === "youtube" || platform === "tiktok" ? "video" : "website";
    [inserted] = await db
      .insert(references)
      .values({ userId: uid, originalUrl: url, sourcePlatform: platform, mediaType, title: url, userNote: opts.note ?? null, status: "queued" })
      .returning();
  } else {
    await useQuota("capture");
    [inserted] = await db
      .insert(references)
      .values({
        userId: uid,
        sourcePlatform: "text",
        mediaType: "text",
        title: trimmed.split("\n")[0].slice(0, 120),
        content: { pageText: trimmed, userNote: opts.note ?? null },
        userNote: opts.note ?? null,
        metadata: { title: trimmed.split("\n")[0].slice(0, 120) },
        status: "queued",
      })
      .returning();
  }
  if (opts.collectionId) await addToCollection(opts.collectionId, inserted.id);
  if (!opts.defer) await enqueueIngest(inserted.id);
  return { reference: inserted, duplicate: false as const };
}

export async function captureUpload(file: { name: string; mime: string; data: Buffer }, opts: { note?: string; collectionId?: string } = {}) {
  const mime = file.mime || "application/octet-stream";
  const mediaType = mime.startsWith("video/") ? "video" : mime.startsWith("image/") ? "image" : mime === "application/pdf" ? "pdf" : mime.startsWith("audio/") ? "audio" : mime.startsWith("text/") ? "text" : "other";
  if (mediaType === "other") throw new Error(`Unsupported file type: ${mime}`);
  await useQuota("capture");
  const platform = mediaType === "audio" ? "other" : mediaType === "text" ? "text" : mediaType;
  const [inserted] = await db
    .insert(references)
    .values({
      userId: await userId(),
      sourcePlatform: platform,
      mediaType,
      title: file.name,
      metadata: { title: file.name, fileName: file.name },
      mediaMime: mime,
      mediaBytes: file.data.length,
      userNote: opts.note ?? null,
      status: "queued",
    })
    .returning();
  const stored = await getStorage().put(`references/${inserted.id}/media.${extensionFor(mime)}`, file.data, mime);
  const [updated] = await db
    .update(references)
    .set({ mediaKey: stored.key, thumbnailUrl: mediaType === "image" ? stored.url : null })
    .where(eq(references.id, inserted.id))
    .returning();
  if (opts.collectionId) await addToCollection(opts.collectionId, inserted.id);
  await enqueueIngest(inserted.id);
  return updated;
}

export async function reprocessReference(id: string) {
  const ref = await getReference(id);
  if (!ref) throw new Error("Not found");
  // Already being understood (and not stuck): a second run would only spend the model twice.
  if (ref.status === "processing" && Date.now() - new Date(ref.updatedAt).getTime() < STUCK_AFTER_MS) return { queued: false as const };
  await useQuota("capture");
  const rows = await db.update(references).set({ status: "queued", error: null, processingStep: null, updatedAt: new Date() }).where(and(eq(references.id, id), eq(references.userId, await userId()))).returning({ id: references.id });
  if (!rows.length) throw new Error("Not found");
  return enqueueIngest(id);
}

export async function updateReference(id: string, patch: { saved?: boolean; userNote?: string | null; title?: string; tags?: string[]; subjects?: string[]; formats?: string[]; principles?: string[]; areas?: string[]; done?: boolean }) {
  const { done, areas, ...rest } = patch;
  const [row] = await db
    .update(references)
    .set({
      ...rest,
      ...(done === undefined ? {} : { doneAt: done ? new Date() : null }),
      // Chosen by hand: a new reading by the model keeps them.
      ...(areas === undefined ? {} : { areas: AREAS.filter((a) => areas.includes(a)), metadata: sql`${references.metadata} || '{"areasByHand": true}'::jsonb` }),
      updatedAt: new Date(),
    })
    .where(and(eq(references.id, id), eq(references.userId, await userId())))
    .returning();
  return row ?? null;
}

export async function deleteReference(id: string) {
  const ref = await getReference(id);
  if (!ref) return false;
  await db.delete(references).where(and(eq(references.id, id), eq(references.userId, ref.userId!)));
  const storage = getStorage();
  for (const key of storageKeysOf(ref)) await storage.delete(key).catch(() => undefined);
  return true;
}

export type SimilarSet = Record<SimilarityKind, { reference: PublicReference; score: number }[]>;

/** Similar references in four dimensions: visual, conceptual, strategic, execution. */
export async function similarReferences(id: string, perKind = 6): Promise<SimilarSet> {
  const out = {} as SimilarSet;
  const ids = new Set<string>();
  const raw: Record<string, { id: string; score: number }[]> = {};
  for (const kind of SIMILARITY_KINDS) {
    raw[kind] = await nearest(id, kind, perKind);
    raw[kind].forEach((r) => ids.add(r.id));
  }
  const rows = ids.size ? await db.select(LIST_COLUMNS).from(references).where(and(inArray(references.id, [...ids]), eq(references.userId, await userId()))) : [];
  const byId = new Map(rows.map((r) => [r.id, toPublic(r)]));
  for (const kind of SIMILARITY_KINDS) {
    out[kind] = raw[kind].filter((r) => byId.has(r.id)).map((r) => ({ reference: byId.get(r.id)!, score: Math.round(r.score * 100) / 100 }));
  }
  return out;
}

/** Union of all similarity kinds, deduplicated and ranked by best score — used for the RELATED strip. */
export async function relatedReferences(id: string, limit = 8) {
  const sets = await similarReferences(id, limit);
  const best = new Map<string, { reference: PublicReference; score: number; kinds: SimilarityKind[] }>();
  for (const kind of SIMILARITY_KINDS) {
    for (const s of sets[kind]) {
      const cur = best.get(s.reference.id);
      if (!cur) best.set(s.reference.id, { reference: s.reference, score: s.score, kinds: [kind] });
      else {
        cur.kinds.push(kind);
        cur.score = Math.max(cur.score, s.score);
      }
    }
  }
  return [...best.values()].sort((a, b) => b.kinds.length - a.kinds.length || b.score - a.score).slice(0, limit);
}

// ---------- Collections ----------

export async function listCollections() {
  const uid = await userId();
  const rows = await db.execute<{ id: string; name: string; slug: string; emoji: string | null; description: string | null; position: number; auto: boolean; count: number; cover: string | null }>(sql`
    SELECT c.id, c.name, c.slug, c.emoji, c.description, c.position, c.auto,
      (SELECT count(*) FROM collection_items ci WHERE ci.collection_id = c.id)::int AS count,
      (SELECT r.thumbnail_url FROM collection_items ci JOIN "references" r ON r.id = ci.reference_id WHERE ci.collection_id = c.id AND r.thumbnail_url IS NOT NULL ORDER BY ci.added_at DESC LIMIT 1) AS cover
    FROM collections c WHERE c.user_id = ${uid} ORDER BY c.position, c.created_at`);
  return rows.rows;
}

export async function getCollection(idOrSlug: string) {
  const [row] = await db
    .select()
    .from(collections)
    .where(and(eq(collections.userId, await userId()), isUuid(idOrSlug) ? eq(collections.id, idOrSlug) : eq(collections.slug, idOrSlug)))
    .limit(1);
  return row ?? null;
}

export async function createCollection(input: { name: string; emoji?: string | null; description?: string | null }) {
  const base = slugify(input.name) || "collection";
  let slug = base;
  for (let i = 2; await getCollection(slug); i++) slug = `${base}-${i}`;
  const uid = await userId();
  const [{ max }] = await db.execute<{ max: number | null }>(sql`SELECT max(position) AS max FROM collections WHERE user_id = ${uid}`).then((r) => r.rows);
  const [row] = await db
    .insert(collections)
    .values({ userId: uid, name: input.name.trim(), slug, emoji: input.emoji ?? null, description: input.description ?? null, position: (max ?? 0) + 1 })
    .returning();
  return row;
}

export async function updateCollection(id: string, patch: { name?: string; emoji?: string | null; description?: string | null; position?: number }) {
  const [row] = await db.update(collections).set(patch).where(and(eq(collections.id, id), eq(collections.userId, await userId()))).returning();
  return row ?? null;
}

export async function deleteCollection(id: string) {
  const res = await db.delete(collections).where(and(eq(collections.id, id), eq(collections.userId, await userId()))).returning({ id: collections.id });
  return res.length > 0;
}

/** Links a reference to a collection only when both are the signed-in account's. */
export async function addToCollection(collectionId: string, referenceId: string) {
  const uid = await userId();
  await db.execute(sql`
    INSERT INTO collection_items (collection_id, reference_id)
    SELECT c.id, r.id FROM collections c, "references" r
    WHERE c.id = ${collectionId} AND r.id = ${referenceId} AND c.user_id = ${uid} AND r.user_id = ${uid}
    ON CONFLICT DO NOTHING`);
}

export async function removeFromCollection(collectionId: string, referenceId: string) {
  if (!(await getCollection(collectionId))) return;
  await db.delete(collectionItems).where(and(eq(collectionItems.collectionId, collectionId), eq(collectionItems.referenceId, referenceId)));
}

export async function collectionReferences(collectionId: string, limit = 200) {
  const rows = await db.execute<Record<string, unknown>>(sql`
    SELECT r.* FROM collection_items ci JOIN "references" r ON r.id = ci.reference_id
    WHERE ci.collection_id = ${collectionId} AND r.user_id = ${await userId()} ORDER BY ci.added_at DESC LIMIT ${limit}`);
  return rows.rows.map(mapRow);
}

export async function collectionsOfReference(referenceId: string) {
  return db
    .select({ id: collections.id, name: collections.name, slug: collections.slug, emoji: collections.emoji })
    .from(collectionItems)
    .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
    .where(and(eq(collectionItems.referenceId, referenceId), eq(collections.userId, await userId())));
}

// ---------- Aggregates: concepts, brands, principles, patterns ----------

export async function facetCounts(column: "tags" | "concepts" | "principles" | "subjects" | "formats", limit = 100) {
  const col = sql.raw(column);
  const rows = await db.execute<{ value: string; count: number }>(sql`
    SELECT v AS value, count(*)::int AS count FROM "references" r, unnest(r.${col}) v
    WHERE r.status = 'understood' AND r.user_id = ${await userId()} GROUP BY v ORDER BY count DESC, v LIMIT ${limit}`);
  return rows.rows;
}

export async function brandCounts(limit = 100) {
  const rows = await db.execute<{ value: string; count: number }>(sql`
    SELECT brand AS value, count(*)::int AS count FROM "references"
    WHERE status = 'understood' AND user_id = ${await userId()} AND brand IS NOT NULL AND brand <> '' GROUP BY brand ORDER BY count DESC, brand LIMIT ${limit}`);
  return rows.rows;
}

export async function platformCounts() {
  const rows = await db.execute<{ value: string; count: number }>(sql`
    SELECT source_platform AS value, count(*)::int AS count FROM "references" WHERE user_id = ${await userId()} GROUP BY source_platform ORDER BY count DESC`);
  return rows.rows;
}

/** Per area: how many references, and how many still to do (places to go, AI ideas to test). */
export async function areaCounts(): Promise<Record<string, { total: number; todo: number }>> {
  const rows = await db.execute<{ area: string; total: number; todo: number }>(sql`
    SELECT a AS area, count(*)::int AS total, count(*) FILTER (WHERE r.done_at IS NULL)::int AS todo
    FROM "references" r, unnest(r.areas) a WHERE r.user_id = ${await userId()} GROUP BY a`);
  return Object.fromEntries(rows.rows.map((r) => [r.area, { total: r.total, todo: r.todo }]));
}

/** How many references of each media type and each source platform: the library's quick filters. */
export async function kindCounts(): Promise<{ type: Record<string, number>; platform: Record<string, number> }> {
  const uid = await userId();
  const rows = await db.execute<{ kind: "type" | "platform"; value: string; count: number }>(sql`
    SELECT 'type' AS kind, media_type AS value, count(*)::int AS count FROM "references" WHERE user_id = ${uid} GROUP BY media_type
    UNION ALL
    SELECT 'platform' AS kind, source_platform AS value, count(*)::int AS count FROM "references" WHERE user_id = ${uid} GROUP BY source_platform`);
  const out = { type: {} as Record<string, number>, platform: {} as Record<string, number> };
  for (const r of rows.rows) out[r.kind][r.value] = r.count;
  return out;
}

/**
 * A function killed mid-run (a host timeout, a deploy) leaves its reference `processing` forever,
 * and its screen polling for it. Each step bumps updated_at; one untouched for STUCK_AFTER_MS is
 * marked failed, so Entrada offers to try again. Run where those references are looked at.
 */
export async function failStuck(): Promise<number> {
  const rows = await db
    .update(references)
    .set({ status: "failed", error: "Stopped before finishing. Try again.", processingStep: null, updatedAt: new Date() })
    .where(and(eq(references.userId, await userId()), eq(references.status, "processing"), sql`${references.updatedAt} < now() - make_interval(secs => ${STUCK_AFTER_MS / 1000})`))
    .returning({ id: references.id });
  return rows.length;
}

export async function statusCounts() {
  const rows = await db.execute<{ status: string; count: number }>(sql`SELECT status, count(*)::int AS count FROM "references" WHERE user_id = ${await userId()} GROUP BY status`);
  return Object.fromEntries(rows.rows.map((r) => [r.status, r.count])) as Record<string, number>;
}

export async function graphEdges(limit = 500) {
  return db
    .select({ sourceId: referenceRelations.sourceId, targetId: referenceRelations.targetId, kind: referenceRelations.kind, score: referenceRelations.score, createdAt: referenceRelations.createdAt })
    .from(referenceRelations)
    .innerJoin(references, eq(references.id, referenceRelations.sourceId))
    .where(eq(references.userId, await userId()))
    .orderBy(desc(referenceRelations.score))
    .limit(limit);
}
