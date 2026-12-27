/**
 * The Brain's MCP tools, shared by the remote endpoint (`/api/mcp`, what Muse and other hosted
 * agents connect to) and the local stdio server (`src/mcp/server.ts`). Each tool calls the Brain's
 * own HTTP API through `call`, so validation, quotas and per-account libraries are the API's.
 *
 * Pure on purpose: no database or server imports, so the stdio server runs outside Next.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ProvidedUnderstandingSchema } from "../server/ai/schemas";
import { AREAS, AREA_DEFINITIONS, CREATIVE_PRINCIPLES, FORMATS, MEDIA_TYPES, PLATFORMS, SUBJECTS } from "../server/taxonomy";

/** One call to the Brain's API: a path under the app root (`/api/…`) and an optional JSON body. */
export type BrainCall = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;

type Ref = {
  id: string;
  title: string | null;
  brand: string | null;
  sourcePlatform: string;
  mediaType: string;
  status?: string;
  processingStep?: string | null;
  error?: string | null;
  canonicalUrl: string | null;
  subjects: string[];
  formats: string[];
  tags: string[];
  principles: string[];
  ai: { summary?: string; creativeMechanism?: string };
};

/**
 * The understanding an agent writes, as the Brain's own model is asked for it. Subjects, formats
 * and principles name their lists here so an agent can pick from them without a second call;
 * values outside them are dropped when the reference is saved.
 */
export const AgentUnderstanding = ProvidedUnderstandingSchema.extend({
  subjects: z.array(z.string()).describe(`1-4 of: ${SUBJECTS.join(", ")}`),
  formats: z.array(z.string()).describe(`1-3 of: ${FORMATS.join(", ")}`),
  creativePrinciples: z.array(z.string()).describe(`2-5 of: ${CREATIVE_PRINCIPLES.join(", ")}`),
  areas: z.array(z.string()).default([]).describe(`What the user keeps it for, 1-3 of: ${AREAS.map((a) => `${a} (${AREA_DEFINITIONS[a]})`).join("; ")}`),
  place: z
    .object({ name: z.string(), address: z.string().nullable(), city: z.string().nullable(), country: z.string().nullable() })
    .nullable()
    .default(null)
    .describe("The real place it is about, when it is one someone could visit (a restaurant, a museum, a shop, a city); else null. Only what the material says."),
  todo: z.string().nullable().default(null).describe("For a place or something to try with AI: the next thing to do, one short imperative line in the material's language ('Ir no almoço de sábado'); else null."),
}).describe("Your own reading of the material, after watching it whole: frames, audio and caption. Every field is required; use null or [] where there is nothing.");

type Pending = { id: string; url: string | null; platform: string; mediaType: string; title: string | null; why: "failed" | "not_watched" | "offline"; error: string | null; caption: string | null };

const TRANSCRIPT = z.string().max(100_000).optional().describe("What is said in the video, as you heard it. Kept as its transcript; with it the Brain does not transcribe.");

