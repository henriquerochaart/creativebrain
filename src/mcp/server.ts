/**
 * Brain — local MCP server (stdio), for clients that run tools on this machine. Hosted agents
 * (Muse, Claude, ChatGPT) connect to the remote endpoint instead: `<app>/api/mcp`, with the agent
 * key from Ajustes. Both serve the same tools (`tools.ts`).
 *
 *   BRAIN_URL=https://… BRAIN_API_KEY=<agent key from Ajustes, or BRAIN_API_KEY> npm run mcp
 *
 * Claude Desktop / Claude Code config:
 *   { "mcpServers": { "brain": { "command": "npx", "args": ["tsx", "src/mcp/server.ts"], "env": { "BRAIN_URL": "...", "BRAIN_API_KEY": "..." } } } }
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerBrainTools } from "./tools";

const BRAIN_URL = (process.env.BRAIN_URL ?? "http://localhost:3000").replace(/\/$/, "");
const BRAIN_API_KEY = process.env.BRAIN_API_KEY ?? "";

const server = new McpServer({ name: "brain", version: "0.2.0" });
registerBrainTools(
  server,
  (path, init = {}) =>
    fetch(`${BRAIN_URL}${path}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(BRAIN_API_KEY ? { authorization: `Bearer ${BRAIN_API_KEY}` } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  BRAIN_URL,
);

await server.connect(new StdioServerTransport());
