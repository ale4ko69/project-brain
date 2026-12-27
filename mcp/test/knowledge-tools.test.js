"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createKnowledgeTools } = require("../knowledge-tools");
const ref = "a".repeat(40);
const source = "sample-docs";
const path = source + "/page.md";
const identity = { verified: true, subject: "user", clientId: "mcp", role: "member" };
const citation = { path, title: "Page", ref, excerpt: "Example evidence", channels: ["fts"] };
const page = { path, ref, text: "Synthetic page", kind: "indexed-snapshot", snapshotLineStart: 1, snapshotLineEnd: 1, truncated: false };
const searchArgs = { source, query: "Evidence", limit: 2 };
const pageArgs = { source, path, revision: ref };
const fail = (result) => { assert.equal(result.isError, true); assert.deepEqual(result.content, [{ type: "text", text: "Indexed knowledge is unavailable or not authorized." }]); assert.equal(result.structuredContent, undefined); };
function fixture() {
  const state = { identity, proof: 1, revision: ref, ready: true, calls: [], abort: new AbortController(), citations: [citation], page };
  const knowledge = {
    checkpoint: { get() { return { state: state.ready ? "ready" : "building", ref: state.revision }; } },
    async search(slug, query, opts) {
      state.calls.push("search");
      assert.equal(slug, source);
      if (state.onSearch) await state.onSearch(opts);
      return { status: "retrieval-only", citations: state.citations, answer: "Do not expose this backend field" };
    },
    async readIndexedFile(slug, requestedPath, revision) {
      state.calls.push("page"); assert.equal(slug, source); assert.equal(requestedPath, path); assert.equal(revision, ref);
      if (state.onPage) await state.onPage();
      return state.page;
    }
  };
  const options = { knowledge, resolveIdentity: async () => state.identity, authorizeSource: async (id, slug) =>
    id.verified && slug === source ? state.proof : null };
  return { state, options, tools: createKnowledgeTools(options) };
}
test("constructor rejects missing authentication, source policy, or snapshot API", () => {
  const { options } = fixture();
  for (const key of ["resolveIdentity", "authorizeSource", "knowledge"]) assert.throws(() => createKnowledgeTools({ ...options, [key]: undefined }));
});
test("returns bounded citation and snapshot evidence", async () => {
  const { tools, state } = fixture();
  const result = await tools.wikiSearch(searchArgs);
  assert.deepEqual(result.structuredContent, { source, revision: ref, matches: [{ path, title: "Page", revision: ref, excerpt: citation.excerpt, channels: ["fts"] }] });
  assert(!JSON.stringify(result).includes("backend field"));
  assert.deepEqual((await tools.wikiPage(pageArgs)).structuredContent, { source, revision: ref, path, text: page.text, snapshotLineStart: 1, snapshotLineEnd: 1, truncated: false });
  assert.deepEqual(state.calls, ["search", "page"]);
});
test("denies missing verified identity or invalid grant before backend reads", async () => {
  const { tools, state } = fixture();
  for (const id of [null, { ...identity, verified: false }, { verified: true, subject: "user" }, { ...identity, subject: "" }]) {
    state.identity = id;
    fail(await tools.wikiSearch(searchArgs));
    fail(await tools.wikiPage(pageArgs));
  }
  state.identity = identity;
  for (const proof of [null, false, true, 0, {}, -1]) { state.proof = proof; fail(await tools.wikiSearch(searchArgs)); }
  assert.deepEqual(state.calls, []);
});
test("denies unauthorized sources and caller-supplied identity or credentials", async () => {
  const { tools, state } = fixture();
  fail(await tools.wikiSearch({ ...searchArgs, source: "other-docs" }));
  fail(await tools.wikiSearch({ ...searchArgs, identity }));
  fail(await tools.wikiSearch({ ...searchArgs, token: "spoof" }));
  fail(await tools.wikiPage({ ...pageArgs, source: "other-docs", path: "other-docs/page.md" }));
  assert.deepEqual(state.calls, []);
});
test("denies traversal, source substitution, stale revision, and oversized args", async () => {
  const { tools, state } = fixture();
  for (const invalid of ["../page.md", source + "/../page.md", "other-docs/page.md", source + "/..\\private", source + "/%2e%2e/secret", source + "//page.md", source + "/x:y", source + "/page.md\0"]) {
    // Percent-encoded text is not decoded, and remains a literal indexed path;
    // our synthetic backend will reject it. Raw traversal is rejected before backend.
    fail(await tools.wikiPage({ ...pageArgs, path: invalid }));
  }
  fail(await tools.wikiPage({ ...pageArgs, revision: "b".repeat(40) }));
  fail(await tools.wikiSearch({ ...searchArgs, query: "x".repeat(1001) }));
  fail(await tools.wikiSearch({ ...searchArgs, limit: 9 }));
  assert(!state.calls.includes("search"));
});
test("revocation, re-login, revision change and cancellation suppress results after search", async () => {
  for (const mutate of [
    s => { s.proof = null; },
    s => { s.proof = 2; },
    s => { s.identity = { ...identity, subject: "different-user" }; },
    s => { s.identity = { ...identity, clientId: "different-client" }; },
    s => { s.revision = "b".repeat(40); },
    s => { s.ready = false; },
    s => { s.abort.abort(); }
  ]) {
    const { tools, state } = fixture();
    state.onSearch = async opts => { assert(await opts.authorized()); mutate(state); assert.equal(await opts.authorized(), false); };
    fail(await tools.wikiSearch(searchArgs, { signal: state.abort.signal }));
    assert.deepEqual(state.calls, ["search"]);
  }
});
test("revocation or changed snapshot suppresses page after read", async () => {
  const { tools, state } = fixture();
  state.onPage = async () => { state.proof = null; };
  fail(await tools.wikiPage(pageArgs));
  assert.deepEqual(state.calls, ["page"]);
});
test("never emits malformed, stale, cross-source, or oversized backend results", async () => {
  const { tools, state } = fixture();
  for (const invalid of [{ ...citation, path: "other-docs/private.md" }, { ...citation, ref: "b".repeat(40) }, { ...citation, excerpt: "x".repeat(8193) }]) {
    state.citations = [citation, invalid]; fail(await tools.wikiSearch(searchArgs));
  }
  for (const invalid of [{ ...page, path: "other-docs/private.md" }, { ...page, ref: "b".repeat(40) }, { ...page, text: "x".repeat(65537) }]) {
    state.page = invalid; fail(await tools.wikiPage(pageArgs));
  }
});
test("catches authentication and backend errors without exception detail", async () => {
  const { options } = fixture();
  const error = async () => { throw Error("private exception detail"); };
  fail(await createKnowledgeTools({ ...options, resolveIdentity: error }).wikiSearch(searchArgs));
  fail(await createKnowledgeTools({ ...options, authorizeSource: error }).wikiPage(pageArgs));
  fail(await createKnowledgeTools({ ...options, knowledge: { ...options.knowledge, search: error } }).wikiSearch(searchArgs));
});
