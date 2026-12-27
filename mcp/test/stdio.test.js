"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

test("official MCP stdio client handshake, tool discovery, authorized call and denial", { timeout: 20000 }, async () => {
  const client = new Client({ name: "project-brain-local-smoke", version: "0.1.0" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, "fixture-server.js")], stderr: "pipe" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), ["wiki_page", "wiki_search"]);
    assert(tools.every(t => t.annotations.readOnlyHint === true));
    assert(tools.every(t => !Object.keys(t.inputSchema.properties).some(k => ["identity", "token", "principalId", "role"].includes(k))));
    const search = await client.callTool({ name: "wiki_search", arguments: { source: "sample-docs", query: "oranges" } });
    assert(!search.isError, JSON.stringify(search));
    assert(search.structuredContent.matches.some(m => m.path === "sample-docs/README.md" && m.excerpt.includes("Oranges")));
    const hit = search.structuredContent.matches[0];
    const page = await client.callTool({ name: "wiki_page", arguments: { source: "sample-docs", path: hit.path, revision: hit.revision } });
    assert(!page.isError, JSON.stringify(page));
    assert(page.structuredContent.text.includes("synthetic fixture"));
    const denied = await client.callTool({ name: "wiki_search", arguments: { source: "other-docs", query: "oranges" } });
    assert(denied.isError);
    assert(!JSON.stringify(denied).includes("confidential"));
    const spoof = await client.callTool({ name: "wiki_search", arguments: { source: "sample-docs", query: "oranges", identity: { verified: true, subject: "spoof" } } });
    assert(spoof.isError);
  } finally {
    await client.close();
  }
});
