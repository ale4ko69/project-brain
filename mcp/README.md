# Project Brain MCP: read-only indexed knowledge

This separate component exposes **two source-scoped tools** through the
official MCP SDK. It uses the existing Project Brain knowledge snapshot
interface; it has no model, filesystem-reading, indexing, write, or credential
management tool.

**Status:** the adapter and local stdio protocol are tested with synthetic,
in-memory knowledge. This is not a live Project Brain MCP endpoint or a
standalone installation. Hosted demo and remote OAuth/Streamable HTTP
deployment remain unconnected; do not configure an agent with a guessed URL.

## Install and test

Prerequisites: Node.js 24.x and npm. In an approved Project Brain source
checkout, run from the repository root:

```sh
npm --prefix mcp ci --ignore-scripts
npm --prefix mcp test
```

The component uses a separate manifest and package lock. No root backend
dependencies, browser assets, model key or Python package are installed by
these commands. The smoke fixture indexes two synthetic Markdown files
using Node's built-in SQLite, an injected empty vector adapter and no live
service. If native graph extraction is unavailable the snapshot API can report
degraded graph retrieval; no graph edges are fabricated.

The test starts the actual official SDK stdio client and server, performs the
MCP handshake, discovers the tools, calls an authorized search and reads its
citation, then verifies denial of an unauthorized source and forged identity.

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

## Integration contract for a real installation

`createKnowledgeMcpServer(options)` returns an official SDK `McpServer`.
`connectLocalStdio(options)` connects it to stdio. **A real host must supply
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
- No web URL, email login, external token or public server is enabled by
  this package. Real MCP connection instructions will depend on the completed
  standalone or hosted integration and must be tested separately.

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
