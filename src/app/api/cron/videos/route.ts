import { NextRequest, after } from "next/server";
import { healthReport, spentWithin, sweepVideos } from "@/server/health";
import { authorizedUser } from "@/server/auth";
import { ownerId } from "@/server/tenant";
import { withBase } from "@/lib/base-path";

export const runtime = "nodejs";
// A pass checks for ~200 s and starts a full pipeline run only in its first 90 s, so it ends inside this.
export const maxDuration = 300;

/**
 * Pipeline runs the routine may spend, across every library: in any seven days, and in any day. The
 * daily share is small because on Gemini's free tier (20 requests a day) the routine would otherwise
 * use up what the day's captures need; raise it once billing is on.
 */
const WEEKLY_REINTERPRET = count(process.env.BRAIN_WEEKLY_REINTERPRET, 60);
/** 0 leaves every re-understanding to an agent (pending_references), and the check only looks. */
const DAILY_REINTERPRET = count(process.env.BRAIN_DAILY_REINTERPRET, 3);
const MAX_PASSES = 100;

/**
 * GET /api/cron/videos — the check of videos that went offline (server/health.ts). Each video is
 * checked once a week; the run itself is daily.
 *
 * Vercel Cron calls it every morning (vercel.json) with `Authorization: Bearer $CRON_SECRET`; the
 * owner may call it too. It answers 202 at once and works in the background; when time runs out
 * with videos left, it calls itself for another pass. Vercel stops a function that calls itself
 * too many times in a row (508), so whatever a day's chain leaves is the next day's start: only
 * videos not checked in six days are due. `?report=1` answers what the last week found.
 */
export async function GET(req: NextRequest): Promise<Response> {
  if (!(await allowed(req))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (req.nextUrl.searchParams.get("report") === "1") return Response.json(await healthReport());

  const pass = whole(req.nextUrl.searchParams.get("pass"), 0);
  const credentials = pick(req.headers, ["authorization", "cookie"]);
  after(async () => {
    // Counted from the records each pass, so daily runs share one weekly allowance.
    const left = Math.max(0, Math.min(WEEKLY_REINTERPRET - (await spentWithin(24 * 7)), DAILY_REINTERPRET - (await spentWithin(24))));
    const result = await sweepVideos({ budgetMs: 200_000, reinterpretWithinMs: 90_000, reinterpretLeft: left });
    console.log(`[health] pass ${pass}: ${JSON.stringify({ ...result, left: left - result.reinterpreted })}`);
    if (!result.more || result.checked === 0 || pass + 1 >= MAX_PASSES) return;
    const next = new URL(withBase("/api/cron/videos"), req.nextUrl.origin);
    next.searchParams.set("pass", String(pass + 1));
    const res = await fetch(next, { headers: credentials }).catch((err: unknown) => err);
    if (!(res instanceof Response) || res.status !== 202) console.warn(`[health] pass ${pass + 1} did not start (${res instanceof Response ? res.status : String(res)}); tomorrow's run picks up the rest`);
  });
  return Response.json({ started: true, pass }, { status: 202 });
}

function count(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw?.trim() && Number.isInteger(n) && n >= 0 ? n : fallback;
}

async function allowed(req: NextRequest): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (secret && same(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return true;
  const uid = await authorizedUser(req);
  return uid !== null && uid === (await ownerId());
}

function whole(value: string | null, fallback: number): number {
  const n = Number(value);
  return value !== null && Number.isInteger(n) && n >= 0 ? n : fallback;
}

function pick(headers: Headers, names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const v = headers.get(name);
    if (v) out[name] = v;
  }
  return out;
}

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
