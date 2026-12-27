# Project Brain: initial private local workspace
This is a **working single-owner, single approved Git source, retrieval-only entrypoint** for POSIX systems (Linux or a verified POSIX VM). It is not the hosted demonstration and never contacts hosted authentication or an AI provider. The local owner key is the current bootstrap sign-in method. The UI uses the ordinary Project Brain shell, private chat history and source viewer.

## Installation and first launch
Prerequisites: Node.js 24, npm, Git, a clean local Git checkout you are authorized to index, and private owner-controlled POSIX storage. No paid APIs are needed. Browser assets are pinned and verified; the installer downloads only documented third-party browser dependencies.

From a trusted Project Brain checkout:

```sh
npm run vendor:install
npm run vendor:verify
```

Initialize a **new** runtime directory outside both Project Brain and the approved source tree. Run this in a private interactive terminal; the generated owner key is shown once. Copy it privately, never paste it into Git, a config file or logs. Initialization refuses any existing directory.

```sh
node standalone/index.js init /absolute/private/project-brain-runtime
```

Create an owner-controlled JSON config outside the repository. Replace the example paths and exact 40- or 64-character commit SHA with your own values (obtain it with `git rev-parse HEAD` inside the approved source checkout). `expectedOrigin: null` explicitly approves a local repository without requiring its remote identity; alternatively specify its exact credential-free HTTPS origin. The source slug is a stable unique identifier, not necessarily its directory name.

```json
{
  "runtimeDir": "/absolute/private/project-brain-runtime",
  "origin": "http://127.0.0.1:8080",
  "source": {
    "approvedSource": true,
    "slug": "my-project",
    "sourceRoot": "/absolute/sources",
    "checkoutDir": "/absolute/sources/my-project",
    "ref": "replace-with-exact-commit-sha",
    "expectedOrigin": null
  },
  "vector": { "mode": "disabled" }
}
```

Start the workspace with this single supported command after the first-time setup:

```sh
npm run start:local -- /absolute/private/workspace-config.json
```

Open `http://127.0.0.1:8080` on the same computer and sign in with the owner key. A verified clean commit snapshot is indexed into private SQLite on each launch. Search and code graph produce indexed file citations; click a citation to open the approved snapshot. Conversation history is private, persists across restarts, and cannot be reused for another source or owner. Login sessions expire and are invalidated by restart. This service intentionally rejects proxy forwarding, remote sockets and cross-origin requests; do not expose it over a tunnel or reverse proxy.

## Vector search
The explicit `disabled` setting uses actual SQLite FTS5 and CodeGraph; vector status is reported unavailable. It is not semantic or hybrid vector retrieval. For optional lexical vector search, separately provision a **dedicated private local Chroma v2 service** and change the configuration in a newly initialized workspace:

```json
"vector": { "mode": "lexical-chroma", "url": "http://127.0.0.1:8000/" }
```

This mode uses lexical hashed vectors, not semantic embeddings, and creates a runtime-specific collection namespace. Chroma must be listening on the specified exact loopback port; failed indexing refuses startup. Do not connect to someone else's service or an existing shared Chroma instance. True semantic/BGE retrieval is not yet supported by this initial standalone entrypoint.

## Scope and recovery
- The source must be clean, explicitly approved, inside its configured source root, and checked out at the exact full ref. The loader reads supported committed files, never executes project code or reads ignored/untracked files.
- Changing the source identity, owner or vector configuration requires a separate new private runtime. A new revision of the same source can be pinned explicitly on the next launch; old historical citations keep their former ref and cannot open a different snapshot.
- This entrypoint is deliberately local-only, owner-only, single-source, and retrieval-only. No hosted demo invitations, provider keys, AI answer generation, researcher, organization administration, or external MCP endpoints are enabled here. Those are separate restoration stages.
- Normal shutdown uses Ctrl+C and releases the runtime lock. An interrupted/crashed index may leave a lock or pending checkpoint. Do not delete them automatically; first verify the process is stopped and preserve the private database. Recovery tooling is a separate task.
- Windows ACL and a one-command installer are not yet supported. Do not substitute permissive mode bits or publish private config.

## Verification
Run `node --test tests/standalone.test.js` after verifying the pinned browser assets. This suite starts the actual loopback application with fresh synthetic Git and SQLite data. It exercises owner sign-in, CSRF, source/path isolation, FTS and CodeGraph, citation view, restart history, and explicit Chroma API contract through an injected test transport. The Chroma fixture does not prove a live external Chroma installation.
