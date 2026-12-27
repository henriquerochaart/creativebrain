import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { agentToken, readAgentToken } from "@/lib/session";
import { captureBody } from "@/server/validate";
import { ProvidedUnderstandingSchema } from "@/server/ai/schemas";
import { registerBrainTools } from "@/mcp/tools";
import { understanding } from "./fixtures/understanding";

const UID = "56a75215-622a-495c-b09b-82983fefc670";


describe("agent key", () => {
  it("vouches for the account and the session version it was shown with", async () => {
    const token = await agentToken(UID, 3);
    expect(token.startsWith(`brain_${UID}.3.`)).toBe(true);
    expect(await readAgentToken(token)).toEqual({ userId: UID, version: 3 });
  });

  it("refuses a key that was altered or is not one", async () => {
    const token = await agentToken(UID, 3);
    expect(await readAgentToken(token.replace(".3.", ".4."))).toBeNull();
    expect(await readAgentToken(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBeNull();
    expect(await readAgentToken(token.replace(UID, "56a75215-622a-495c-b09b-82983fefc671"))).toBeNull();
    expect(await readAgentToken("brain_nope")).toBeNull();
    expect(await readAgentToken(null)).toBeNull();
  });
});

describe("capture with an agent's understanding", () => {
  it("accepts the body an agent sends, and the understanding passes the model's schema", () => {
    const body = captureBody.safeParse({ input: "https://www.instagram.com/reel/ABC/", note: "for a pitch", understanding, model: "muse" });
    expect(body.success).toBe(true);
    expect(ProvidedUnderstandingSchema.safeParse(understanding).success).toBe(true);
  });

  it("takes the agent's transcript", () => {
    expect(captureBody.safeParse({ input: "https://www.instagram.com/reel/ABC/", understanding, model: "muse", transcript: "Olha isso" }).success).toBe(true);
  });

  it("still accepts the app's own body", () => {
    expect(captureBody.safeParse({ input: "an idea" }).success).toBe(true);
  });
});

describe("MCP tools", () => {
  async function connect(answers: (path: string, init?: { method?: string; body?: unknown }) => unknown) {
    const calls: { path: string; method: string; body?: unknown }[] = [];
    const server = new McpServer({ name: "brain", version: "test" });
    registerBrainTools(
      server,
      async (path, init) => {
        calls.push({ path, method: init?.method ?? "GET", body: init?.body });
        const out = answers(path, init);
        return out instanceof Response ? out : Response.json(out);
      },
      "https://brain.test",
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return { client, calls };
  }

  const ref = { id: "r1", title: understanding.title, brand: "Brand", sourcePlatform: "instagram", mediaType: "video", status: "understood", canonicalUrl: "https://www.instagram.com/reel/ABC/", subjects: ["Advertising"], formats: ["Activation"], tags: [], principles: ["Participation"], ai: { summary: understanding.summary } };

  it("lists the tools an agent needs to save and file a video, with the vocabulary in the schema", async () => {
    const { client } = await connect(() => ({}));
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of ["brain_vocabulary", "save_reference", "understand_reference", "reference_status", "add_to_collection", "create_collection", "search_references", "list_area", "mark_done"]) expect(names).toContain(name);
    const save = tools.find((t) => t.name === "save_reference")!;
    const u = (save.inputSchema.properties as Record<string, { properties: Record<string, { description?: string }> }>).understanding;
    expect(u.properties.subjects.description).toContain("Advertising");
    expect(u.properties.formats.description).toContain("Activation");
  });

  it("saves with the understanding and files it, creating the collection that is missing", async () => {
    const { client, calls } = await connect((path, init) => {
      if (path === "/api/references") return { reference: ref, duplicate: false };
      if (path === "/api/collections" && init?.method === "POST") return { collection: { id: "c2", name: "Pitch Vigor", emoji: null, count: 0 } };
      if (path === "/api/collections") return { collections: [{ id: "c1", name: "Experiential", emoji: null, count: 4 }] };
      return { ok: true };
    });
    const res = await client.callTool({ name: "save_reference", arguments: { input: "https://www.instagram.com/reel/ABC/", collections: ["experiential", "Pitch Vigor"], understanding, model: "muse" } });
    const text = (res.content as { text: string }[])[0].text;
    expect(text).toContain("Saved and understood: r1");
    expect(text).toContain("Collections: Experiential, Pitch Vigor");
    expect(calls[0]).toMatchObject({ path: "/api/references", method: "POST", body: { input: "https://www.instagram.com/reel/ABC/", model: "muse" } });
    expect((calls[0].body as { understanding: unknown }).understanding).toMatchObject({ title: understanding.title });
    expect(calls.filter((c) => c.path === "/api/collections" && c.method === "POST")).toHaveLength(1);
    expect(calls.filter((c) => c.path.endsWith("/items")).map((c) => c.path)).toEqual(["/api/collections/c1/items", "/api/collections/c2/items"]);
  });

  it("lists what waits for an understanding, and sends the agent's transcript with its reading", async () => {
    const pending = [{ id: "p1", url: "https://www.tiktok.com/@a/video/1", platform: "tiktok", mediaType: "video", title: "Stunt", why: "not_watched", error: null, caption: "A stunt" }];
    const { client, calls } = await connect((path) => (path.startsWith("/api/references/pending") ? { references: pending } : { reference: ref }));
    const list = await client.callTool({ name: "pending_references", arguments: { limit: 5 } });
    const text = (list.content as { text: string }[])[0].text;
    expect(text).toContain("p1 · tiktok video · never watched");
    expect(text).toContain("https://www.tiktok.com/@a/video/1");
    expect(calls[0].path).toBe("/api/references/pending?limit=5");
    await client.callTool({ name: "understand_reference", arguments: { id: "p1", understanding, model: "muse", transcript: "Olha isso" } });
    expect(calls[1]).toMatchObject({ path: "/api/references/p1/understanding", method: "POST", body: { model: "muse", transcript: "Olha isso" } });
  });

  it("lists an area's reminders, ticks one off and files a reference by hand", async () => {
    const place = { ...ref, id: "pl1", title: "Mocotó", ai: { place: { name: "Mocotó", city: "São Paulo" }, todo: "Ir no almoço de sábado" }, doneAt: null };
    const { client, calls } = await connect((path) => (path.startsWith("/api/references?") ? { references: [place] } : { reference: place }));
    const list = await client.callTool({ name: "list_area", arguments: { area: "places", done: false } });
    const text = (list.content as { text: string }[])[0].text;
    expect(text).toContain("Mocotó, São Paulo · Ir no almoço de sábado");
    expect(calls[0].path).toBe("/api/references?area=places&limit=40&done=0");
    await client.callTool({ name: "mark_done", arguments: { id: "pl1", done: true } });
    expect(calls[1]).toMatchObject({ path: "/api/references/pl1", method: "PATCH", body: { done: true } });
    await client.callTool({ name: "set_areas", arguments: { id: "pl1", areas: ["places", "decor"] } });
    expect(calls[2]).toMatchObject({ path: "/api/references/pl1", method: "PATCH", body: { areas: ["places", "decor"] } });
    const bad = await client.callTool({ name: "set_areas", arguments: { id: "pl1", areas: ["astrology"] } });
    expect(bad.isError).toBe(true);
  });

  it("hands an API refusal back to the agent as an error it can read", async () => {
    const { client } = await connect(() => Response.json({ error: "Limite de capturas de hoje." }, { status: 429 }));
    const res = await client.callTool({ name: "save_reference", arguments: { input: "https://example.com" } });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0].text).toContain("429 Limite de capturas de hoje.");
  });
});
