"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");
const { createKnowledge } = require("../../runtime/knowledge");
const { createKnowledgeHttpHandler, PREFIX } = require("../handler");
const revision = "a".repeat(40);
const file = (relativePath, content) => ({relativePath, content, hash: createHash("sha256").update(content).digest("hex")});
async function fixture(t, change = () => {}) {
  const db = new DatabaseSync(":memory:");
  const knowledge = createKnowledge(db, { vectorAdapter: { async replace() {}, async search() { return []; }, mode: "test" } });
  await knowledge.index("sample-docs", [file("README.md", "Oranges are a synthetic fixture for testing Project Brain.")], revision);
  await knowledge.index("other-docs", [file("README.md", "Oranges are synthetic private evidence.")], "b".repeat(40));
  const state = { enabled: true, proof: 1 };
  const options = { knowledge, authenticate: async token => token === "fixture-token" && state.enabled ? {verified:true,subject:"fixture-only",clientId:"fixture-http"} : null,
    authorizeSource: async (identity, source) => identity.subject === "fixture-only" && source === "sample-docs" && state.enabled ? state.proof : null };
  change(options, state);
  const server = createServer(createKnowledgeHttpHandler(options)); server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); db.close(); });
  const endpoint = `http://127.0.0.1:${server.address().port}${PREFIX}`;
  const { createProjectBrainClient } = await import("../../sdk/client.mjs");
  const client = createProjectBrainClient({ endpoint, getCredential: async () => "fixture-token", allowInsecureLoopback: true });
  return { endpoint, client, state, createProjectBrainClient };
}
test("real loopback HTTP SDK capabilities, FTS search and exact revision page", async t => {
  const { client } = await fixture(t);
  assert.deepEqual(await client.capabilities(), { version: "1", readOnly: true, operations: ["search", "page"] });
  const result = await client.search({source:"sample-docs",query:"Oranges"});
  assert.equal(result.revision, revision); assert.equal(result.matches.length, 1); assert.match(result.matches[0].excerpt, /Oranges/);
  const page = await client.page({source:result.source,path:result.matches[0].path,revision:result.revision});
  assert.match(page.text, /synthetic fixture/); assert.equal(page.revision, revision); assert.equal(page.path,result.matches[0].path);
});
test("source denial, stale revision, traversal and forged identity fail closed", async t => {
  const { client, state } = await fixture(t);
  for (const input of [{source:"other-docs",query:"Oranges"},{source:"sample-docs",query:"Oranges",identity:{verified:true}},{source:"sample-docs",query:"x".repeat(1001)}]) await assert.rejects(client.search(input), e => e.status === 403);
  for (const input of [{source:"sample-docs",path:"sample-docs/../other-docs/README.md",revision},{source:"sample-docs",path:"sample-docs/README.md",revision:"b".repeat(40)}]) await assert.rejects(client.page(input), e => e.status === 403);
  state.enabled = false; await assert.rejects(client.capabilities(), e => e.status === 401);
});
test("mid-search revocation withholds results", async t => {
  const { client } = await fixture(t, (options,state) => { const search = options.knowledge.search; options.knowledge.search = async (...args) => { const output = await search(...args); state.proof = 2; return output; }; });
  await assert.rejects(client.search({source:"sample-docs",query:"Oranges"}), e => e.status === 403);
});
test("HTTP verb/type/body/unknown route and missing credential are bounded and generic", async t => {
  const { endpoint } = await fixture(t);
  const url = `${endpoint}/search`; const headers = { Authorization: "Bearer fixture-token", "Content-Type": "application/json" };
  assert.equal((await fetch(url)).status,405);
  assert.equal((await fetch(url,{method:"POST",body:"{}"})).status,415);
  assert.equal((await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})).status,401);
  assert.equal((await fetch(url,{method:"POST",headers,body:"{"})).status,400);
  assert.equal((await fetch(url,{method:"POST",headers,body:"x".repeat(16385)})).status,413);
  assert.equal((await fetch(`${url}?token=fixture-token`,{method:"POST",headers,body:"{}"})).status,404);
  const response = await fetch(url,{method:"POST",headers:{...headers,Authorization:"Bearer bad-token"},body:"{}"});
  assert.equal(response.status,401); assert.equal(response.headers.get("cache-control"),"no-store"); assert.doesNotMatch(await response.text(), /bad-token|fixture-token/);
});
test("timeout and cancellation return no evidence", async t => {
  const { client } = await fixture(t, options => { options.timeoutMs = 100; options.knowledge.search = async (_s,_q,{signal}) => { await new Promise(resolve => signal.addEventListener("abort",resolve,{once:true})); return {status:"retrieval-only",citations:[]}; }; });
  await assert.rejects(client.search({source:"sample-docs",query:"Oranges"}), e => e.status === 503);
  const c = new AbortController(); c.abort(); await assert.rejects(client.capabilities({signal:c.signal}), e => e.code === "cancelled");
});
test("SDK prevents credential-bearing redirect, implicit endpoint and unapproved HTTP", async t => {
  const { createProjectBrainClient, endpoint } = await fixture(t);
  for (const bad of [endpoint, "https://user:pass@example.invalid/api/knowledge/v1", "https://example.invalid/api/knowledge/v1?token=x", "https://example.invalid/other"]) assert.throws(() => createProjectBrainClient({endpoint:bad,getCredential:async()=>"fixture-token"}));
  assert.throws(() => createProjectBrainClient({endpoint}));
  const redirect = createServer((_req,res) => { res.writeHead(302,{Location:"https://example.invalid/never-contact"}); res.end(); }); redirect.listen(0,"127.0.0.1"); await once(redirect,"listening");
  t.after(() => new Promise(resolve => redirect.close(resolve)));
  const client = createProjectBrainClient({endpoint:`http://127.0.0.1:${redirect.address().port}${PREFIX}`,allowInsecureLoopback:true,getCredential:async()=>"fixture-token"});
  await assert.rejects(client.capabilities(), e => e.code === "unavailable" && !e.message.includes("fixture-token"));
});
