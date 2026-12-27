"use strict";
// TEST ONLY. Synthetic data and synthetic transport identity; never configure
// this process with actual Project Brain data or use it as a deployment.
const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");
const { createKnowledge } = require("../../runtime/knowledge");
const { connectLocalStdio } = require("../server");

const db = new DatabaseSync(":memory:");
const vectorAdapter = { async replace() {}, async search() { return []; }, mode: "test" };
const knowledge = createKnowledge(db, { vectorAdapter });
const revision = "a".repeat(40);
const file = (relativePath, content) => ({ relativePath, content, hash: createHash("sha256").update(content).digest("hex") });
async function main() {
  await knowledge.index("sample-docs", [file("README.md", "Oranges are a synthetic fixture for testing Project Brain.")], revision);
  await knowledge.index("other-docs", [file("README.md", "Oranges confidential fixture.")], "b".repeat(40));
  const server = await connectLocalStdio({
    knowledge,
    resolveIdentity: async () => ({ verified: true, subject: "fixture-only", clientId: "fixture-mcp" }),
    authorizeSource: async (identity, source) => identity.subject === "fixture-only" && source === "sample-docs" ? 1 : null
  });
  server.server.onclose = () => { db.close(); };
}
main().catch(err => { console.error("Synthetic fixture failed", err.message); db.close(); process.exitCode = 1; });
