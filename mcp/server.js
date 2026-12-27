"use strict";

const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { registerKnowledgeTools } = require("./knowledge-tools");

// The approved host must provide real authenticated identity and source policy.
// There is deliberately no production executable with a permissive default.
function createKnowledgeMcpServer(options) {
  const server = new McpServer({ name: "project-brain-knowledge", version: "0.1.0" }, { maxToolInputElements: 16 });
  registerKnowledgeTools(server, options);
  return server;
}

async function connectLocalStdio(options) {
  const server = createKnowledgeMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}

module.exports = { createKnowledgeMcpServer, connectLocalStdio };
