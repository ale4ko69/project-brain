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

## Verified standalone loopback activation

The private standalone workspace now contains a dedicated, read-only machine API on its **existing exact 127.0.0.1 port**. It is separate from the cookie/CSRF browser routes and is not enabled in the hosted demo. Do not expose the local workspace via a reverse proxy, public domain, LAN bind or tunnel. The external HTTPS host adapter contract above still needs a separate deployment/authorization decision.

1. Install the optional locked API/MCP schema dependency from the trusted Project Brain checkout: `npm --prefix mcp ci --ignore-scripts --no-audit --no-fund`. This is explicit; ordinary standalone setup does not install it automatically. Restart the workspace after installation. The workspace UI starts normally even if this optional dependency is missing.
2. Complete local owner password setup and sign in with a durable owner password (machine-grant management requires password re-entry if you signed in through OTP). The temporary bootstrap key is not a machine credential and cannot issue one. A fresh workspace starts with no machine grants.
3. Create a scoped machine credential using the authenticated local owner credential-management API described below. Copy the one-time response into your private credential manager; it cannot be retrieved later. Choose `sdk-cli` for SDK/CLI or `chrome-extension` for one exact installed extension ID. Limit TTL to the required duration. No shared demo token, default or implicit credentials are generated.
4. Use the exact endpoint reported by status, e.g. `http://127.0.0.1:8080/api/knowledge/v1`, on the same computer only. The SDK and CLI require explicit `allowInsecureLoopback: true` / `--allow-insecure-loopback` for this intentionally local HTTP mode. Chrome uses its local-test opt-in and explicit host permission. Supply the issued credential, not the owner password or session cookie. The API serves only the approved indexed source/ref and never writes or generates model output.

### Local owner management contract

These are same-origin browser management operations, not bearer endpoints. Every operation requires the existing password-authenticated owner session cookie and `X-AI-Brain-CSRF` from `/auth/session`, exact `Origin` and `Content-Type: application/json` via POST. The private workspace's **Integrations** page (gear menu) consumes these routes. Issue, Copy, Dismiss, Refresh and Revoke are explicit owner actions. The management controller and real HTTP endpoints are tested; visual browser behavior still needs disposable-profile verification. Do not expose these endpoints to remote clients or share token-bearing responses. Results have `{ok:true,result:...}` and are not cached.

| Route | Body | Result |
|---|---|---|
| `/auth/local/api-grants/status` | `{}` | `state`, `endpoint`, `scope`, `source`, `revision` (primary), plus `candidateSources` (currently eligible verified candidate UUID, label, slug, exact ref and index mode). State is `missing-dependency` when adapter cannot load, `disabled` when no current active grant, `ready` when an active grant exists. |
| `/auth/local/api-grants/list` | `{}` | `{grants:[...]}` metadata (IDs, client kind, optional extension origin, approved source/revision, scope, created/expiry times and active/expired/revoked/invalidated status). No token/hash/generation in response. |
| `/auth/local/api-grants/issue` | `{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60}` | `{credential,grant}`. Credential is returned once; impossible to read from list. |
| `/auth/local/api-grants/issue` | `{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60,sourceId:"<approved-candidate-UUID>",ref:"<exact-full-ref>"}` | Explicit one-source candidate grant in its verified index mode. Candidate must be currently activated and verified; grant metadata includes source UUID. No Chrome candidate grant or implicit primary fallback. |
| `/auth/local/api-grants/issue` | `{clientKind:"chrome-extension",extensionOrigin:"chrome-extension://<actual-32-letter-extension-id>",ttlMinutes:60}` | Same; only the registered exact Chrome-extension origin is permitted. The placeholder must be replaced with the actual ID from `chrome://extensions`. |
| `/auth/local/api-grants/revoke` | `{id:"<grant-ID-from-list>"}` | `{id,status:"revoked"}`; immediately invalidates that credential. |

