import { sql, type SQL } from "drizzle-orm";
import { db } from "../db/client";
import type { Reference } from "../db/schema";
import { embedQuery, toVectorLiteral } from "../pipeline/embed";
import { rrf } from "./rrf";
import { AIConfigError } from "../ai/types";
import { userId } from "../tenant";
import { LIST_SQL } from "../db/columns";

export type SearchMode = "hybrid" | "keyword" | "semantic" | "visual" | "conceptual";

export type SearchFilters = {
  platform?: string;
  subject?: string;
  format?: string;
  principle?: string;
  tag?: string;
  brand?: string;
  collectionId?: string;
  status?: string;
  mediaType?: string;
  /** One of AREAS (taxonomy.ts). */
  area?: string;
  /** For the reminder areas: true keeps what is done, false what is still to do. */
  done?: boolean;
};

export type SearchHit = {
  reference: Reference;
  score: number;
  sources: Record<string, number>;
};

export type SearchResult = {
  query: string;
  mode: SearchMode;
  hits: SearchHit[];
  total: number;
  degraded?: string;
};

/** Always scoped to one account's library: `uid` is the first condition of every search. */
function filterSql(uid: string, f: SearchFilters): SQL {
  const parts: SQL[] = [sql`r.user_id = ${uid}`, sql`r.status = ${f.status ?? "understood"}`];
  if (f.platform) parts.push(sql`r.source_platform = ${f.platform}`);
  if (f.mediaType) parts.push(sql`r.media_type = ${f.mediaType}`);
  if (f.subject) parts.push(sql`${f.subject} = ANY(r.subjects)`);
  if (f.format) parts.push(sql`${f.format} = ANY(r.formats)`);
  if (f.principle) parts.push(sql`${f.principle} = ANY(r.principles)`);
  if (f.tag) parts.push(sql`${f.tag} = ANY(r.tags)`);
  if (f.brand) parts.push(sql`lower(r.brand) = lower(${f.brand})`);
  if (f.area) parts.push(sql`${f.area} = ANY(r.areas)`);
  if (f.done !== undefined) parts.push(f.done ? sql`r.done_at IS NOT NULL` : sql`r.done_at IS NULL`);
  if (f.collectionId) parts.push(sql`EXISTS (SELECT 1 FROM collection_items ci WHERE ci.reference_id = r.id AND ci.collection_id = ${f.collectionId})`);
  return sql.join(parts, sql` AND `);
}

async function keywordSearch(uid: string, q: string, f: SearchFilters, limit: number) {
  const rows = await db.execute<{ id: string; score: number }>(sql`
    SELECT r.id, ts_rank_cd(r.fts, websearch_to_tsquery('simple', ${q})) AS score
    FROM "references" r
    WHERE ${filterSql(uid, f)} AND r.fts @@ websearch_to_tsquery('simple', ${q})
    ORDER BY score DESC
    LIMIT ${limit}`);
  return rows.rows.map((r) => ({ id: r.id, score: Number(r.score) }));
}

// Words that carry no meaning in a question ("o restaurante que o João indicou"), in both languages.
const STOPWORDS = new Set(
  "a o as os um uma uns umas de da do das dos em na no nas nos por para pra com sem que quem qual e ou se eu me meu minha voce você ele ela isso esse essa este esta aquele aquela foi era tem ter sobre como mais muito the an of to in on for with and or that which who what my me i it this those these is was about".split(" "),
);
const ACCENTED = "áàâãäåéèêëíìîïóòôõöúùûüçñ";
const PLAIN = "aaaaaaeeeeiiiiooooouuuucn";

/** Lowercase, accents off: "João" and "joao" are one word to a person typing on a phone. */
export function foldWord(w: string): string {
  let out = "";
  for (const ch of w.toLowerCase()) {
    const i = ACCENTED.indexOf(ch);
    out += i >= 0 ? PLAIN[i] : ch;
  }
  return out;
}

/** The words of a query worth matching on their own: folded, no stopwords, at least 3 letters. */
export function looseWords(q: string): string[] {
  const words = q
    .split(/[^\p{L}\p{N}]+/u)
    .map(foldWord)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return [...new Set(words)].slice(0, 8);
}

/**
 * The forgiving keyword list: each meaningful word matched at the start of a word in the
 * reference's text, accents ignored and prefixes allowed ("restaurant" finds "restaurante"),
 * ranked by how many words match, a match in the title weighing more. Full-text search wants every word, accents included, so a question in plain
 * language or a word typed without its accent found nothing.
 */
async function looseSearch(uid: string, q: string, f: SearchFilters, limit: number) {
  const words = looseWords(q);
  if (!words.length) return [];
  const folded = sql`translate(lower(coalesce(r.title, '') || ' ' || coalesce(r.brand, '') || ' ' || coalesce(r.search_text, '')), ${ACCENTED}, ${PLAIN})`;
  const title = sql`translate(lower(coalesce(r.title, '')), ${ACCENTED}, ${PLAIN})`;
  // At the start of a word ("rio" finds Rio, not refeitório); a word in the title counts half again.
  const hits = words.map((w) => {
    const start = `(^|[^a-z0-9])${w}`;
    return sql`(CASE WHEN ${folded} ~ ${start} THEN 1 ELSE 0 END + CASE WHEN ${title} ~ ${start} THEN 0.5 ELSE 0 END)`;
  });
  const score = sql.join(hits, sql` + `);
  const rows = await db.execute<{ id: string; score: number }>(sql`
    SELECT r.id, (${score})::float AS score
    FROM "references" r
    WHERE ${filterSql(uid, f)} AND (${score}) > 0
    ORDER BY score DESC, r.created_at DESC
    LIMIT ${limit}`);
  return rows.rows.map((r) => ({ id: r.id, score: Number(r.score) }));
}

