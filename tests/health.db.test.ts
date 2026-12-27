/**
 * The weekly video check against a real Postgres, with the platforms and downloads stubbed.
 * Runs only when TEST_DATABASE_URL points at a migrated, disposable database (it inserts rows):
 *
 *   TEST_DATABASE_URL=postgres://brain:brain@localhost:5432/brain npx vitest run tests/health.db.test.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-health-"));
if (url) {
  Object.assign(process.env, {
    DATABASE_URL: url,
    LLM_PROVIDER: "mock",
    EMBEDDING_PROVIDER: "mock",
    TRANSCRIPTION_PROVIDER: "none",
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: path.join(dir, "storage"),
    PROCESSING_MODE: "inline",
  });
}

type Fake = { thumbnailUrl?: string | null; mediaUrl?: string | null; description?: string | null };
const platform: Record<string, Fake> = {};
const files: Record<string, { data: Buffer; mime: string } | null> = {};
const asked: string[] = [];

vi.mock("@/server/connectors", () => ({
  resolveUrl: async (u: string) => {
    asked.push(u);
    const f = platform[u] ?? {};
    return {
      platform: u.includes("youtube") ? "youtube" : "instagram",
      mediaType: "video",
      canonicalUrl: u,
      metadata: { title: "From the platform" },
      thumbnailUrl: f.thumbnailUrl ?? null,
      mediaUrl: f.mediaUrl ?? null,
      description: f.description ?? null,
      warnings: f.thumbnailUrl || f.mediaUrl || f.description ? [] : ["Post not found"],
    };
  },
}));
vi.mock("@/server/pipeline/media", async (orig) => ({
  ...(await orig<typeof import("@/server/pipeline/media")>()),
  downloadFile: async (u: string) => files[u] ?? null,
}));

describe.skipIf(!url)("weekly video check (database)", () => {
  let mod: typeof import("@/server/health");
  let db: typeof import("@/server/db/client").db;
  let schema: typeof import("@/server/db/schema");
  let storage: import("@/server/storage").Storage;
  let owner: string;
  let video: Buffer;
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");

  beforeAll(async () => {
    const ffmpeg = (await import("ffmpeg-static")).default as unknown as string;
    const out = path.join(dir, "clip.mp4");
    execFileSync(ffmpeg, ["-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=160x120:rate=10", "-pix_fmt", "yuv420p", out], { stdio: "ignore" });
    video = fs.readFileSync(out);
    mod = await import("@/server/health");
    db = (await import("@/server/db/client")).db;
    schema = await import("@/server/db/schema");
    storage = (await import("@/server/storage")).getStorage();
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`TRUNCATE "references", users CASCADE`);
    [{ id: owner }] = await db.insert(schema.users).values({ email: "owner@test", passwordHash: "x", isOwner: true }).returning({ id: schema.users.id });
  });

  const old = { summary: "The understanding from before", whatItIs: "A reel", model: "earlier" };
  const vec = Array.from({ length: Number(process.env.EMBEDDING_DIMENSIONS) || 1536 }, (_, i) => (i === 0 ? 1 : 0));

  async function insert(values: Partial<import("@/server/db/schema").NewReference>) {
    const [row] = await db
      .insert(schema.references)
      .values({ userId: owner, sourcePlatform: "instagram", mediaType: "video", title: "t", status: "understood", ...values })
      .returning();
    return row;
  }
  async function picture(id: string) {
    return (await storage.put(`references/${id}/thumbnail.png`, png, "image/png")).url;
  }
  async function get(id: string) {
    const { eq } = await import("drizzle-orm");
    const [row] = await db.select().from(schema.references).where(eq(schema.references.id, id));
    return row;
  }

  it("repairs what it can, keeps what it cannot re-watch, and records each check", async () => {
    // 1. Healthy: file and picture in storage. The platform is not asked.
    const healthy = await insert({ originalUrl: "https://www.instagram.com/reel/OK/", ai: old, embeddingContent: vec });
    const media = await storage.put(`references/${healthy.id}/media.mp4`, video, "video/mp4");
    await db.update(schema.references).set({ mediaKey: media.key, mediaMime: "video/mp4", thumbnailUrl: await picture(healthy.id) }).where((await import("drizzle-orm")).eq(schema.references.id, healthy.id));

    // 2. Gone: the file vanished from storage and the post from the platform.
    const gone = await insert({ originalUrl: "https://www.instagram.com/reel/GONE/", ai: old, embeddingContent: vec, mediaKey: "references/x/media.mp4", mediaMime: "video/mp4" });

    // 3. Understood from the caption back then; the platform now hands over the video.
    const watch = await insert({ originalUrl: "https://www.instagram.com/reel/WATCH/", ai: old, embeddingContent: vec });
    platform["https://www.instagram.com/reel/WATCH/"] = { mediaUrl: "https://cdn.test/watch.mp4", thumbnailUrl: "https://cdn.test/watch.png" };
    files["https://cdn.test/watch.mp4"] = { data: video, mime: "video/mp4" };
    files["https://cdn.test/watch.png"] = { data: png, mime: "image/png" };

    // 4. Same, but the download fails mid-run: the new run only saw the caption, so it is rolled back.
    const flaky = await insert({ originalUrl: "https://www.instagram.com/reel/FLAKY/", ai: old, embeddingContent: vec, thumbnailUrl: null });
    platform["https://www.instagram.com/reel/FLAKY/"] = { mediaUrl: "https://cdn.test/flaky.mp4", description: "caption" };

    // 5. Failed with nothing understood yet; the post still answers: understood like a new capture.
    const fresh = await insert({ originalUrl: "https://www.instagram.com/reel/FRESH/", status: "failed", error: "Fetch failed" });
    platform["https://www.instagram.com/reel/FRESH/"] = { description: "A caption about a campaign", thumbnailUrl: "https://cdn.test/fresh.png" };
    files["https://cdn.test/fresh.png"] = { data: png, mime: "image/png" };

    // 5b. Failed, nothing understood, and the platform answers with a caption but no picture: a login
    // wall looks like that, so nothing is rebuilt from it.
    const wall = await insert({ originalUrl: "https://www.instagram.com/reel/WALL/", status: "failed", error: "Fetch failed" });
    platform["https://www.instagram.com/reel/WALL/"] = { description: "Log in to Instagram" };

    // 6. Failed later on top of an earlier understanding; no file now: the earlier one comes back.
    const restore = await insert({ originalUrl: "https://www.instagram.com/reel/RESTORE/", status: "failed", error: "model 503", ai: old, embeddingContent: vec });
    platform["https://www.instagram.com/reel/RESTORE/"] = { thumbnailUrl: "https://cdn.test/r.png" };
    files["https://cdn.test/r.png"] = { data: png, mime: "image/png" };

    // 7. YouTube, picture in place: never a file to get, so not asked.
    const yt = await insert({ originalUrl: "https://www.youtube.com/watch?v=abc", sourcePlatform: "youtube", ai: old, embeddingContent: vec });
    await db.update(schema.references).set({ thumbnailUrl: await picture(yt.id) }).where((await import("drizzle-orm")).eq(schema.references.id, yt.id));

    const result = await mod.sweepVideos({ budgetMs: 120_000, reinterpretWithinMs: 120_000, reinterpretLeft: 10 });
    expect(result.more).toBe(false);
    expect(result.checked).toBe(8);

    expect(asked).not.toContain("https://www.instagram.com/reel/OK/");
    expect(asked).not.toContain("https://www.youtube.com/watch?v=abc");

    const h = async (id: string) => ((await get(id)).metadata as { health?: { outcome: string; note: string | null; spent?: boolean } }).health;
    expect((await h(healthy.id))?.outcome).toBe("healthy");
    expect((await h(yt.id))?.outcome).toBe("kept");

    const g = await get(gone.id);
    expect((await h(gone.id))?.outcome).toBe("unreachable");
    expect(g.mediaKey).toBeNull();
    expect(g.status).toBe("understood");
    expect(g.ai.summary).toBe(old.summary);

    const w = await get(watch.id);
    expect((await h(watch.id))?.outcome).toBe("reinterpreted");
    expect(w.status).toBe("understood");
    expect(w.mediaMime).toBe("video/mp4");
    expect(w.ai.summary).not.toBe(old.summary);

    const f = await get(flaky.id);
    expect((await h(flaky.id))?.outcome).toBe("failed");
    // The note says why the run could not watch it (the download failed), though the row was rolled back.
    expect((await h(flaky.id))?.note).toMatch(/could not be watched again \(.+\)/);
    expect((await h(flaky.id))?.spent).toBe(true);
    expect((await h(yt.id))?.spent).toBeUndefined();
    expect(await mod.spentThisWeek()).toBeGreaterThanOrEqual(2);
    expect(f.status).toBe("understood");
    expect(f.ai.summary).toBe(old.summary);
    expect(f.mediaKey).toBeNull();

    const n = await get(fresh.id);
    expect((await h(fresh.id))?.outcome).toBe("reinterpreted");
    expect(n.status).toBe("understood");

    const wl = await get(wall.id);
    expect((await h(wall.id))?.outcome).toBe("unreachable");
    expect(wl.status).toBe("failed");
    expect(wl.ai.summary).toBeUndefined();

    const r = await get(restore.id);
    expect((await h(restore.id))?.outcome).toBe("kept");
    expect(r.status).toBe("understood");
    expect(r.ai.summary).toBe(old.summary);

    // Checked this week: a second pass finds nothing due.
    const again = await mod.sweepVideos({ budgetMs: 60_000, reinterpretWithinMs: 60_000, reinterpretLeft: 10 });
    expect(again.checked).toBe(0);

    const report = await mod.healthReport();
    expect(report.due).toBe(0);
    expect(report.totals.reinterpreted).toBe(2);
    expect(report.owner.map((o) => o.outcome).sort()).toEqual(["failed", "reinterpreted", "reinterpreted", "unreachable", "unreachable"]);
  }, 120_000);

  it("survives a suspended store: watches the video in memory, keeps the platform's picture, clears nothing it cannot confirm", async () => {
    const suspended = () => Promise.reject(new Error("Vercel Blob: This store has been suspended."));
    const real = { put: storage.put, get: storage.get, locate: storage.locate };
    // A reference whose picture and file were in the store before it was suspended…
    const before = await insert({ originalUrl: "https://www.instagram.com/reel/STORED/", ai: old, embeddingContent: vec, mediaKey: "references/s/media.mp4", mediaMime: "video/mp4", thumbnailUrl: "/api/media/references/s/thumbnail.jpg" });
    // …and one understood from its caption, its picture at the platform's (old) address.
    const caption = await insert({ originalUrl: "https://www.instagram.com/reel/CAPTION/", ai: old, embeddingContent: vec, thumbnailUrl: "https://cdn.test/old.jpg" });
    platform["https://www.instagram.com/reel/CAPTION/"] = { mediaUrl: "https://cdn.test/caption.mp4", thumbnailUrl: "https://cdn.test/new.jpg" };
    files["https://cdn.test/caption.mp4"] = { data: video, mime: "video/mp4" };
    files["https://cdn.test/new.jpg"] = { data: png, mime: "image/png" };
    Object.assign(storage, { put: suspended, get: suspended, locate: suspended });
    try {
      const result = await mod.sweepVideos({ budgetMs: 60_000, reinterpretWithinMs: 60_000, reinterpretLeft: 10 });
      expect(result.checked).toBe(2);
    } finally {
      Object.assign(storage, real);
    }
    const b = await get(before.id);
    expect((b.metadata as { health?: { outcome: string } }).health?.outcome).toBe("kept");
    expect(b.mediaKey).toBe("references/s/media.mp4");
    expect(b.thumbnailUrl).toBe("/api/media/references/s/thumbnail.jpg");

    const c = await get(caption.id);
    expect((c.metadata as { health?: { outcome: string } }).health?.outcome).toBe("reinterpreted");
    expect(c.status).toBe("understood");
    expect(c.ai.summary).not.toBe(old.summary);
    expect((c.metadata as { frames?: number }).frames).toBeGreaterThan(0);
    expect(c.thumbnailUrl).toBe("https://cdn.test/new.jpg");
    expect(c.mediaKey).toBeNull();
  }, 120_000);

  it("runs again anything that failed because storage refused it, whatever its kind", async () => {
    const site = await insert({ originalUrl: "https://example.com/campaign", sourcePlatform: "website", mediaType: "website", status: "failed", error: "Vercel Blob: This store has been suspended." });
    platform["https://example.com/campaign"] = { description: "A campaign page" };
    const result = await mod.sweepVideos({ budgetMs: 60_000, reinterpretWithinMs: 60_000, reinterpretLeft: 10 });
    expect(result.checked).toBe(1);
    const row = await get(site.id);
    expect(row.status).toBe("understood");
    expect((row.metadata as { health?: { outcome: string } }).health?.outcome).toBe("reinterpreted");
  }, 60_000);

  it("stops spending model calls at the weekly cap and leaves the rest for next week", async () => {
    const capped = await insert({ originalUrl: "https://www.instagram.com/reel/CAP/", status: "failed" });
    platform["https://www.instagram.com/reel/CAP/"] = { description: "caption", thumbnailUrl: "https://cdn.test/cap.png" };
    const result = await mod.sweepVideos({ budgetMs: 60_000, reinterpretWithinMs: 60_000, reinterpretLeft: 0 });
    expect(result.outcomes.deferred).toBe(1);
    const row = await get(capped.id);
    expect(row.status).toBe("failed");
    expect((row.metadata as { health?: { outcome: string } }).health?.outcome).toBe("deferred");
  });

  it("lists for an agent what still needs an understanding, and only the caller's", async () => {
    const { runAs } = await import("@/server/tenant");
    const { pendingUnderstanding } = await import("@/server/references");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM "references"`);
    const failed = await insert({ originalUrl: "https://www.instagram.com/reel/P1/", status: "failed", error: "Fetch failed" });
    const caption = await insert({ originalUrl: "https://www.instagram.com/reel/P2/", ai: old, content: { description: "Only the caption" } });
    await insert({ originalUrl: "https://www.instagram.com/reel/P3/", ai: old, metadata: { frames: 8 } });
    await insert({ originalUrl: "https://www.instagram.com/reel/P4/", ai: old, content: { transcript: "Heard" } });
    const offline = await insert({ originalUrl: "https://www.instagram.com/reel/P5/", ai: old, metadata: { frames: 8, health: { outcome: "unreachable", checkedAt: new Date().toISOString(), note: null } } });
    const [{ id: other }] = await db.insert(schema.users).values({ email: "other@test", passwordHash: "x" }).returning({ id: schema.users.id });
    await db.insert(schema.references).values({ userId: other, originalUrl: "https://www.instagram.com/reel/THEIRS/", sourcePlatform: "instagram", mediaType: "video", status: "failed" });

    const list = await runAs(owner, () => pendingUnderstanding());
    expect(list.map((r) => [r.id, r.why])).toEqual([
      [failed.id, "failed"],
      [offline.id, "offline"],
      [caption.id, "not_watched"],
    ]);
    expect(list.find((r) => r.id === caption.id)?.caption).toBe("Only the caption");
    expect((await runAs(other, () => pendingUnderstanding())).map((r) => r.url)).toEqual(["https://www.instagram.com/reel/THEIRS/"]);
  });

  it("with an agent's understanding and transcript, calls neither the Brain's model nor its transcriber", async () => {
    const router = await import("@/server/ai/router");
    const llm = vi.spyOn(router, "getLLM");
    const transcriber = vi.spyOn(router, "getTranscriber");
    const { processReference } = await import("@/server/pipeline/ingest");
    const { ProvidedUnderstandingSchema } = await import("@/server/ai/schemas");
    const reading = ProvidedUnderstandingSchema.parse((await import("./fixtures/understanding")).understanding);
    const ref = await insert({ originalUrl: "https://www.instagram.com/reel/AGENT/", status: "queued" });
    platform["https://www.instagram.com/reel/AGENT/"] = { mediaUrl: "https://cdn.test/agent.mp4", thumbnailUrl: "https://cdn.test/agent.png" };
    files["https://cdn.test/agent.mp4"] = { data: video, mime: "video/mp4" };
    files["https://cdn.test/agent.png"] = { data: png, mime: "image/png" };
    const done = await processReference(ref.id, { understanding: reading, model: "muse", transcript: "O que se ouve" });
    expect(done.status).toBe("understood");
    expect((done.ai as { model?: string }).model).toBe("muse");
    expect(done.content.transcript).toBe("O que se ouve");
    expect(llm).not.toHaveBeenCalled();
    expect(transcriber).not.toHaveBeenCalled();
    llm.mockRestore();
    transcriber.mockRestore();
  });
});
