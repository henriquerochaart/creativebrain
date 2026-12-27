/**
 * Thumbnails in Postgres, against a real database, with the platforms and downloads stubbed:
 *
 *   TEST_DATABASE_URL=postgres://brain:brain@localhost:5432/brain npx vitest run tests/pictures.db.test.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-pictures-"));
if (url) {
  Object.assign(process.env, {
    DATABASE_URL: url,
    LLM_PROVIDER: "mock",
    EMBEDDING_PROVIDER: "mock",
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: path.join(dir, "storage"),
  });
}

const platform: Record<string, string | null> = {};
const files: Record<string, { data: Buffer; mime: string }> = {};
vi.mock("@/server/connectors", () => ({
  resolveUrl: async (u: string) => ({
    platform: "instagram",
    mediaType: "video",
    canonicalUrl: u,
    metadata: {},
    thumbnailUrl: platform[u] ?? null,
    warnings: platform[u] ? [] : ["Login wall"],
  }),
}));
vi.mock("@/server/pipeline/media", async (orig) => ({
  ...(await orig<typeof import("@/server/pipeline/media")>()),
  downloadFile: async (u: string) => files[u] ?? null,
}));

describe.skipIf(!url)("thumbnails in Postgres (database)", () => {
  let db: typeof import("@/server/db/client").db;
  let schema: typeof import("@/server/db/schema");
  let owner: string;
  let big: Buffer;

  beforeAll(async () => {
    db = (await import("@/server/db/client")).db;
    schema = await import("@/server/db/schema");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`TRUNCATE "references", users CASCADE`);
    [{ id: owner }] = await db.insert(schema.users).values({ email: "pictures@test", passwordHash: "x", isOwner: true }).returning({ id: schema.users.id });
    // A 2000×1500 photo-like picture: noise, so it does not compress to nothing.
    const { createCanvas } = await import("@napi-rs/canvas");
    const canvas = createCanvas(2000, 1500);
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(2000, 1500);
    let seed = 7;
    for (let i = 0; i < img.data.length; i++) img.data[i] = i % 4 === 3 ? 255 : (seed = (seed * 1103515245 + 12345) % 2147483648) % 256;
    ctx.putImageData(img, 0, 0);
    big = Buffer.from(await canvas.encode("png"));
  });

  async function insert(values: Partial<import("@/server/db/schema").NewReference>) {
    const [row] = await db.insert(schema.references).values({ userId: owner, sourcePlatform: "instagram", mediaType: "video", title: "t", status: "understood", ...values }).returning();
    return row;
  }
  async function objects(id: string) {
    const { eq } = await import("drizzle-orm");
    return db.select({ key: schema.mediaObjects.key, mime: schema.mediaObjects.mime, bytes: schema.mediaObjects.bytes }).from(schema.mediaObjects).where(eq(schema.mediaObjects.referenceId, id));
  }

  it("keeps a thumbnail in Postgres, smaller, and a video with the driver", async () => {
    const { getStorage, getFiles } = await import("@/server/storage");
    const ref = await insert({});
    const thumb = await getStorage().put(`references/${ref.id}/thumbnail.png`, big, "image/png");
    expect(thumb.url).toContain(`/api/media/references/${ref.id}/thumbnail.png`);
    const [row] = await objects(ref.id);
    expect(row).toMatchObject({ key: `references/${ref.id}/thumbnail.png`, mime: "image/webp" });
    expect(row.bytes).toBeLessThan(big.length);
    expect(await getFiles().get(`references/${ref.id}/thumbnail.png`)).toBeNull();
    expect((await getStorage().get(`references/${ref.id}/thumbnail.png`))?.mime).toBe("image/webp");
    expect(await getStorage().locate!(`references/${ref.id}/thumbnail.png`)).toContain("/api/media/");

    await getStorage().put(`references/${ref.id}/media.mp4`, Buffer.from("not really a video"), "video/mp4");
    expect(await objects(ref.id)).toHaveLength(1);
    expect(await getFiles().get(`references/${ref.id}/media.mp4`)).not.toBeNull();

    // Goes with its reference.
    const { eq } = await import("drizzle-orm");
    await db.delete(schema.references).where(eq(schema.references.id, ref.id));
    expect(await objects(ref.id)).toHaveLength(0);
  });

  it("fetches lost thumbnails again from the platform, and waits a week on one it cannot get", async () => {
    const { sweepThumbnails, thumbnailReport } = await import("@/server/thumbnails");
    const lost = await insert({ originalUrl: "https://www.instagram.com/reel/lost/", thumbnailUrl: "/api/media/references/x/thumbnail.jpg" });
    const walled = await insert({ originalUrl: "https://www.instagram.com/reel/walled/" });
    const idea = await insert({ mediaType: "text", sourcePlatform: "text" });
    platform["https://www.instagram.com/reel/lost/"] = "https://cdn.example/lost.jpg";
    files["https://cdn.example/lost.jpg"] = { data: big, mime: "image/png" };

    const first = await sweepThumbnails({ budgetMs: 60_000 });
    expect(first).toMatchObject({ checked: 2, stored: 1, failed: 1, more: false });
    expect(await objects(lost.id)).toHaveLength(1);
    expect(await objects(idea.id)).toHaveLength(0);
    const { eq } = await import("drizzle-orm");
    const [after] = await db.select().from(schema.references).where(eq(schema.references.id, lost.id));
    expect(after.thumbnailUrl).toContain(`/api/media/references/${lost.id}/thumbnail.`);
    const [waiting] = await db.select().from(schema.references).where(eq(schema.references.id, walled.id));
    expect((waiting.metadata.thumbnailTry as { reason: string }).reason).toContain("Login wall");

    // Nothing is due again until next week.
    expect(await sweepThumbnails({ budgetMs: 60_000 })).toMatchObject({ checked: 0 });
    expect(await thumbnailReport()).toMatchObject({ withAddress: 2, inDatabase: 1, due: 0, waiting: 1 });
  });
});