async function vectorSearch(uid: string, column: "embedding_content" | "embedding_visual" | "embedding_strategic" | "embedding_execution", vec: number[], f: SearchFilters, limit: number) {
  const col = sql.raw(column);
  const lit = toVectorLiteral(vec);
  const rows = await db.execute<{ id: string; score: number }>(sql`
    SELECT id, score FROM (
      SELECT r.id, 1 - (r.${col} <=> ${lit}::vector) AS score
      FROM "references" r
      WHERE ${filterSql(uid, f)} AND r.${col} IS NOT NULL
      OFFSET 0 -- a fence: rank this library's rows exactly; a global index would filter its first few candidates
    ) t
    ORDER BY score DESC
    LIMIT ${limit}`);
  return rows.rows.map((r) => ({ id: r.id, score: Number(r.score) }));
}

/** Lists references without a query (browse mode), newest first, with filters. */
export async function browse(f: SearchFilters, limit = 60, offset = 0): Promise<Reference[]> {
  const rows = await db.execute<Reference>(sql`
    SELECT ${LIST_SQL} FROM "references" r WHERE ${filterSql(await userId(), f)} ORDER BY r.created_at DESC LIMIT ${limit} OFFSET ${offset}`);
  return rows.rows.map(mapRow);
}

/**
 * Hybrid search = keyword + semantic (content) + conceptual (strategic + execution) + visual, fused with RRF.
 * A single mode can be forced. Works with a text query or a pre-computed query vector (visual search by image).
 */
export async function search(query: string, opts: { mode?: SearchMode; filters?: SearchFilters; limit?: number; queryVector?: number[] } = {}): Promise<SearchResult> {
  const mode = opts.mode ?? "hybrid";
  const filters = opts.filters ?? {};
  const limit = opts.limit ?? 40;
  const per = Math.max(limit, 30);
  const q = query.trim();
  const uid = await userId();
  let degraded: string | undefined;

  let vec: number[] | null = opts.queryVector ?? null;
  if (!vec && q && mode !== "keyword") {
    try {
      vec = await embedQuery(q);
    } catch (err) {
      degraded = err instanceof AIConfigError ? "Embeddings not configured; keyword search only" : `Embedding failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const lists: { name: string; items: { id: string; score: number }[]; weight?: number }[] = [];
  if (q && (mode === "hybrid" || mode === "keyword")) {
    lists.push({ name: "keyword", items: await keywordSearch(uid, q, filters, per), weight: 1 });
    lists.push({ name: "loose", items: await looseSearch(uid, q, filters, per), weight: 0.8 });
  }
  if (vec) {
    if (mode === "hybrid" || mode === "semantic") lists.push({ name: "semantic", items: await vectorSearch(uid, "embedding_content", vec, filters, per), weight: 1.2 });
    if (mode === "hybrid" || mode === "conceptual") {
      lists.push({ name: "strategic", items: await vectorSearch(uid, "embedding_strategic", vec, filters, per), weight: 0.8 });
      lists.push({ name: "execution", items: await vectorSearch(uid, "embedding_execution", vec, filters, per), weight: 0.8 });
    }
    if (mode === "hybrid" || mode === "visual") lists.push({ name: "visual", items: await vectorSearch(uid, "embedding_visual", vec, filters, per), weight: mode === "visual" ? 1.5 : 0.6 });
  }

  const fused = rrf(lists).slice(0, limit);
  if (!fused.length) return { query: q, mode, hits: [], total: 0, degraded };
  const ids = fused.map((f) => f.id);
  const rows = await db.execute<Reference>(sql`SELECT * FROM "references" WHERE user_id = ${uid} AND id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
  const byId = new Map(rows.rows.map((r) => [r.id, mapRow(r)]));
  const hits: SearchHit[] = fused
    .filter((f) => byId.has(f.id))
    .map((f) => ({ reference: byId.get(f.id)!, score: f.score, sources: f.sources }));
  return { query: q, mode, hits, total: hits.length, degraded };
}

/** db.execute returns snake_case rows; map to the Drizzle camelCase shape used everywhere else. */
export function mapRow(r: Record<string, unknown>): Reference {
  const get = (k: string) => r[k];
  return {
    id: get("id"),
    userId: get("user_id") ?? null,
    originalUrl: get("original_url"),
    canonicalUrl: get("canonical_url"),
    sourcePlatform: get("source_platform"),
    mediaType: get("media_type"),
    title: get("title"),
    brand: get("brand"),
    thumbnailUrl: get("thumbnail_url"),
    mediaKey: get("media_key"),
    mediaMime: get("media_mime"),
    mediaBytes: get("media_bytes"),
    status: get("status"),
    processingStep: get("processing_step"),
    error: get("error"),
    metadata: get("metadata") ?? {},
    content: get("content") ?? {},
    ai: get("ai") ?? {},
    subjects: get("subjects") ?? [],
    formats: get("formats") ?? [],
    tags: get("tags") ?? [],
    principles: get("principles") ?? [],
    concepts: get("concepts") ?? [],
    areas: get("areas") ?? [],
    doneAt: get("done_at") ? new Date(get("done_at") as string) : null,
    saved: get("saved") ?? false,
    userNote: get("user_note"),
    embeddingContent: null,
    embeddingVisual: null,
    embeddingStrategic: null,
    embeddingExecution: null,
    searchText: null,
    fts: null as unknown as string,
    createdAt: new Date(get("created_at") as string),
    updatedAt: new Date(get("updated_at") as string),
    processedAt: get("processed_at") ? new Date(get("processed_at") as string) : null,
  } as Reference;
}
