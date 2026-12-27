import { NextRequest } from "next/server";
import { intParam, parseBody, captureBody } from "@/server/validate";
import { withAuth, bad } from "@/server/http";
import { captureInput, toPublic } from "@/server/references";
import { browse } from "@/server/search";
import { ProvidedUnderstandingSchema } from "@/server/ai/schemas";
import { processReference } from "@/server/pipeline/ingest";

export const runtime = "nodejs";
// Inline processing runs in `after()`; the function must live long enough to understand a video.
export const maxDuration = 300;

/** GET /api/references — browse with filters (`area`, and `done=1|0` for places and AI ideas). */
export const GET = withAuth(async (req: NextRequest) => {
  const p = req.nextUrl.searchParams;
  const rows = await browse(
    {
      status: p.get("status") ?? undefined,
      platform: p.get("platform") ?? undefined,
      subject: p.get("subject") ?? undefined,
      format: p.get("format") ?? undefined,
      principle: p.get("principle") ?? undefined,
      tag: p.get("tag") ?? undefined,
      brand: p.get("brand") ?? undefined,
      collectionId: p.get("collection") ?? undefined,
      mediaType: p.get("mediaType") ?? undefined,
      area: p.get("area") ?? undefined,
      done: p.get("done") === "1" || p.get("done") === "true" ? true : p.get("done") === "0" || p.get("done") === "false" ? false : undefined,
    },
    intParam(p.get("limit"), 60, 200),
    Math.max(0, Number.parseInt(p.get("offset") ?? "0", 10) || 0),
  );
  return Response.json({ references: rows.map(toPublic) });
});

/**
 * POST /api/references { input: url | text, note?, collectionId?, understanding?, model?, transcript? } —
 * capture anything. With `understanding` (an agent that read the material itself, held to the
 * schema the model is), the Brain uses it instead of its own model call and runs every other step
 * now: the answer carries the finished reference. A duplicate is returned as it is; re-understand
 * one with POST /api/references/:id/understanding.
 */
export const POST = withAuth(async (req: NextRequest) => {
  const parsed = await parseBody(req, captureBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  if (!body.input?.trim()) return bad("`input` is required (a URL or a piece of text)");
  let provided: ReturnType<typeof ProvidedUnderstandingSchema.parse> | null = null;
  if (body.understanding) {
    const check = ProvidedUnderstandingSchema.safeParse(body.understanding);
    if (!check.success) return bad(`Invalid understanding — ${check.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
    provided = check.data;
  }
  const { reference, duplicate } = await captureInput(body.input, { note: body.note, collectionId: body.collectionId, defer: Boolean(provided) });
  if (duplicate || !provided) return Response.json({ reference: toPublic(reference), duplicate }, { status: duplicate ? 200 : 201 });
  const done = await processReference(reference.id, { understanding: provided, model: body.model?.trim() || "external", transcript: body.transcript });
  return Response.json({ reference: toPublic(done), duplicate }, { status: done.status === "understood" ? 201 : 422 });
});
