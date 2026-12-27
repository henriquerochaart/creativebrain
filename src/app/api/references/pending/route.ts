import type { NextRequest } from "next/server";
import { withAuth } from "@/server/http";
import { pendingUnderstanding } from "@/server/references";
export const runtime = "nodejs";

/**
 * GET /api/references/pending?limit= — references waiting for an understanding: failed, or videos the
 * Brain never watched. An agent that watches them answers with POST /api/references/:id/understanding,
 * so the Brain's own model is not called.
 */
export const GET = withAuth(async (req: NextRequest) => {
  const limit = Number(req.nextUrl.searchParams.get("limit")) || 20;
  return Response.json({ references: await pendingUnderstanding(limit) });
});