A trusted same-origin owner UI uses `fetch('/auth/local/api-grants/status', {method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json','X-AI-Brain-CSRF':csrf},body:'{}'})` and handles errors without recording secrets. `issue` must be driven by explicit owner action; the UI must never issue automatically, put credentials in logs, URLs, HTML attributes, localStorage or browser history, or retain tokens in status/list. These operations intentionally remain unavailable to hosted demo guests and bootstrap sessions.

### Credential security and verification

The private SQLite workspace stores only domain-separated SHA-256 hashes of 256-bit random opaque credentials, not raw tokens. Each grant is limited to `knowledge:read`, the owner subject/current credential generation, exact endpoint audience, one approved source and exact indexed revision. TTL is 5–1440 minutes; at most 8 active grants and 128 recorded grants per workspace are retained (inactive records are pruned only when needed for the cap). Logout removes the browser session but deliberately does not revoke independently issued machine credentials; revoke them explicitly when not needed. Restart preserves unexpired grants for the same workspace/port/ref; owner credential changes or new approved revisions invalidate prior grants, requiring explicit new issuance. The API checks current grant and source proof before and after retrieval. There is no refresh-token or automatic reissue path. An explicitly issued candidate grant additionally binds the immutable source UUID, exact index/activation proof and activation version. Deactivate, repin, re-activate, change index mode, or rotate the owner credential invalidates the old candidate grant; it cannot be revived by reactivation at the same ref. Candidate and primary grants share the same caps. The client sends the exact granted slug to search/page; the server routes to its exact verified FTS-only, diagnostic lexical Chroma or semantic BGE snapshot and rejects other source/revision requests. Vector-mode candidate reads verify the exact collection proof before and after search or page; vector failure denies the read, with no FTS fallback. The FTS-only path never calls Chroma or embeddings. The browser Integrations form uses the authenticated owner status to list the primary and currently eligible verified candidates. It displays the exact revision, requires an explicit choice when a previously selected pin disappears, and sends candidate UUID/ref only for SDK/CLI/MCP grants. Switching a candidate selection to Chrome clears it rather than silently switching to the primary. Never copy browser cookies or CSRF values into scripts or logs.

The machine route accepts only exact loopback socket and Host, rejects forwarded headers, cookies and arbitrary browser origins. SDK/CLI grants permit absent Origin only; extension grants require the exact registered Chrome extension origin and scoped preflight (no wildcard CORS or credentials). The origin is an additional transport constraint, not a substitute for the mandatory token. Loopback requests are bounded to 120/minute and 8 concurrent reads in addition to the API request/response checks. Unauthorized and unavailable sources give generic errors. A machine credential never grants access to owner UI or other service routes.

Verify real local behavior using disposable synthetic Git/SQLite data and the pinned vendor assets:

```sh
npm --prefix mcp ci --ignore-scripts --no-audit --no-fund
npm run vendor:verify
node --test tests/local-api-grants.test.js
```

The tests exercise actual `startLocalWorkspace`, durable owner setup/CSRF, SDK and CLI environment/stdin, source citations, stored hash only, denied bootstrap/invalid caller, exact synthetic extension origin and preflight, revocation, TTL/count, owner credential generation/ref invalidation, restart persistence and missing-adapter readiness. They do not verify Chrome's actual browser UI, remote access, hosted demo or production exposure. No live endpoint is enabled by this documentation.

The [local MCP stdio bridge](../mcp/README.md#connect-a-real-local-agent) is another verified consumer of an explicit SDK/CLI credential. It forwards read-only tool calls through this same loopback HTTP SDK and never bypasses the current server ACL. No remote MCP listener is enabled.

## Dedicated group REST

Private standalone owners can issue an exact group-scoped bearer through the local password/CSRF management endpoints; see [standalone group API](../standalone/README.md#explicit-group-machine-api-same-computer-rest-only). The distinct /api/knowledge/v1/group endpoint supports capabilities, search and page, with an exact group UUID/version/scopeDigest and source UUID/ref/path for pages. It accepts no cookie, Origin, proxy headers, old single-source or Chrome credential. Group scopes never expand existing grants; no model call or index/history mutation. Dedicated SDK, CLI and local stdio MCP examples are in their respective guides.
