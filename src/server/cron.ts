import type { NextRequest } from "next/server";
import { authorizedUser } from "./auth";
import { ownerId } from "./tenant";

/** The routines under /api/cron answer Vercel Cron (`Bearer $CRON_SECRET`) and the owner. */
export async function cronAllowed(req: NextRequest): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (secret && same(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return true;
  const uid = await authorizedUser(req);
  return uid !== null && uid === (await ownerId());
}

/** The headers a routine passes on when it calls itself for another pass. */
export function passOn(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ["authorization", "cookie"]) {
    const v = headers.get(name);
    if (v) out[name] = v;
  }
  return out;
}

export function whole(value: string | null, fallback: number): number {
  const n = Number(value);
  return value !== null && Number.isInteger(n) && n >= 0 ? n : fallback;
}

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
