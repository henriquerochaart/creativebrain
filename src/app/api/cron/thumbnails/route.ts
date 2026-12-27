import { NextRequest, after } from "next/server";
import { sweepThumbnails, thumbnailReport } from "@/server/thumbnails";
import { cronAllowed, passOn, whole } from "@/server/cron";
import { withBase } from "@/lib/base-path";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_PASSES = 30;

/**
 * GET /api/cron/thumbnails — fetches again, from the platforms, every thumbnail not yet in Postgres
 * (server/thumbnails.ts). Vercel Cron calls it daily; the owner may too. Answers 202 and works in
 * the background, calling itself for another pass while pictures keep coming in. `?report=1`
 * answers how far it has come.
 */
export async function GET(req: NextRequest): Promise<Response> {
  if (!(await cronAllowed(req))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (req.nextUrl.searchParams.get("report") === "1") return Response.json(await thumbnailReport());

  const pass = whole(req.nextUrl.searchParams.get("pass"), 0);
  const credentials = passOn(req.headers);
  after(async () => {
    const result = await sweepThumbnails({ budgetMs: 230_000 });
    console.log(`[thumbnails] pass ${pass}: ${JSON.stringify(result)}`);
    // Only while pictures keep coming in: a pass that stored none would just ask again.
    if (!result.more || result.stored === 0 || pass + 1 >= MAX_PASSES) return;
    const next = new URL(withBase("/api/cron/thumbnails"), req.nextUrl.origin);
    next.searchParams.set("pass", String(pass + 1));
    const res = await fetch(next, { headers: credentials }).catch((err: unknown) => err);
    if (!(res instanceof Response) || res.status !== 202) console.warn(`[thumbnails] pass ${pass + 1} did not start (${res instanceof Response ? res.status : String(res)}); tomorrow's run picks up the rest`);
  });
  return Response.json({ started: true, pass }, { status: 202 });
}