function line(r: Ref): string {
  return [
    `[${r.id}] ${r.title ?? "Untitled"}${r.brand ? ` — ${r.brand}` : ""} (${r.sourcePlatform} · ${r.mediaType}${r.status && r.status !== "understood" ? ` · ${r.status}` : ""})`,
    r.ai?.summary ? `  ${r.ai.summary}` : null,
    r.ai?.creativeMechanism ? `  Mechanism: ${r.ai.creativeMechanism}` : null,
    r.principles?.length ? `  Principles: ${r.principles.join(", ")}` : null,
    r.canonicalUrl ? `  ${r.canonicalUrl}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

export function registerBrainTools(server: McpServer, call: BrainCall, root: string) {
  async function json<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    const res = await call(path, init);
    if (!res.ok) {
      const body = await res.text();
      let message = body;
      try {
        message = (JSON.parse(body) as { error?: string }).error ?? body;
      } catch {}
      throw new Error(`${res.status} ${message.slice(0, 500)}`);
    }
    return (await res.json()) as T;
  }
  async function plain(path: string, init?: { method?: string; body?: unknown }): Promise<string> {
    const res = await call(path, init);
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 500)}`);
    return res.text();
  }

  type Collection = { id: string; name: string; emoji: string | null; count: number };
  /** A collection by id or by name (case-insensitive), created when `create` and none matches. */
  async function collection(nameOrId: string, create: boolean): Promise<Collection | null> {
    const { collections } = await json<{ collections: Collection[] }>("/api/collections");
    const wanted = nameOrId.trim();
    const found = collections.find((c) => c.id === wanted) ?? collections.find((c) => c.name.toLocaleLowerCase() === wanted.toLocaleLowerCase());
    if (found || !create) return found ?? null;
    const made = await json<{ collection: Collection }>("/api/collections", { method: "POST", body: { name: wanted.slice(0, 120) } });
    return made.collection;
  }
  async function file(referenceId: string, names: string[]): Promise<string[]> {
    const filed: string[] = [];
    for (const name of names) {
      const c = await collection(name, true);
      if (!c) continue;
      await json(`/api/collections/${c.id}/items`, { method: "POST", body: { referenceId } });
      filed.push(c.name);
    }
    return filed;
  }

  server.registerTool(
    "brain_vocabulary",
    {
      description: "The Brain's controlled vocabularies: subjects, formats, creative principles, media types, platforms and areas. Categorize with these values; the Brain keeps them in English.",
      inputSchema: {},
    },
    async () =>
      text(
        [
          `SUBJECTS\n${SUBJECTS.join(", ")}`,
          `FORMATS\n${FORMATS.join(", ")}`,
          `CREATIVE PRINCIPLES\n${CREATIVE_PRINCIPLES.join(", ")}`,
          `MEDIA TYPES\n${MEDIA_TYPES.join(", ")}`,
          `PLATFORMS\n${PLATFORMS.join(", ")}`,
          `AREAS (what the user keeps it for)\n${AREAS.map((a) => `${a}: ${AREA_DEFINITIONS[a]}`).join("\n")}`,
        ].join("\n\n"),
      ),
  );

  server.registerTool(
    "save_reference",
    {
      description:
        "Save a reference into the user's Brain: a link (Instagram, TikTok, YouTube, any page) or a piece of text. With `understanding`, the Brain uses your reading instead of its own model and answers with the finished reference; without it, the Brain watches and understands the material itself in the background (check with reference_status). `collections` files it by name, creating the ones that do not exist.",
      inputSchema: {
        input: z.string().min(1).max(10_000).describe("The link, or the text of an idea."),
        note: z.string().max(5000).optional().describe("Why it matters to the user, in their words."),
        collections: z.array(z.string().min(1).max(120)).max(10).optional().describe("Collection names or ids."),
        understanding: AgentUnderstanding.optional(),
        model: z.string().max(80).optional().describe("Who wrote the understanding, e.g. 'muse'."),
        transcript: TRANSCRIPT,
      },
    },
    async ({ input, note, collections, understanding, model, transcript }) => {
      const res = await json<{ reference: Ref; duplicate: boolean }>("/api/references", { method: "POST", body: { input, note, understanding, model, transcript } });
      const filed = collections?.length ? await file(res.reference.id, collections) : [];
      const head = res.duplicate ? "Already in the Brain (left as it was; use understand_reference to replace its understanding)" : understanding ? "Saved and understood" : "Saved; the Brain is understanding it";
      return text([`${head}: ${res.reference.id}`, line(res.reference), filed.length ? `Collections: ${filed.join(", ")}` : null].filter(Boolean).join("\n"));
    },
  );

  server.registerTool(
    "understand_reference",
    {
      description: "Replace the understanding of a reference already in the Brain with yours (re-categorize it, or understand one from pending_references). Every other step runs again: picture, embeddings, relations.",
      inputSchema: { id: z.string(), understanding: AgentUnderstanding, model: z.string().max(80).optional(), transcript: TRANSCRIPT },
    },
    async ({ id, understanding, model, transcript }) => {
      const res = await json<{ reference: Ref }>(`/api/references/${id}/understanding`, { method: "POST", body: { understanding, model, transcript } });
      return text(`Understood: ${res.reference.id}\n${line(res.reference)}`);
    },
  );

  server.registerTool(
    "pending_references",
    {
      description:
        "References waiting for an understanding: failed, or videos the Brain never watched (it understood them from the caption, or the post went offline). Open each link, watch it, and answer with understand_reference. Skip any you cannot open: never write an understanding from the caption alone.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional() },
    },
    async ({ limit }) => {
      const { references } = await json<{ references: Pending[] }>(`/api/references/pending${limit ? `?limit=${limit}` : ""}`);
      if (!references.length) return text("Nothing waiting.");
      const why = { failed: "failed", not_watched: "never watched", offline: "offline at the last check" };
      return text(
        references
          .map((r) => [`${r.id} · ${r.platform} ${r.mediaType} · ${why[r.why]}`, r.url, r.title, r.error ? `Error: ${r.error}` : null, r.caption ? `Caption: ${r.caption}` : null].filter(Boolean).join("\n"))
          .join("\n\n"),
      );
    },
  );

  server.registerTool(
    "reference_status",
    { description: "Where a reference stands: queued, processing (and at which step), understood or failed (with the reason).", inputSchema: { id: z.string() } },
    async ({ id }) => {
      const { reference: r } = await json<{ reference: Ref }>(`/api/references/${id}`);
      const state = r.status === "processing" && r.processingStep ? `processing (${r.processingStep})` : (r.status ?? "unknown");
      return text([`${state}: ${r.id}`, line(r), r.status === "failed" && r.error ? `Reason: ${r.error}` : null, r.subjects?.length ? `Subjects: ${r.subjects.join(", ")}` : null, r.formats?.length ? `Formats: ${r.formats.join(", ")}` : null].filter(Boolean).join("\n"));
    },
  );

  server.registerTool(
    "search_references",
    {
      description: "Search the user's creative repertoire. Hybrid search (keyword + semantic + conceptual + visual). Ask in natural language, e.g. 'campaigns that use audience participation and humor'.",
      inputSchema: {
        query: z.string(),
        mode: z.enum(["hybrid", "keyword", "semantic", "visual", "conceptual"]).optional(),
        platform: z.string().optional(),
        subject: z.string().optional(),
        format: z.string().optional(),
        principle: z.string().optional(),
        area: z.enum(AREAS).optional().describe("Keep one area: places (to visit), ai (things to try with AI), design, fashion, film, decor, content."),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async (args) => {
      const p = new URLSearchParams({ q: args.query });
      for (const k of ["mode", "platform", "subject", "format", "principle", "area", "limit"] as const) {
        const v = args[k];
        if (v !== undefined) p.set(k, String(v));
      }
      const res = await json<{ hits: { reference: Ref; score: number }[]; degraded?: string }>(`/api/search?${p}`);
      const body = res.hits.map((h) => line(h.reference)).join("\n\n") || "No references found.";
      return text(`${res.degraded ? `(${res.degraded})\n\n` : ""}${body}`);
    },
  );

  server.registerTool(
    "list_area",
    {
      description:
        "What the user keeps in one area, newest first. places and ai are reminder lists: done=false gives places still to visit and AI ideas still to try, done=true what is already done. Each line shows the place or the to-do when there is one.",
      inputSchema: {
        area: z.enum(AREAS),
        done: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async ({ area, done, limit }) => {
      const p = new URLSearchParams({ area, limit: String(limit ?? 40) });
      if (done !== undefined) p.set("done", done ? "1" : "0");
      const res = await json<{ references: Ref[] }>(`/api/references?${p}`);
      const body = res.references
        .map((r) => {
          const ai = (r as { ai?: { place?: { name: string; city: string | null } | null; todo?: string | null } }).ai;
          const extra = [ai?.place ? `${ai.place.name}${ai.place.city ? `, ${ai.place.city}` : ""}` : null, ai?.todo ?? null, (r as { doneAt?: string | null }).doneAt ? "done" : null].filter(Boolean).join(" · ");
          return extra ? `${line(r)}\n    ${extra}` : line(r);
        })
        .join("\n\n");
      return text(body || "Nothing in this area yet.");
    },
  );

  server.registerTool(
    "mark_done",
    {
      description: "Tick off a reminder: a place visited or an AI idea tried (done=true), or put it back on the list (done=false).",
      inputSchema: { id: z.string(), done: z.boolean() },
    },
    async ({ id, done }) => {
      await json(`/api/references/${id}`, { method: "PATCH", body: { done } });
      return text(done ? "Marked done." : "Back on the list.");
    },
  );

  server.registerTool(
    "set_areas",
    {
      description: "File a reference in the areas the user keeps it for (replaces its areas; an empty list takes it out of all). The choice outlives a new understanding.",
      inputSchema: { id: z.string(), areas: z.array(z.enum(AREAS)).max(AREAS.length) },
    },
    async ({ id, areas }) => {
      await json(`/api/references/${id}`, { method: "PATCH", body: { areas } });
      return text(areas.length ? `Filed in ${areas.join(", ")}.` : "Taken out of every area.");
    },
  );

  server.registerTool(
    "get_reference",
    { description: "Full semantic file of one reference: what it is, why it's interesting, mechanism, principles, visual analysis, transcript.", inputSchema: { id: z.string() } },
    async ({ id }) => {
      const res = await json<{ reference: Ref }>(`/api/references/${id}`);
      return text(JSON.stringify(res.reference, null, 2));
    },
  );

  server.registerTool(
    "similar_references",
    { description: "References similar to a given one, in four dimensions: visual, conceptual, strategic, execution.", inputSchema: { id: z.string(), limit: z.number().int().min(1).max(20).optional() } },
    async ({ id, limit }) => {
      const res = await json<{ byKind: Record<string, { reference: Ref; score: number }[]> }>(`/api/references/${id}/similar?limit=${limit ?? 5}`);
      const out = Object.entries(res.byKind)
        .map(([kind, items]) => `${kind.toUpperCase()}\n${items.map((i) => `${Math.round(i.score * 100)}%  ${line(i.reference)}`).join("\n")}`)
        .join("\n\n");
      return text(out || "No similar references yet.");
    },
  );

  server.registerTool(
    "think",
    { description: "Think mode: give a brief or a question; the Brain retrieves the repertoire, clusters it, names patterns, points to the strongest references and gaps.", inputSchema: { query: z.string() } },
    async ({ query }) => {
      const res = await json<{ analysis: { intro: string; clusters: { title: string; rationale: string; referenceIds: string[] }[]; strongest: string[]; patterns: string[]; gaps: string[] }; references: Record<string, Ref> }>("/api/think", {
        method: "POST",
        body: { query },
      });
      const a = res.analysis;
      const name = (id: string) => res.references[id]?.title ?? id;
      const out = [
        a.intro,
        ...a.clusters.map((c, i) => `${String(i + 1).padStart(2, "0")}  ${c.title}\n    ${c.rationale}\n    ${c.referenceIds.map(name).join(" · ")}`),
        `STRONGEST\n${a.strongest.map((id) => `→ ${name(id)} [${id}]`).join("\n")}`,
        `PATTERNS\n${a.patterns.map((p) => `→ ${p}`).join("\n")}`,
        a.gaps.length ? `GAPS\n${a.gaps.map((g) => `→ ${g}`).join("\n")}` : null,
      ]
        .filter(Boolean)
        .join("\n\n");
      return text(out);
    },
  );

  server.registerTool("list_collections", { description: "The user's collections, with how many references each holds.", inputSchema: {} }, async () => {
    const res = await json<{ collections: Collection[] }>("/api/collections");
    return text(res.collections.map((c) => `${c.emoji ?? "•"} ${c.name} (${c.count}) — ${c.id}`).join("\n") || "No collections.");
  });

  server.registerTool(
    "create_collection",
    { description: "Create a collection. Answers with the existing one when the name is taken.", inputSchema: { name: z.string().min(1).max(120), emoji: z.string().max(16).optional() } },
    async ({ name, emoji }) => {
      const existing = await collection(name, false);
      if (existing) return text(`Already exists: ${existing.name} — ${existing.id}`);
      const made = await json<{ collection: Collection }>("/api/collections", { method: "POST", body: { name, emoji } });
      return text(`Created: ${made.collection.name} — ${made.collection.id}`);
    },
  );

  server.registerTool(
    "add_to_collection",
    { description: "File a reference in a collection, by collection id or name. A name that does not exist yet is created.", inputSchema: { referenceId: z.string(), collection: z.string().min(1).max(120) } },
    async ({ referenceId, collection: name }) => {
      const filed = await file(referenceId, [name]);
      return text(filed.length ? `Filed in ${filed[0]}.` : "Collection not found.");
    },
  );

  server.registerTool("list_creative_principles", { description: "Creative principles vocabulary with how many references use each.", inputSchema: {} }, async () => {
    const res = await json<{ principles: { value: string; count: number }[] }>("/api/creative-principles");
    return text(res.principles.map((p) => `${p.value}: ${p.count}`).join("\n"));
  });

  server.registerTool(
    "develop_idea",
    { description: "Creative assistant: develops an idea or brief using only the user's repertoire. Returns markdown.", inputSchema: { idea: z.string() } },
    async ({ idea }) => text(await plain("/api/assist", { method: "POST", body: { idea } })),
  );

  type MoodboardRes = {
    board: { id: string };
    analysis: { title: string; concept: string; tone: string[]; palette: string[]; directions: { title: string; rationale: string; referenceIds: string[] }[]; missing: string[] };
    references: Record<string, Ref>;
  };

  server.registerTool(
    "generate_moodboard",
    { description: "Assembles a moodboard from the repertoire for a brief and saves it. Returns directions with reference titles.", inputSchema: { brief: z.string() } },
    async ({ brief }) => {
      const res = await json<MoodboardRes>("/api/moodboards", { method: "POST", body: { brief } });
      const name = (id: string) => res.references[id]?.title ?? id;
      const a = res.analysis;
      const lines = [
        `${a.title}\n${a.concept}`,
        `Tone: ${a.tone.join(", ")} · Palette: ${a.palette.join(", ")}`,
        ...a.directions.map((d, i) => `${String(i + 1).padStart(2, "0")}  ${d.title}\n    ${d.rationale}\n    ${d.referenceIds.map(name).join(" · ")}`),
        a.missing.length ? `MISSING\n${a.missing.map((m) => `→ ${m}`).join("\n")}` : null,
        `Board: ${root}/moodboards/${res.board.id}`,
      ];
      return text(lines.filter(Boolean).join("\n\n"));
    },
  );

  type DiscoverRes = {
    signals: number;
    favourites: { principles: string[] };
    forYou: { reference: Ref; score: number }[];
    unexpected: { reference: Ref; score: number; because: string }[];
  };

  server.registerTool("discover", { description: "Personal taste: references close to what the user likes but not yet touched, and unexpected ones from a different angle.", inputSchema: {} }, async () => {
    const d = await json<DiscoverRes>("/api/discover");
    if (!d.signals) return text("No taste signals yet: star, collect or ask about references first.");
    const unexpected = d.unexpected.map((u) => `${Math.round(u.score * 100)}%  ${line(u.reference)}\n  because it ${u.because}`).join("\n\n");
    const forYou = d.forYou.map((f) => `${Math.round(f.score * 100)}%  ${line(f.reference)}`).join("\n\n");
    return text([`Taste from ${d.signals} signals. Favourite principles: ${d.favourites.principles.join(", ")}`, `UNEXPECTED\n${unexpected}`, `FOR YOU\n${forYou}`].join("\n\n"));
  });

  server.registerTool("list_projects", { description: "Projects (creative processes) with reference counts.", inputSchema: {} }, async () => {
    const res = await json<{ projects: { id: string; name: string; brief: string | null; count: number; analyzed_at: string | null }[] }>("/api/projects");
    const rows = res.projects.map((p) => `${p.name} (${p.count} refs${p.analyzed_at ? ", analysed" : ""}) — ${p.id}${p.brief ? `\n  ${p.brief}` : ""}`);
    return text(rows.join("\n") || "No projects.");
  });

  server.registerTool(
    "project_output",
    { description: "Full output of a project as markdown: references, concepts, patterns, directions, ideas.", inputSchema: { projectId: z.string() } },
    async ({ projectId }) => text(await plain(`/api/projects/${projectId}/output`)),
  );

  server.registerTool(
    "add_to_project",
    { description: "Adds a reference to a project.", inputSchema: { projectId: z.string(), referenceId: z.string(), note: z.string().optional() } },
    async ({ projectId, referenceId, note }) => {
      await json(`/api/projects/${projectId}/references`, { method: "POST", body: { referenceId, note } });
      return text("Added.");
    },
  );
}
