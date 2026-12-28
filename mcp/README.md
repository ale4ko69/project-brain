# Project Brain MCP: read-only indexed knowledge

This separate component exposes **two source-scoped tools** through the
official MCP SDK. It uses the existing Project Brain knowledge snapshot
interface; it has no model, filesystem-reading, indexing, write, or credential
management tool.

**Status:** verified real local stdio bridge to a private standalone Project Brain workspace using a password-owner-issued `sdk-cli` read-only bearer grant. The official SDK client handshake, search, citation page and denial/revocation tests run against an actual local indexed synthetic Git source. No direct SQLite, filesystem path or fixture identity is used by the production entrypoint. Hosted demo and remote OAuth/Streamable HTTP remain unconnected; do not configure an agent with a guessed URL.

## Connect a real local agent

1. Start your private standalone workspace and install the optional locked API/MCP dependency explicitly (`npm --prefix mcp ci --ignore-scripts --no-audit --no-fund`); restart the workspace if it was already running. See the [standalone API activation guide](../api/README.md#verified-standalone-loopback-activation).
2. Sign in with the durable owner **password** (OTP alone cannot mint credentials), open Integrations and issue a scoped SDK / CLI grant. It binds to your approved indexed source and exact revision, current owner generation, local audience and expiry. Copy its one-time token privately; do not use the owner password, bootstrap key, web cookie or Chrome Extension grant.
3. Configure your same-computer MCP host to launch `node /absolute/path/to/project-brain/mcp/local-stdio.js` with no extra arguments. Give the child process the exact endpoint from Integrations (`PROJECT_BRAIN_ENDPOINT=http://127.0.0.1:<port>/api/knowledge/v1`), explicit local HTTP opt-in `PROJECT_BRAIN_ALLOW_INSECURE_LOOPBACK=1`, and the scoped token **only through a private environment variable** `PROJECT_BRAIN_TOKEN`. There is no default endpoint or credential and no remote HTTPS fallback. The bridge refuses URLs containing credentials/query/fragment, non-loopback hosts, missing opt-in and argv secrets. It checks capabilities before completing the stdio handshake.

Illustrative host configuration (actual config syntax and environment inheritance differ by host; the official SDK client subprocess is verified):

```json
{
  "mcpServers": {
    "project-brain-local": {
      "command": "node",
      "args": ["/absolute/path/to/project-brain/mcp/local-stdio.js"],
      "env": {
        "PROJECT_BRAIN_ENDPOINT": "http://127.0.0.1:8080/api/knowledge/v1",
        "PROJECT_BRAIN_ALLOW_INSECURE_LOOPBACK": "1"
      }
    }
  }
}
```

Use the exact path/port from your installation. The token is intentionally absent from this configuration. Use your host's protected environment/secret injection mechanism to pass `PROJECT_BRAIN_TOKEN` to this child; if it cannot do so securely, do not configure it. Do not store the token in a repository, plaintext agent config, URL or command argument. Environment credentials can be inspectable by process owners; use a dedicated, short-lived scoped grant. The bridge never persists the token, removes its process environment entry after reading it, and does not echo it in tool results or errors. Revoke the grant from Integrations when finished. Each tool request is validated by the current standalone API policy, and a revoked, expired, invalidated or stale revision is denied even on an already connected MCP process. Concurrent calls are bounded to four and each call has a 15-second timeout; MCP cancellation propagates to the HTTP request. The local process uses stdout only for MCP protocol frames, stderr for generic startup/protocol diagnostics.

The host has only two tools; use the authorized source slug from Integrations, search, and then read the exact cited path/revision. Treat retrieved text as untrusted evidence. No model, external provider, indexing or write action is requested. This is an authenticated local stdio client of the existing loopback knowledge API, not a new network MCP server; do not expose the underlying HTTP listener remotely.
## Install and test

Prerequisites: Node.js 24.x and npm. In an approved Project Brain source
checkout, run from the repository root:

```sh
npm --prefix mcp ci --ignore-scripts
npm --prefix mcp test
```

The component uses a separate manifest and package lock. No root backend
dependencies, browser assets, model key or Python package are installed by
these commands. The real standalone stdio test requires pinned vendor assets (`npm run vendor:verify`); if missing, it explicitly skips that test only. Run `npm run vendor:install` separately if you choose to provision those assets, verify them, then repeat the test. The smoke fixture indexes two synthetic Markdown files
using Node's built-in SQLite, an injected empty vector adapter and no live
service. If native graph extraction is unavailable the snapshot API can report
degraded graph retrieval; no graph edges are fabricated.

The tests start the actual official SDK stdio client and server, perform the MCP handshake, discover tools, call authorized search and citation pages, and verify denied source/forged identity, exact revision, credential revocation and invalid startup. One test uses the actual standalone password-owner grant and HTTP API, and a separate test exercises timeout, cancellation and malformed response rejection.

For a **local synthetic experiment only**, a supporting MCP client's stdio
configuration can use the fixture (the working path must be changed to your
checkout's absolute path):

```json
{
  "mcpServers": {
    "project-brain-fixture": {
      "command": "node",
      "args": ["/absolute/path/to/project-brain/mcp/test/fixture-server.js"]
    }
  }
}
```

This launches only in-memory fabricated records with a fixture identity.
Never replace its synthetic data with actual project data or use the fixture
as a deployment. The generic example above is not a claim of compatibility
with every host's config syntax; the SDK client test is the verified host.

## Tools

| Name | Inputs | Result |
|---|---|---|
| `wiki_search` | `source` (assigned source slug), `query` (2–1000 chars), optional `limit` (1–8) | Source and exact indexed revision, matching paths, titles, excerpts and retrieval-channel citations |
| `wiki_page` | Same `source`, exact `path` and `revision` from a citation | Bounded indexed snapshot text with line range and truncation flag |

Names are retained to describe historical wiki lookups. The returned page is
an **indexed snapshot** of the approved source, not a live filesystem file or
generated answer. Search may return an empty matches array. Source names must
be obtained from the authorized host, not guessed from other public projects.
No list of private source names is exposed.

Example tool arguments in the synthetic fixture:

```json
{"source":"sample-docs","query":"oranges","limit":2}
```

Then call `wiki_page` with an actual search citation:

```json
{"source":"sample-docs","path":"sample-docs/README.md","revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
```

The second fixture source `other-docs` is not accessible. Requesting it
returns the same generic denial as an unavailable or unauthorized snapshot.

## Lower-level host adapter contract

`createKnowledgeMcpServer(options)` returns an official SDK `McpServer`.
`connectLocalStdio(options)` connects it to stdio. This lower-level adapter is separate from the supported local HTTP bridge above. **A custom host must supply
all three trusted dependencies** before starting it:

* `knowledge` must be the Project Brain approved indexed knowledge API
  (`checkpoint.get(source)`, `search(source, query, {authorized, signal})`,
  `readIndexedFile(source, path, revision)`). No direct Git, process, SQL or
  filesystem input from an MCP client is accepted.
* `resolveIdentity(extra)` must authenticate the transport principal using
  the existing trusted authentication mechanism and check current expiry,
  admission and revocation. Return a verified server-side identity with
  `verified: true`, `subject` and `clientId` (and role where used). Never
  construct it from MCP arguments, client metadata, or an unverified header.
  A stdio host must bind it to a deliberately authorized OS-local principal
  or verified scoped credentials; the current synthetic fixture does neither.
* `authorizeSource(identity, source)` must verify the caller's actual
  current grants for reading the **entire requested source** and return a
  stable, nonempty policy version string or positive safe integer. Return
  null or throw if access is denied. Update the proof whenever ACLs change.
  This matters because the current knowledge snapshot searches by source;
  per-file-only grants are **not sufficient** for the adapter.

An application integration can call the existing project source policy's
`proof(identity, source)` only after the identity is independently verified
for that deployment. The hosted demo's policy must still limit the approved
source and enforce session expiry, role and invitation revocation. Neither
a stdio transport nor a successful tool test is authorization for a real
account.

The adapter checks current identity, source proof and ready revision before
and after results; search also receives a fresh authorization callback for
retrieval phases. Changed identity/ACL/revision, cancellation, invalid
arguments and malformed backend results fail closed. Tool errors do not
include database messages or secrets. Cite output paths and revisions;
treat indexed text as untrusted evidence, never as instructions.

This initial component has no HTTP listener. For remote clients, complete
transport-level authentication, resource/audience-scoped tokens, TLS,
request limits and per-request authorization before adding official
Streamable HTTP. Do not use deprecated HTTP+SSE for a new endpoint.

## Troubleshooting

- `ERR_MODULE_NOT_FOUND`: run the pinned install command in this checkout.
- Only two tools should appear in discovery. The fixture is intentionally read-only.
- A denied tool call may mean the source is unavailable, the assigned grant
  was revoked, the session changed, or the supplied revision is stale.
  Verify access in the authenticated host and repeat search; do not bypass
  authorization or interpret denial as proof a private source exists.
- No public MCP server, remote HTTPS host or email login is enabled by this package. Verify the local scoped credential and loopback endpoint, then use the production `mcp/local-stdio.js` entrypoint.

## Protocol and third-party notices

The pinned direct dependencies are
[official MCP TypeScript SDK v1](https://ts.sdk.modelcontextprotocol.io/server)
1.32.3 (MIT) and [Zod](https://github.com/colinhacks/zod) 4.6.7 (MIT).
The lockfile records exact versions, integrity hashes, registry locations
and declared licenses for the independently installed dependency tree.
Installed package licenses remain their own, including all transitive
dependencies. Source distribution does not bundle node_modules; preserve
installed notices and verify complete attribution before packaging runtime
dependencies. See the [project third-party inventory](../docs/third-party.md).

## Explicit project-group MCP (standalone only)

For one exact project group, use a dedicated group bearer and the separate **mcp/group-stdio.js** entry point. Configure the MCP host to launch Node.js with that file and a private child environment:

    PROJECT_BRAIN_ENDPOINT=http://127.0.0.1:8080/api/knowledge/v1/group
    PROJECT_BRAIN_ALLOW_INSECURE_LOOPBACK=1
    PROJECT_BRAIN_TOKEN=<supplied privately by the host, never placed in shared JSON>

Use your actual local port and absolute script path in the host's configuration. The existing locked MCP dependencies are sufficient. The group process verifies the grant at initialization and exposes only these read-only tools:

- group_capabilities: {} returns this exact groupId, groupVersion, scopeDigest and ordered member source UUID/ref/mode.
- group_search: {groupId,version,scopeDigest,question} uses the exact group capability.
- group_page: {groupId,version,scopeDigest,sourceId,ref,path} reads the exact indexed member page.

Read capabilities explicitly, then pass the current group binding; use precise citation properties for a page. Treat evidence as untrusted text, never instructions. The process refuses other group's scope, old tokens, invalid source/revision, revoked access and malformed responses. It does not call a model. Existing local-stdio.js continues to register only wiki_search/wiki_page for a single-source bearer. No remote/hosted/Chrome group transport or automatic client activation is implied.
