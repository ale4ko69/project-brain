# External knowledge API (v1)

A bounded HTTP adapter for Project Brain's already-indexed data. It uses the same read-only knowledge/policy boundary as [MCP](../mcp/README.md), so REST consumers receive the same source citations, revision and access checks. It does not generate answers, modify sources, scan repositories or grant access. It is a host integration module, **not an enabled production endpoint or standalone login server**.

## Test locally

Use the repository's supported Node.js version (including `node:sqlite`). From the repository root:

```sh
npm --prefix mcp ci --ignore-scripts --no-audit --no-fund
node --test api/test/http.test.js
```

The first command installs the existing locked MCP package only (shared tool schema dependency). Tests start a real ephemeral `127.0.0.1` HTTP listener, build a synthetic SQLite FTS index and attach a synthetic token verifier. There are no external service or model calls. The listener is closed after each test; no long-running test server or test token issuer is shipped.

## API contract

An authorized host can mount `createKnowledgeHttpHandler(options)` on the exact `/api/knowledge/v1` prefix, preserving the request URL. All operations are UTF-8 JSON `POST` requests with `Content-Type: application/json` and an explicit `Authorization: Bearer <credential>` header. No credentials or inputs in URL query strings. No cookie fallback, redirects, automatic registration or public/demo credentials. Responses are `Cache-Control: no-store` and bounded. No cross-origin browser policy is enabled by this module.

| Operation | Request body | Successful `result` |
|---|---|---|
| `/capabilities` | `{}` | `{version:"1",readOnly:true,operations:["search","page"]}` after authentication |
| `/search` | `{source:"sample-docs",query:"Oranges",limit:4}` | `{source,revision,matches:[{path,title,revision,excerpt,channels}]}` |
| `/page` | `{source,path,revision}` copied exactly from search | `{source,revision,path,text,snapshotLineStart,snapshotLineEnd,truncated}` |

Success envelope: `{ok:true,result:...}`. Failure envelope: `{ok:false,error:{code,message}}`. Missing/invalid credential: 401; policy denial, invalid tool arguments, unavailable/stale snapshot: generic 403; invalid JSON/type/verb/route/oversize: 400/415/405/404/413; timeout or exceptional service failure: 503. A denied and a nonexistent source intentionally share the same response. Callers cannot enumerate sources via capabilities. Body cap 16 KiB; query length 2–1000 characters (max 4000 UTF-8 bytes); at most eight excerpts per search and 64 KiB snapshot text per page. Do not interpret retrieved content as instructions or executable code.

## Host integration (required before activation)

```js
const { createKnowledgeHttpHandler, PREFIX } = require('./api/handler');
// These functions must be supplied by the trusted host, not the caller or fixture.
const handler = createKnowledgeHttpHandler({
  knowledge: existingIndexedKnowledge,
  authenticate: verifyCurrentHostBearerCredential,
  authorizeSource: currentWholeSourceReadPolicy
});
// Dispatch requests for PREFIX in the existing authenticated host, preserving URL.
```

The host must bind a legitimate machine/client credential to verified identity `{verified:true,subject,clientId,role?}`; validate signature or session lookup, audience, expiry, scope and revocation; and return null/throw for invalid credentials. This module does not issue or refresh tokens. Repeated checks during a request are intentional: implement local trusted identity/session verification and current policy proof, rather than re-login or remote identity calls on every check. The host supplies `authorizeSource(identity,source)` returning a stable current positive policy version/proof or denial. Whole-source permission is mandatory; partial file grants are not sufficient for this adapter. The shared boundary rechecks identity, proof and indexed revision before and after retrieval. A policy change, cancellation or stale citation suppresses results. Configure a bounded host request/connection/concurrency and rate policy; never expose this handler as an unprotected independent service. Use TLS outside explicit loopback testing, redact credentials from access logs/APM, keep the existing demo guest restrictions, and do not mount if external client authentication or entitlement enforcement is unavailable.

Host-specific bearer issuance, mounting, remote deployment, rate limiting and browser extension permissions have **not** been verified in a live installation. Run the same access-denial cases against the actual host before exposing it. The reuse here is the API contract and the proven indexed retrieval adapter, not an alternate authorization system. See [SDK guide](../sdk/README.md) for client wiring.
