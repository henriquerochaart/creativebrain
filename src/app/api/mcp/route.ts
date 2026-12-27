import { NextRequest } from "next/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authorizedUser } from "@/server/auth";
import { publicOrigin } from "@/server/origin";
import { env } from "@/server/env";
import { registerBrainTools, type BrainCall } from "@/mcp/tools";
import * as search from "../search/route";
import * as references from "../references/route";
import * as pending from "../references/pending/route";
import * as reference from "../references/[id]/route";
import * as similar from "../references/[id]/similar/route";
import * as understanding from "../references/[id]/understanding/route";
import * as think from "../think/route";
import * as collections from "../collections/route";
import * as collectionItems from "../collections/[id]/items/route";
import * as principles from "../creative-principles/route";
import * as assist from "../assist/route";
import * as moodboards from "../moodboards/route";
import * as discover from "../discover/route";
import * as projects from "../projects/route";
import * as projectOutput from "../projects/[id]/output/route";
import * as projectReferences from "../projects/[id]/references/route";

export const runtime = "nodejs";
// A tool that saves a video with the agent's understanding runs the rest of the pipeline before it answers.
export const maxDuration = 300;

/**
 * /api/mcp — the Brain as a remote MCP server (streamable HTTP, stateless, JSON answers), for hosted
 * agents such as Muse. Credential: the account's agent key from Ajustes as `Authorization: Bearer`
 * (or `?token=` for clients that only take an address), BRAIN_API_KEY for the owner, or a session.
 *
 * Each tool calls the Brain's own API handlers in this same request (no second trip over the
 * network), carrying the caller's credential, so validation, quotas and the per-account library are
 * exactly the API's.
 */
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const ROUTES: [method: string, pattern: RegExp, handler: Handler][] = [
  ["GET", /^\/api\/search$/, search.GET],
  ["GET", /^\/api\/references$/, references.GET],
  ["POST", /^\/api\/references$/, references.POST],
  ["GET", /^\/api\/references\/pending$/, pending.GET],
  ["GET", /^\/api\/references\/(?<id>[^/]+)$/, reference.GET],
  ["PATCH", /^\/api\/references\/(?<id>[^/]+)$/, reference.PATCH],
  ["GET", /^\/api\/references\/(?<id>[^/]+)\/similar$/, similar.GET],
  ["POST", /^\/api\/references\/(?<id>[^/]+)\/understanding$/, understanding.POST],
  ["POST", /^\/api\/think$/, think.POST],
  ["GET", /^\/api\/collections$/, collections.GET],
  ["POST", /^\/api\/collections$/, collections.POST],
  ["POST", /^\/api\/collections\/(?<id>[^/]+)\/items$/, collectionItems.POST],
  ["GET", /^\/api\/creative-principles$/, principles.GET],
  ["POST", /^\/api\/assist$/, assist.POST],
  ["POST", /^\/api\/moodboards$/, moodboards.POST],
  ["GET", /^\/api\/discover$/, discover.GET],
  ["GET", /^\/api\/projects$/, projects.GET],
  ["GET", /^\/api\/projects\/(?<id>[^/]+)\/output$/, projectOutput.GET],
  ["POST", /^\/api\/projects\/(?<id>[^/]+)\/references$/, projectReferences.POST],
] as [string, RegExp, Handler][];

function inProcess(req: NextRequest): BrainCall {
  // The caller's credential, as a header every handler reads (a `?token=` works on /api/mcp only).
  const headers = new Headers({ "content-type": "application/json" });
  for (const h of ["authorization", "x-api-key", "cookie"]) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  const token = req.nextUrl.searchParams.get("token");
  if (!headers.has("authorization") && token) headers.set("authorization", `Bearer ${token}`);

  return async (path, init = {}) => {
    const url = new URL(`${env.basePath}${path}`, req.nextUrl.origin);
    const route = url.pathname.slice(env.basePath.length);
    const method = init.method ?? "GET";
    for (const [m, pattern, handler] of ROUTES) {
      const match = m === method ? pattern.exec(route) : null;
      if (!match) continue;
      const body = init.body === undefined ? undefined : JSON.stringify(init.body);
      const params = Object.fromEntries(Object.entries(match.groups ?? {}).map(([k, v]) => [k, decodeURIComponent(v)]));
      return handler(new NextRequest(url, { method, headers, body }), { params: Promise.resolve(params) });
    }
    return Response.json({ error: `No such call: ${method} ${route}` }, { status: 404 });
  };
}

async function handle(req: NextRequest): Promise<Response> {
  if (!(await authorizedUser(req))) {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized: send the agent key from Brain → Ajustes as Authorization: Bearer <key>." }, id: null },
      { status: 401, headers: { "www-authenticate": 'Bearer realm="brain"' } },
    );
  }
  const server = new McpServer({ name: "brain", version: "0.2.0" }, { instructions: INSTRUCTIONS });
  registerBrainTools(server, inProcess(req), `${await publicOrigin()}${env.basePath}`);
  // Stateless: one server and transport per request, answers as plain JSON (no stream to hold open).
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    void server.close();
  }
}

const INSTRUCTIONS = [
  "The Brain is the user's private library of creative references (ads, campaigns, videos, sites, ideas), each one understood: what it is, why it matters, its mechanism, principles and categories.",
  "To save a video or link: save_reference with the URL. If you have watched it, pass your own `understanding` (call brain_vocabulary once for the subjects, formats and principles to choose from) and `collections` to file it; otherwise the Brain watches and understands it itself.",
  "pending_references lists what still needs an understanding (failed, or videos the Brain never watched): watch each and answer with understand_reference. With your understanding, pass the `transcript` too; the Brain then calls no model of its own.",
  "Never invent an understanding for material you have not seen. To find references: search_references or think.",
].join(" ");

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
