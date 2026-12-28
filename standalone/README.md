# Project Brain: initial private local workspace
This is a **working private owner, retrieval-first entrypoint starting with one approved Git or documentation-folder source** for POSIX systems (Linux or a verified POSIX VM). It is not the hosted demonstration and never contacts hosted authentication. Additional approved sources can be registered from Sources, independently indexed and activated, then selected in Chat or linked into project groups. It contacts a generative AI provider only through an explicitly configured and authorized Chat or Researcher workload. See the [architecture and operating model](../docs/architecture.md) for the current end-to-end capability map. The temporary local owner key is used only to establish a permanent owner password. The UI uses the ordinary Project Brain shell, private chat history and source viewer.

## Installation and first launch
Prerequisites: Node.js 24, npm, private owner-controlled POSIX storage, plus a clean Git checkout and Git for Git mode, or a specifically approved non-confidential documentation folder on Linux for folder mode. No paid APIs are needed. Browser assets are pinned and verified; the installer downloads only documented third-party browser dependencies.

From a trusted Project Brain `main` checkout, run the supported interactive first-run command for a Git source:

```sh
npm run setup:local
```

The installer asks for these settings:

1. Absolute path of a clean, approved local Git checkout. It resolves and displays the current full commit hash, then asks for explicit permission to index that snapshot. It does not fetch or execute source code.
2. Stable source slug (suggested from the folder name).
3. Absolute path of a **new** private runtime directory, outside both Project Brain and the approved source. The parent directory must exist.
4. Loopback port (8080 by default). It refuses an occupied or invalid port.
5. Permission to download pinned browser assets if verification shows they are missing or invalid.

### Alternative: one local documentation-folder source (Linux)

If you have documentation, text or code in an ordinary directory rather than a Git checkout, use the separate supported first-run command:

```sh
npm run setup:folder
```

The operator selects one canonical absolute non-confidential folder, a stable unique slug (suggested from its basename), a **new** private runtime outside it and Project Brain, and the loopback port. The installer asks first for approval to **read that exact folder**, then calculates the candidate's 64-character content SHA-256 and displays its included/excluded file counts. It asks for approval of that exact revision before creating anything. Pinned browser assets are verified separately, and the candidate and folder identity are checked again after prompts/downloads before any runtime is written. No Git repository or external AI/provider is required for this mode.

Choose either Git or folder mode for one new workspace, not both. Folder setup saves an owner-only config with `kind: "local-folder"`, `folderDir`, `sourceRoot`, the approved content `ref` and private inode/device `expectedBinding`. Do not make up the revision/binding or copy it from another folder. The saved identity remains stable across restarts. Search, citations, history and optional SDK/CLI/MCP read-only grants refer to that exact captured indexed revision. Hidden/private/credential-like files and links are excluded by the [folder loader policy](../docs/local-folder-source.md); this is not comprehensive DLP. Do not approve a confidential folder.

Restart with the same saved `npm start -- <private-config>` command described below. Edits made after the workspace starts do not change its indexed snapshot or allow live file reads. If the included folder content changes before the next restart, startup refuses the unapproved revision **before touching the index**; restoring the exact approved content permits restart. A replaced folder root/binding is also refused, and changing a binding does not reassign the existing runtime. Use the explicit stopped-workspace folder repin command below to approve a changed folder revision. The primary folder has no automatic repin. Password-owner live registration of separately approved candidate sources uses an explicit preview/confirm flow; arbitrary source reads remain refused.

### Update an existing approved documentation folder (offline)

For a Linux folder workspace created with `setup:folder`, **with vector mode disabled**, stop the workspace and use its exact saved owner-only `config.json` in a private terminal:

```sh
npm run repin:folder -- /absolute/private/project-brain-runtime/config.json
```

The operator must have already set the durable owner password and own the private runtime files. The command refuses a running workspace, unknown/pending journal, changed root/folder binding, a non-folder workspace, unverified old index manifest, or non-disabled vector mode. The existing `#60` raw-body FTS manifest (format 2) must have been successfully published; an older workspace should first start and stop with its exact previously approved content on this revision, not infer a missing baseline.

1. Type `SCAN` to read the same approved folder and preview the candidate. The terminal shows exact current and candidate revision hashes, added/edited/deleted/uniquely renamed/unchanged counts, and up to 50 changed paths per category. It never displays file contents or credentials. Identical included content is a no-op.
2. Type the complete displayed `REPIN <64-character-candidate-hash>` to approve publication. Cancel or a changed candidate during review leaves the previous index and config untouched. The command rescans and checks the same candidate, current owner/source binding and old verified manifest again before committing.
3. On success, restart from the **same** installer-owned private config (production folder startup verifies it under the workspace lock and refuses stale copies): `npm run start:local -- /absolute/private/project-brain-runtime/config.json`. The new revision uses the existing atomic FTS/CodeGraph/manifest publication, retains chat history and invalidates the old source ref for citation reads and scoped integration credentials. Old historical citation metadata is retained; an old ref cannot open new content. This is not archival of previous source bytes or rollback of a successful new publication.

On a failed index transaction, the prior ready index and exact prior config are retained. The fact the old snapshot is retained does not make unapproved folder changes readable at normal startup: restore its exact pinned content or retry an explicit repin. The first safe operation supports vector-disabled folder workspaces only; Git repin through this command, vector collection updates, live refresh, multi-source runtime routing and vector-aware backup/restore remain separate work. There are no paid provider calls or remote API operations.

#### Recovery after an interrupted repin

The command holds the workspace's exclusive lock and fsyncs an owner-only `folder-repin.json` journal containing the exact old/new configuration bytes and approved manifest/authority proofs. It atomically switches the config to the approved new pin *before* the atomic SQLite publication (FULL synchronous). The runtime refuses to start while the journal exists, so a crash cannot serve mismatched config/index revisions. A failed index update restores the old config; a completed update removes the journal durably. Keep the private journal, config and database intact if the process stops unexpectedly.

After verifying that all workspace/repin processes have stopped, run:

```sh
npm run recover:folder -- /absolute/private/project-brain-runtime/config.json
```

Review the requested journal ID and type the exact `RECOVER <journal-ID>` confirmation. Recovery requires the original durable owner generation, workspace/source binding, exact old/new config bytes and a verified published manifest. If the old snapshot is still ready, it restores the old config and marks only a matching interrupted candidate's pending build lease failed; if the new approved snapshot is already ready and verified, it finalizes the new config. No source content is read, no index is rebuilt, and no third revision is inferred during recovery. Both branches preserve chat/history records. An unrelated folder change after recovery may still cause normal pinned startup refusal.

The operator-approved recovery can remove only a positively identified stale **repin** lock for this journal, on the same Linux boot, with a recorded process that is no longer present. A live/reused PID, different boot, unknown/empty normal-workspace lock, ambiguous process identity, damaged journal, changed owner/root binding, or existing recovery guard is refused and preserved for manual inspection. Nothing automatically clears an uncertain lock. Resolve the repin journal before owner password recovery or mailbox rebinding; those operations refuse an unresolved journal. A crash before a journal is durable, after journal cleanup but before lock release, or during the recovery guard itself may require the existing manual stopped-process lock verification procedure; do not delete locks speculatively. This focused journal recovery is not a general backup/restore or rollback tool.

The installer preflights the source, port and assets before writing anything. It creates an owner-only runtime (0700), private `config.json` (0600), and the owner identity record containing a hashed temporary key, never its plaintext. It prints the bootstrap key **once in the interactive terminal** and starts the workspace. Do not capture or share terminal output containing the key.

Open the printed `http://127.0.0.1:<port>` address on the same computer. Enter the temporary owner key, choose and confirm a 15–128-character password, and sign in again with that password. Ordinary workspace actions are unavailable until password setup completes. The bootstrap key and its session are invalidated after setup. No email, hosted authentication or paid AI calls are used.

If initialization fails in preflight, correct the displayed condition and rerun setup. An existing runtime is never overwritten. After setup creates the runtime, use its saved configuration to start or restart:

```sh
npm run start:local -- /absolute/private/project-brain-runtime/config.json
```

On `main`, `npm start -- <config>` is the default. This `demo` checkout intentionally has no bare startup script; the explicit `npm run start:local -- <config>` remains available for isolated local regression testing. The hosted demo startup and indexing commands are not supported installation commands on `main`.

A verified pinned source snapshot (clean Git commit or approved folder content revision) is reconciled on each launch; an already published identical snapshot is reused after integrity checks. Search and code graph produce citations to the approved snapshot; click a citation to inspect the file. Chat history persists across restarts, and cannot be repurposed for another source or owner. Sessions expire and are invalidated by restart. This service rejects proxy forwarding, remote sockets and cross-origin requests; do not expose it over a tunnel or reverse proxy.

For advanced Git operators the lower-level command `node standalone/index.js init <new-private-runtime-dir>` still creates an owner identity without a config. The config contract is illustrated below. Use exactly the full commit hash, canonical paths, and an owner-controlled file. `expectedOrigin: null` explicitly approves a local repository without a remote identity check; alternatively set its exact credential-free HTTPS origin.

```json
{
  "runtimeDir": "/absolute/private/project-brain-runtime",
  "origin": "http://127.0.0.1:8080",
  "source": {
    "approvedSource": true,
    "slug": "my-project",
    "sourceRoot": "/absolute/sources/my-project",
    "checkoutDir": "/absolute/sources/my-project",
    "ref": "replace-with-exact-commit-sha",
    "expectedOrigin": null
  },
  "vector": { "mode": "disabled" }
}
```

## Vector search

The interactive installer defaults to `vector: { "mode": "disabled" }`: actual SQLite FTS5 and CodeGraph, with vector search explicitly unavailable. There is no implicit model download or vector fallback.

For optional lexical vectors, provision a dedicated local Chroma v2 service and choose this setting in a **newly initialized** workspace:

```json
"vector": { "mode": "lexical-chroma", "url": "http://127.0.0.1:8000/" }
```

Lexical hash vectors are not semantic embeddings. Local lexical collections now use the same immutable per-revision publication contract as semantic collections (256 dimensions, whole-file vectors). Older unversioned local lexical collections are not deleted; a new versioned collection is built on the next launch.

### Optional local semantic BGE

Semantic mode combines real FTS5 and CodeGraph with BGE embedding vectors stored in Chroma. Configure it deliberately on the same private POSIX host/VM; no hosted service or paid API is needed.

1. Provision a dedicated Chroma server with the v2 collection API (`/api/v2/tenants/default_tenant/databases/default_database/collections`). Use a verified Chroma release and its own private empty data directory, never a shared development or demo database. For an already installed Chroma CLI that supports this syntax, start it locally:

   ```sh
   chroma run --path /absolute/private/chroma-data --host 127.0.0.1 --port 8000
   ```

   The independent Chroma service is not automatically installed or fetched by Project Brain. The exact external installation package/OS support must be validated by the operator.

2. Install the repository's explicitly declared optional `@huggingface/transformers` dependency (version 3.8.1) in the trusted Project Brain checkout if not already available. This is a separate opt-in dependency installation, not part of retrieval-only setup. The root package does not currently lock all transitive dependencies:

   ```sh
   npm install --include=optional --no-save --package-lock=false
   ```

3. Obtain and independently verify the approved local quantized model artifacts for the exact model ID `Xenova/bge-small-en-v1.5` (English-oriented BGE-small, 384 dimensions). Specify a private absolute root with the model layout:

   ```text
   /absolute/private/approved-models/
     Xenova/bge-small-en-v1.5/
       config.json
       tokenizer.json
       tokenizer_config.json
       onnx/model_quantized.onnx
   ```

   Include any other model/tokenizer assets required by the pinned Transformers.js package. The operator must verify the artifact revision and checksums separately; the worker fingerprints the exact regular files in the approved canonical model directory and the pinned Transformers.js 3.8.1 runtime contract, before and after loading. This verifies identity consistency, not publisher provenance; the operator must still verify the approved artifacts independently. Do not use symlinked model files or directories for this local identity contract.

4. Launch the neutral CPU-only embedding worker in a separate terminal using the canonical local model path. It listens on exact IPv4 loopback port 8092 and forbids remote model fetching. This is separate from Chroma, which stores and queries the generated vectors. The standalone launcher ignores hosted legacy environment aliases:

   ```sh
   PB_LOCAL_BGE_ARTIFACT_IDENTITY=1 EMBEDDING_MODEL_DIR=/absolute/private/approved-models npm run embedding
   ```

   Its `/health` response must identify the exact BGE model, `dims: 384`, `ready: true` and a 64-hex `artifactDigest`; each embedding must return the same identity. Older workers without this contract must be updated and restarted with the explicit flag; hosted mode is unchanged. Neither service may use the workspace HTTP port.

5. Initialize a new private runtime using the lower-level `node standalone/index.js init <new-private-runtime-dir>` command, create the private JSON config from the example above with the exact approved source and replace `vector` with:

   ```json
   "vector": {
     "mode": "semantic-bge",
     "url": "http://127.0.0.1:8000/",
     "embeddingUrl": "http://127.0.0.1:8092/"
   }
   ```

   Then launch with `npm run start:local -- /absolute/private/workspace-config.json`. The first-run key still requires password setup. Start indexing only after the verified BGE worker and Chroma service are ready. A failed semantic index refuses startup; it does not switch to lexical vectors.

Local lexical and semantic collections are immutable per source revision, under a private runtime namespace independent of demo collections. The versioned name is the namespace followed by `-v-` and the first 32 hexadecimal characters of SHA256 of the source slug, a NUL byte and the full revision; local semantic body-v2 additionally binds the body/chunker contract and artifact digest. Legacy semantic collections have different names and are retained unchanged. The complete slug and commit are checked in metadata as well. The runtime checks source slug, exact commit, model and dimension contract (BGE: 384 dimensions, 1200-character chunks with 1000-character stride; lexical: 256 dimensions, whole file), snapshot digest, count, completion state and namespace before querying. A new revision uses a separately created collection marked `building`. Only after its count, dimensions and metadata are verified is the candidate marked `complete` with the [Chroma v2 collection metadata update](https://api.trychroma.com/docs/) and re-verified. The same completed revision is reused without embedding or rewriting it. Older completed revisions are retained; the local vector adapter never deletes collections automatically. Changing vector mode or service URLs requires a new private runtime. Query embeddings use the model's retrieval instruction; index embeddings do not. The configured chunk cap is 2600, batches are limited to four, and failed or partial indexing never publishes a ready source. During normal search, a vector service failure is reported as unavailable; FTS and CodeGraph can still supply evidence without lexical-vector substitution.

### Local atomic publication, incremental manifest and recovery

Local standalone publication uses an independent durable candidate build lease. It stages and verifies the immutable requested vector collection first (or explicitly disabled vectors), then reconciles SQLite wiki/FTS, graph nodes/edges, symbol search, source manifest and ready revision in **one transaction**. If a vector stage or SQLite publication fails, the previous complete vector collection and published SQLite/wiki/CodeGraph checkpoint remain intact; the candidate build alone is marked failed. Startup with a newly configured but failed revision refuses to serve, never automatically falls back to the old revision.

Every successful publication records the approved paths and blob/content hashes in a private SQLite manifest, with added, modified, removed, unchanged and uniquely matching exact-content rename candidates. Ambiguous duplicate-content moves are reported as additions/removals, not guessed renames. The initial upgrade without a manifest establishes a baseline. Project Settings displays the counts for the last published change; a same-ref integrity-verified restart reuses the published state without rewriting FTS, graph or manifest. Corrupted stored rows are repaired by rebuilding the approved snapshot, and a different source manifest under the same pinned ref is refused.

Local FTS now performs real changed-file-only **writes** across a new revision. Format 2 indexes the stable approved file body without synthetic commit/hash headers. The published manifest binds each path to its exact revision, blob SHA and decoded content SHA; search, graph and source viewing validate the body against that manifest, then reconstruct the original `Source ref: …` and `SHA256: …` display header. Consequently unchanged FTS rows and hashes are reused, modified files are updated, added/renamed paths are inserted, and deleted/renamed-old paths are removed. The private manifest stores the actual FTS write/reuse counts, displayed in Project Settings. Local FTS ranking has a deterministic path tie-breaker; synthetic commit/hash headers are not searchable content.

A format-1 local database with headered FTS rows migrates once through the same atomic publication transaction. A failed migration leaves the prior data, revision and display intact. Local lexical and hosted vector contracts still receive the original headered pages. The local semantic body-v2 contract receives approved raw file bodies. Existing headered semantic collections stay intact and are not reused as body-v2 embeddings. Hosted demo storage/search behavior is unchanged.

Local CodeGraph now caches successful JS/TS syntax matches and Python AST descriptors by source slug, parser contract (including the Python interpreter version), and approved raw body SHA-256. Unchanged files, duplicate bodies and exact-content moves reuse syntax descriptors, not previously resolved edges. Every publication resolves imports against the current path set and rebuilds revision-bound symbol/edge rows, so an unchanged importer cannot retain a stale renamed/deleted target. The private derivative cache is bounded to the current successful unique parser inputs; writes and statistics are committed with the same atomic SQLite publication. A corrupt or incompatible cache entry is reparsed; unsuccessful Python parses are not cached. Project Settings reports unique parser inputs, descriptor reuses and skipped Python files for the last publication (same-ref reuse preserves those counts).

Local Python CodeGraph additionally records bounded, typed static call and inheritance relations with qualified caller/class name, declaration and occurrence line, zero-based AST UTF-8 byte column, target declaration and exact current citation paths. It resolves unambiguous bare names to undecorated top-level declarations or explicit relative `from .module import Name [as alias]` targets. Lexically shadowed names, duplicate or wildcard bindings, unresolved imports, dynamic expressions/attributes, absolute or external modules, and nested/dynamic class bases are not guessed. These are syntactic references, not proof of runtime dispatch; calls in decorators/defaults are outside this first slice. The retrieval JSON exposes `symbolRelations` separately from import edges, and `symbolRelationCoverage` reports observed call/base expressions, resolved, unresolved and dynamic counts. Both endpoint files must be selected authorized citations. The authenticated retrieval API stores only validated typed facts with both endpoints in its selected citations and the exact current ref, so request retries and history stay consistent. The local Sources panel displays a separate collapsible Static Python symbol relationships section with labels, coverage and exact cited source/target path-and-line buttons. The local grounded Chat prompt carries at most eight verified, exact-ref relationships as typed evidence separate from imports, covered by existing input budgets; it tells the model to cite both endpoints and not infer runtime dispatch or missing relations. The displayed grounded-answer facts are filtered to both files actually cited by the model. JavaScript call graphs remain uninferred. Local TypeScript adds a narrow declaration-only subset: simple top-level class/interface declarations in .ts/.mts/.cts, with unambiguous same-file interfaces explicitly named in implements clauses. Comments and basic strings are ignored; unsupported lexical forms, other top-level statements, generic or qualified names, duplicate declarations, and TSX are skipped rather than guessed. Typed declaration facts use zero-based UTF-16 token columns and are not compiler compatibility or runtime dispatch. Coverage reports eligible/skipped files and observed/resolved/unresolved references separately from Python. Legacy ready snapshots remain readable with old coverage until an approved atomic index publication upgrades them.

Python parser contract v2 invalidates old Python-only descriptor cache entries, and the new relation tables are included in the storage digest and atomic publication. An older verified backup/manifest without those tables retains its original digest while offline, then a first start with the new runtime performs one atomic graph migration using the approved source; a failed rebuild does not publish partial relations.

Local semantic BGE body-v2 embeds only chunks whose raw-text digest is missing from the previous approved, ready snapshot's compatible collection. Before copying, the runtime verifies the previous SQLite manifest and bodies, then reads bounded Chroma v2 `/get` batches of at most 16 exact chunk IDs. It checks collection namespace, ref, model/artifact, chunker parameters, complete state, count, expected path and raw chunk digest, and finite normalized 384-dimensional vectors with stored float32 digest. Exact unchanged or moved chunk bodies reuse embeddings, but are written under current paths, IDs and revision metadata. Candidate rows are verified before promotion; failures preserve the previous checkpoint/collection. Legacy headered collections or a different artifact identity trigger a full body-v2 build under a separate name, never a destructive replacement. The same-ref restart validates its completed collection without embedding or upsert. Project Settings shows actual embedded and reused chunk counts.

The loader still validates the complete approved source snapshot, resolves current graph relations and writes all candidate vector rows into a new immutable collection. Only unchanged full-text writes, parsing and semantic embedding computation are avoided; lexical vector mode remains whole-snapshot. Automated tests use real loopback HTTP protocol fixtures, not real BGE inference or a Chroma executable.

If a candidate is still `building`, has an incorrect count, or has incompatible metadata, a restart refuses to overwrite or delete it. Before any manual recovery, stop the workspace and preserve the private runtime database and dedicated Chroma data directory. Use only the verified operator tooling of the local Chroma instance to inspect the exact revision-bound collection name and metadata (namespace, source slug, ref, snapshot digest, expected count and state). Remove only a **positively identified incomplete candidate** after backup and explicit operator approval; never delete a previous complete collection or an incompatible collection whose ownership is uncertain. Automatic cleanup is not implemented. Failed local publication is transactional; do not treat this as automatic rollback of a successfully published new revision or as a replacement for backups. If ownership or index recovery is uncertain, use separate new private runtime/storage and keep the existing data intact for review.

To deliberately restore search on the previous approved commit, stop the workspace, check out that exact clean Git commit and restore its explicit pinned config, then start again. This reuses the previous published SQLite/wiki/graph snapshot when it remains intact after a failed candidate; otherwise it deliberately rebuilds that approved commit. The matching complete local vector collection is verified and reused. It does not expose stale citations from a different revision. An interrupted process may also leave the runtime lock or pending candidate build lease (or a legacy pending checkpoint); follow the general recovery precautions below.

Project Settings reports observed vector service/index health and the expected model/dimension/count without revealing service addresses. A ready protocol status does not prove semantic answer quality. The actual external BGE/Chroma installation remains a separate local validation: automated coverage runs real HTTP protocol fixtures with synthetic vectors, not a live model or Chroma executable.

## Project Settings

After signing in with the durable local owner password, open **Settings → Project Settings** in the chat header or visit `/settings`. Temporary-key sessions cannot open or modify this page. The page displays the approved source kind (Git commit or local documentation folder), slug, pinned revision, index and vector status without exposing local paths or private binding, password change and local recovery instructions, and independent Chat and Researcher configuration.

For either workload, save or disable the provider, exact model identifier, exact chat-completions endpoint, local credential source, timeout, request limits, and input/output/daily token budgets. Chat becomes available when its explicit saved configuration, local credential and pinned source are ready; Researcher supports explicitly queued and run manual file jobs using an independently configured provider and budget. The local Researcher lifecycle is verified with synthetic provider responses; live external provider acceptance and automatic scheduling are not verified/enabled. Saving a configuration does not contact the endpoint, verify provider credentials remotely, or incur charges. A locally present credential is not proof that a provider accepts it. Retrieval is the default; select AI answer explicitly to make a provider request. Each request uses only authorized evidence from the pinned source and the configured owner/deployment request and token limits, without demo quotas or silent fallback. Chat supports a complete grounded JSON response, or NDJSON progress with explicit real processing stages. With the official OpenAI adapter, NDJSON additionally delivers validated complete cited sections as they arrive from provider SSE; compatible providers do not stream answer content. Only the completed authorized response is committed to history. The chat displays real stages and elapsed waiting time, a Stop control, and provisional cited sections only when they arrive. Mermaid source is withheld from provisional sections. Stop cancels waiting, not an already committed answer; after interruption, Check saved response reads the same private chat/request from history and never automatically repeats a potentially billed AI request. No completed answer is implied if nothing matching is saved. Provider failure, quota exhaustion, revoked credentials, or changed configuration/source withholds the answer without saving a partial result.

Choose one credential source per workload:

- **Local environment**: Chat uses `CHAT_AI_API_KEY`; Researcher uses `RESEARCHER_AI_API_KEY`. Supply it privately to the server process before starting. Restart after changing the process environment.
- **Private file**: create a `credentials` directory under the private runtime with owner-only permissions (0700). Put the corresponding credential in the fixed regular file `chat.credential` or `researcher.credential` with owner-only permissions (0600). No symlinks or shared/hard-linked files. Supply secrets privately; do not include them in commands, logs, the project config or Git.

The UI never accepts, renders, or returns provider secrets. A missing or invalid selected credential prevents an enabled configuration from replacing the previous saved settings. Disabling one workload does not affect the other. Email OTP/SMTP is optional and disabled by default; procedure below requires explicit verification before activation.

To change the local owner password, enter the current password, choose and confirm the new password from Project Settings. A successful change revokes existing sessions and requires a new sign-in. Use the explicit operator recovery command below if the current password is lost.

## Scope and recovery
- Git mode requires a clean approved checkout at its exact full commit ref, and reads only supported committed files. Folder mode requires the exact approved local content revision and persistent binding, uses the conservative local-folder filter, and does not follow links. Neither executes source code.
- Changing the source identity, owner or vector configuration requires a separate new private runtime. An unbound legacy Git primary retains its existing launch behavior; a named-branch bound primary rejects a revision change unless explicitly repinned using the stopped-owner vector-disabled workflow. Folder mode does not silently repin changed content; explicit stopped-workspace vector-disabled folder revision publication is supported as described below. Old historical citations keep their former ref and cannot open a different snapshot.
- This entrypoint is deliberately local-only, owner-only, single-source, and retrieval-first. No hosted demo invitations, automatic Researcher scheduling, organization administration, or external MCP endpoints are enabled here. Chat AI and manual Researcher execution are opt-in and independently configured; actual external providers must be verified separately. Those are separate restoration stages.
- Normal shutdown uses Ctrl+C and releases the runtime lock. An interrupted/crashed index may leave a lock, pending local build or legacy pending checkpoint. Do not delete them automatically; first verify the process is stopped and preserve the private database. Index/lock recovery tooling is a separate task.
- If the temporary key is lost or the password needs resetting, stop the workspace, then run `npm run recover:local -- /absolute/private/project-brain-runtime` in a private terminal and type `RESET` when asked. It generates a new temporary key, revokes old credentials, and preserves the owner identity and history. Restart using the saved config and choose a new password. It refuses recovery while the workspace lock exists. Do not delete a lock automatically.
- Windows ACL support is not yet implemented. Do not substitute permissive mode bits or publish private config.

## Verification
Run `node --test tests/standalone.test.js tests/standalone-folder.test.js tests/standalone-folder-repin.test.js` after verifying the pinned browser assets. The folder suites exercise operator approval, refusal on changed content or root identity, actual local HTTP retrieval/citations, read-only settings metadata, restart history, explicit revision diffs, injected SQLite publication failure and real child-process crashes/recovery with disposable synthetic folders. This suite starts the actual loopback application with fresh synthetic Git and SQLite data. It exercises owner sign-in, CSRF, source/path isolation, FTS and CodeGraph, citation view, restart history, and explicit Chroma API contract through an injected test transport. Run `node --test tests/local-semantic.test.js` for actual loopback HTTP fixture tests covering the strict BGE/Chroma contracts, hybrid fusion, failures and independent namespaces. Run `node --test tests/local-atomic-index.test.js` for real SQLite transaction-failure injection, prior snapshot preservation, file-manifest change detection, same-ref reuse, actual changed-only FTS writes, ranked full-rebuild parity, atomic legacy migration, manifest/content tamper denial, graph parse-cache reuse, moved-import resolution, clean graph parity, conservative Python static call/inheritance evidence, shadowing and relation digest repair, and build-lease isolation. These fixtures, including the atomic-index baseline PR #57 and local-folder onboarding tests, do not prove a live external Chroma installation, BGE inference, paid-provider acceptance or hosted release. The Node.js 24/POSIX installer and vector-disabled private offline backup/restore are tested; vector-aware backup and source rebinding remain pending.

## Optional read-only integrations

A durable owner may explicitly enable a scoped local machine credential for the CLI, SDK or installed Chrome extension. This is independent of browser login and uses the same exact loopback listener only. Install the locked optional API schema dependency and follow the [verified standalone API activation and grant-management guide](../api/README.md#verified-standalone-loopback-activation). No API grants are created automatically; hosted demo and remote network access remain disabled. Ordinary local UI setup does not require this optional dependency.

Open **Integrations** from the local chat gear menu to see SDK, CLI, MCP and Chrome Extension setup, client status, exact copyable commands, and password-owner credential issuance/revocation. Credentials are shown once and copied only on explicit request; no machine credential is created merely by opening the page. MCP now has a verified same-computer stdio client over the scoped SDK/CLI grant and the loopback knowledge API; see [MCP setup](../mcp/README.md#connect-a-real-local-agent). The agent host must launch it explicitly, and no remote MCP listener is mounted. The owner-only Chrome ZIP download is available only after building the current version into the fixed private runtime subdirectory `chrome-extension-release`, using the exact build command displayed in Integrations. The server re-verifies every download against the exact current approved extension source bytes and checksum, refuses missing, altered, wrong-version, symlink or extra files, and exposes no arbitrary runtime files. No hosted demo navigation or download route is added.

### Optional native Email OTP (local owner)

The local password remains the primary recovery method. Email OTP is optional;
it is not enabled during installation and never contacts the hosted demo's
identity service. Set the durable local password before enabling email.

1. Stop the local workspace. Bind the operator-approved owner mailbox in a
   private terminal:
   `node standalone/index.js bind-mailbox <private-runtime-dir>`.
   Enter the mailbox (or REMOVE) and confirm BIND. The command refuses a
   running workspace, preserves the password and clears older SMTP
   candidates/activations. No email is sent.
2. Install the optional pinned SMTP component:
   `npm ci --prefix shared/smtp-runtime --ignore-scripts`.
   Provide SMTP_AUTH_PASSWORD in the private local server environment or
   place the password in `<private-runtime-dir>/credentials/smtp.credential`
   (0700 directory and 0600 regular single-link file on POSIX). Never put a
   password in settings metadata, command arguments, source, or browser text.
3. Restart the workspace with its existing private config and sign in using
   the owner password. Open Project Settings → Authentication & email.
   Enter SMTP host, port, required STARTTLS or implicit TLS, sender,
   username, dedicated credential reference and bounded timeout. Save
   candidate. Saving does not send mail or change the previous active
   configuration.
4. Only when ready, click Send verification code. Enter the six-digit code
   received at the bound mailbox and click Verify & activate. The old active
   settings remain in effect if the code or delivery fails. A successful
   activation revokes stale Email OTP sessions/challenges, not password
   sessions. Restart the workspace to load the verified active transport.
   The local login page then offers both Password and Email OTP.
5. Use the password to change these settings, disable Email OTP, or change
   the password. OTP sessions cannot save administrator settings or change
   the password. Password recovery remains the existing explicit stopped-
   workspace recovery command. Missing SMTP credentials or runtime dependency
   do not prevent password sign-in.

SMTP integration is verified with synthetic injected transport and actual
local HTTP/authentication; an operator-provided SMTP account must still be
verified by the explicit test step. For credentials, TLS, retry limits and
restart snapshot limitations, see [Authentication and permissions](../docs/access.md).

### Manual Researcher

After setting its independent provider and budget in Project Settings, open
Researcher from the local workspace menu using the durable owner password.
Select an approved indexed file, queue it (no model call), then explicitly
acknowledge the possible cost and Run. Review the durable job stage or cancel
a running job; completed notes are private generated artifacts with source
citations, not updates to the approved source index. Nothing is automatically
scheduled or rerun after restart. Manual execution is verified with synthetic provider responses, not a live paid provider. See [Researcher](../docs/researcher.md).

### Optional scheduled Researcher worker (off by default)

A fresh workspace has no schedules and no background model worker. Configure
the independent Researcher provider and budget, then use the Researcher page
to explicitly approve an exact indexed file/revision, interval and finite
occurrence count, acknowledging possible provider cost. Saving an approval
does not contact the provider.

To opt in as trusted local operator, stop the existing workspace, then start
with the same private config and explicit process environment:

```sh
PROJECT_BRAIN_RESEARCH_SCHEDULER_ENABLED=true npm run start:local -- /absolute/private/runtime/config.json
```

Omit that variable (or set it to false) to start with scheduled ticks disabled.
Only the actual locked workspace worker can dispatch approved due occurrences;
the browser cannot trigger a worker tick. Pause a schedule from the
password-protected Researcher page. Shutdown aborts and waits for the active
tick before closing the database. Missed intervals are skipped, uncertain
occurrences require explicit stopped-worker recovery, and any new schedule
requires fresh owner approval. See [Researcher](../docs/researcher.md).


## Private offline backup and restore

This Linux/Node.js 24 workflow is for one **stopped, vector-disabled** standalone workspace with a durable password owner, an installer-owned private `config.json`, and a verified ready format-2 local index. It supports either approved local Git or approved local-folder sources at their existing pinned revision. It does not read or copy external sources during backup, change credentials on the original runtime, contact a provider, or touch the hosted demo.

Choose a private owner-only directory on trusted encrypted storage **outside the Project Brain checkout, all Git checkouts, source and runtime**. The command creates the final named directory itself and refuses an existing path. Stop the original workspace, including all process/worker activity. From the Project Brain repo:

```sh
umask 077
mkdir -m 700 "$HOME/pb-private-backups"    # only if it does not already exist
npm run backup:local -- /absolute/private/runtime/config.json "$HOME/pb-private-backups/example-2026-12-27"
```

Read the warning and type `BACKUP` at the interactive prompt. A successful backup contains exactly:

- `config.json` (private pinned source/runtime configuration),
- `local-owner.json` (owner UUID, password hash, generation, optional mailbox),
- `workspace.json` (source/owner binding and namespace),
- `workspace.sqlite` (index, evidence bodies, chat history, profile, ledger, research and private settings),
- `backup-manifest.json` (format, source/ref, verified index digests, file sizes and SHA-256 checksums).

Treat **the entire backup as sensitive private data**, including stored evidence, history, settings, password hash and owner record. The workflow does not encrypt the backup; which means the operator must use trusted encrypted storage and not share, email, commit or publish these files. It copies no external source checkout, environment variables, provider or SMTP credential files, generated Chrome ZIP, or unrecognized runtime files. Indexed evidence in the database may nevertheless contain sensitive material, so never treat it as a public export. SHA-256 detects accidental corruption; it does not prove trust or authenticity of a maliciously replaced backup. Only restore backups you created and trust.

Restore is an explicit new-copy operation. Make an owner-only parent directory outside the source, original runtime and backup. Choose a free, **different** loopback port, and keep the original stopped while verifying the recovered copy. Example:

```sh
mkdir -m 700 "$HOME/pb-private-restores"   # only if it does not already exist
npm run restore:local -- "$HOME/pb-private-backups/example-2026-12-27" "$HOME/pb-private-restores/recovered" 8081
npm run start:local -- "$HOME/pb-private-restores/recovered/config.json"
```

Type `RESTORE` at the prompt. This checks the manifest and every checksum, SQLite integrity and foreign keys, ready checkpoint, current published index/content manifest, workspace/owner identity, and the exact original approved source revision. It requires the source still be at its original canonical path and binding: clean pinned Git commit or identical folder root/device/inode and content ref. Source migration, changed paths, folder inode changes, repinning as part of restore, and source-unavailable/off-machine restores are not inferred or supported. The original runtime itself need not be available to restore, but this is not an original-path overwrite or a source backup.

The restored copy preserves the durable owner identity and password, source pin, index, chat/profile/history, completed Researcher data and usage ledgers. It rotates the copied owner generation, revokes copied machine API grants, disables both AI workload settings, clears SMTP activation/candidates, pauses active schedules and marks pending research jobs/running occurrences interrupted. This deliberately avoids old keys, mail, provider calls and automation replay. No plaintext provider/SMTP secrets are copied; sign in with the preserved password and separately reconfigure fresh credentials, SMTP, integration grants, and any schedules only after checking history and search. A future source rebind or full deployment migration is not implied.

The runtime lock prevents backup while a workspace is running. Start the restored copy without `PROJECT_BRAIN_RESEARCH_SCHEDULER_ENABLED` unless explicitly enabling its worker; copied schedules are paused and old dispatch settings are disabled even if the worker is enabled. Pending repin/owner locks, SQLite WAL/SHM/journal sidecars, unsupported vector mode, unavailable ready manifest, non-private/symlinked/hardlinked files, existing destinations and unexpected backup members are refused. This first implementation bounds SQLite at 1 GiB. A failed/interrupted backup may leave a private partial directory without a valid final manifest; a failed/interrupted restore may leave a **locked** private partial directory. Never manually unlock it or use it as a live workspace. Preserve for local review or remove that exact designated incomplete copy after confirming its purpose; retry with a **new** destination. Neither failure overwrites the original. Old ordinary workspace locks are never automatically cleared.

Run `node --test tests/standalone-backup.test.js` for disposable Linux fixtures: actual private folder and Git installer, verified backup, real standalone restore/restart, preserved sign-in/history/citations, stale API grant rejection, disabled provider/SMTP settings, paused schedule, and refusal of running/unsafe/tampered/unapproved copies. Vector/Chroma collections, externally provisioned credentials, encryption/key management, archive portability, cross-platform ACLs and in-place recovery remain outside this first tested scope.


## Staged private source registry

This section documents the original **registry and isolated indexing** step toward multiple approved sources. Subsequent sections document the currently supported live onboarding, source-scoped Chat/history, grants and grouping. Newly registered sources are not automatically indexed; an explicit offline index command can publish an independent verified FTS/CodeGraph snapshot, optionally with its own verified local Chroma collection when the workspace already has a configured vector mode. A separate explicit activation can expose that exact indexed candidate through a dedicated password-owner retrieval/page contract. At that registry stage, ordinary Chat and machine grants were primary-only; later sections describe explicit candidate routes and grants. Chrome remains primary-only. There was **no cross-source fallback, source switch, remote checkout, live refresh or multi-user ACL activation in this step**. Registration establishes an approved immutable identity and pinned candidate for later explicit indexing and routing.

Use Linux with Node.js 24, complete owner password setup and the initial source index, stop the workspace and use a private interactive terminal:

```sh
npm run sources:list -- /absolute/private/runtime/config.json
npm run sources:add -- /absolute/private/runtime/config.json
npm run sources:index -- /absolute/private/runtime/config.json staged-source-slug
npm run sources:disable -- /absolute/private/runtime/config.json staged-source-slug
npm run sources:rename -- /absolute/private/runtime/config.json source-slug
```

The first registry operation migrates only the existing independently verified legacy source to an owner/workspace-bound SQLite registry. Its existing slug is unchanged; a durable UUID is assigned once. Listing returns its display label, slug, UUID, kind, exact ref, count, registry state and derived index status, not absolute paths, origins, owner generations, credentials or source contents. The primary's current revision is derived from the exact installer config plus verified published index; a legitimate same-bound folder repin updates that registry view without replacing its UUID. A historical Git primary's branch is explicitly marked unknown rather than guessed; the optional stopped-owner binding procedure below requires its existing exact approved commit. The registry does not replace existing config or source authority.

Add asks for the source kind (local Git or local folder), exact canonical absolute approved directory, unique permanent slug and a non-sensitive display label. The approved root is that exact directory. The slug defaults to its sanitized basename; when basenames collide, choose distinct slugs (display labels may match). IDs and slugs are immutable, and the same/all overlapping source paths or physical bindings cannot be registered more than once. The source cannot overlap private workspace storage. For a Git source, explicitly choose `LOCAL` to approve a local checkout without remote-origin verification, or provide its **exact credential-free HTTPS origin**. Prepare the desired branch in a separate clean checkout or worktree before registration. The command reads only the currently checked-out branch and its full commit (or explicitly identifies detached HEAD). It does not switch branches, fetch, clone or infer a moving branch tip. Credentials remain out of origin strings and terminal output.

Type the precise `SCAN <slug>` to approve reading the selected source. The command uses the existing bounded approved-source loaders, excludes disallowed files, and previews the branch state, exact revision and included/excluded counts. Type the exact `REGISTER <slug> <full-ref>` to approve this staged snapshot. It rechecks the candidate source binding, branch/ref, content manifest and current owner/workspace authority before committing registration. A changed, unapproved, invalid or conflicting candidate is refused without committing a candidate row. The first registry operation may still initialize the legacy primary metadata even if a later candidate is cancelled.

Registry states:

- `primary`: the sole configured live source of the existing single-source runtime (not a server-health indicator).
- `registered`: approved staged source, possibly with a verified private index, explicitly **not serving**.
- `disabled`: permanent non-serving tombstone; UUID, slug and binding remain reserved.

### Publish an isolated candidate index

For a stopped local workspace, run `npm run sources:index -- /absolute/private/runtime/config.json staged-source-slug`. If workspace vector mode is disabled, the candidate uses FTS/CodeGraph only. If the existing private workspace is explicitly configured for local Chroma, choose `fts-only` or the exact configured mode (`semantic-bge` or diagnostic `lexical-chroma`) at the candidate index-mode prompt. This neither installs nor reconfigures Chroma/BGE endpoints. It cannot index the primary or a disabled/unknown source, and does not change source authorization; activate separately if desired. Type `SCAN <slug>` to re-read the exact registered pin. The command verifies its canonical physical root/checkout binding, Git branch and full commit or folder content ref, approved manifest digest and file count. Then type the exact `INDEX <slug> <full-ref>` to approve indexing the displayed snapshot. A second source scan and current owner/workspace/registry recheck precede atomic SQLite publication of the candidate's own slug-scoped FTS, graph, manifest and checkpoint. FTS-only performs no vector call. A deliberately selected configured vector mode uses only the already provisioned loopback Chroma/BGE services; its immutable collection must verify before SQLite publication and before a per-source mode proof is recorded. No paid provider, external network, source execution, checkout, or update of a moving branch tip occurs. A changed candidate is refused by the index command; use the explicit same-bound candidate repin workflow below, preserving its existing verified index mode. The current primary's explicit repin remains independent.

The index status is derived from the actual exact approved published checkpoint and manifest, not a second writable registry readiness flag: `not-indexed`, `ready`, `failed`, `pending`, `unavailable`, or `disabled`. `ready` means only verified private local index data, not access authorization. A repeat of the same approved ready index verifies it without rewriting it. A failed atomic publication leaves no partial candidate index and permits explicit retry of the same exact pin. A pending/ambiguous build or inconsistent published evidence is refused without clearing its lease. A process crash can leave a workspace lock; do not automatically remove it. After a verified stopped-process lock review, a completed atomic publication is recognized by its independently verified checkpoint, even if the process exited before printing success. Candidate indexing does not change the primary or its history. An explicit mode change requires deactivating any selected-source ACL first. Switching between FTS-only and the already configured vector mode preserves existing vector collections and never deletes or overwrites another source. A semantic publication with no completed mode-proof record is `unverified` and cannot activate until explicit same-pin verification/retry.

To disable a registered candidate type `DISABLE <slug>`. Disable neither reads nor deletes that candidate's files, and works if the directory has gone away. Any verified candidate index stays private and retained; disabled status never authorizes access. It never reuses a tombstoned identity. Disabling the current primary is refused until actual multi-source routing/authorization gates exist. Candidate selected-source activation is separate and explicit; the later rename and Chat source switching sections describe the supported current operations. The registry is capped at 50 total identities including tombstones; no automatic cleanup or reuse occurs.

The registry is durable private SQLite metadata inside `workspace.sqlite`, covered by the existing vector-disabled private backup/restore file checksum. A restored copy preserves candidate UUIDs, labels, pins, verified published indexes and disabled states but explicitly deactivates copied selected-source permissions and does not scan those candidates. The backup/restore workflow independently checks all published candidate namespace manifests against their approved pins, rejects unapproved, corrupt or pending namespaces, and refuses a destination overlapping any registered source root. Only the original primary is re-read from its pinned source during restore and remains serving. Paths and source-binding metadata are sensitive private records inside the backup. Do not publish or share them. Owner identity, workspace binding, verified legacy manifest, stopped lock and absence of recovery/SQLite journals are required for registry management. No automatic stale-lock removal.

Run `node --test tests/standalone-source-registry.test.js` for disposable synthetic tests of legacy migration, exact Git branch pins and separate worktrees, same-basename folders, collision rejection, changed/cancelled candidates, disabled tombstones, primary retrieval/history, cross-source API refusal, same-bound primary repin, real candidate FTS/graph publication and search in isolated namespaces, atomic failure/retry, process-crash and pending-lease refusal, exact Git branch/physical binding checks and actual multi-index backup/restore persistence. Later work must implement source-scoped Chat history and UI selection, candidate repinning, multi-source API grants, Researcher/scheduler ACLs and source-aware settings, without changing this immutable identity or weakening exact revision checks.


### Explicit selected-source retrieval access

A candidate's verified `ready` index alone does not authorize reading it. Stop the workspace and deliberately activate an exact registered, indexed source:

```sh
npm run sources:activate -- /absolute/private/runtime/config.json staged-source-slug
npm run sources:deactivate -- /absolute/private/runtime/config.json staged-source-slug
```

Activation requires durable local owner authority, the stopped workspace lock, a verified ready index/mode proof matching the registered exact pin, and two independent scans of that registered binding. Type `SCAN <slug>`, review the exact source UUID/ref, then type `ACTIVATE <source-UUID> <full-ref>`. No index rebuild, source checkout, external network or paid provider call occurs. For a configured vector-mode candidate, activation read-only verifies the exact already-built local Chroma collection and source-derived snapshot (including stored vector rows); it never creates a missing collection. The private ACL binds the exact registry identity/manifest, source UUID/slug/ref, durable owner generation and activation version. At most eight current valid candidate activations are allowed. The `selectedAccess` registry field describes the configured ACL (activated, invalidated, deactivated, disabled or not activated); it is not server-health status.

Restart the local workspace. Only explicitly activated and independently revalidated candidate pins are eligible in the separate selected-source contract. Startup verifies each eligible candidate's exact source binding, branch/content revision and index independently, without reading inactive candidates. Unavailable/changed candidates are excluded without falling back to a different source or preventing the existing primary from starting. The immutable indexed snapshot is used for retrieval; no live filesystem reads occur for search/page. Owner password change, mailbox rebind, recovery reset, revocation or changed ACL epoch invalidates existing activations; nothing auto-reactivates them. For reversible revocation while stopped, type `DEACTIVATE <slug>`; permanent registry disable revokes the same ACL and retains its index/tombstone. Neither needs the candidate directory to exist.

The new loopback-only endpoints require the existing **password-authenticated owner session** (not bootstrap key, OTP-only, API bearer or unauthenticated), exact same-origin JSON POST, and current `X-AI-Brain-CSRF` header. No public/remote endpoint, API grant integration or browser UI source switch is added in this phase. They are intended for an authenticated local UI/client contract; do not place session cookies or CSRF values in URLs/logs/scripts.

| POST path | Exact body |
| --- | --- |
| `/local/sources/available` | `{}` |
| `/local/sources/search` | `{"sourceId":"<activated UUID>","ref":"<full exact ref>","question":"How does this module work?"}` |
| `/local/sources/page` | `{"sourceId":"<activated UUID>","ref":"<full exact ref>","path":"<source-slug>/README.md"}` |

Available lists safe UUID, slug, label, kind, branch/branch-state, configured index mode and exact revision for authorized verified candidates only. Search returns bounded FTS/CodeGraph citations, scoped graph relationships, static Python relations, and vector citations only for an explicitly selected verified vector mode, from that one exact source (no generated answer, cross-source fallback, history write or paid provider call). An explicit FTS-only candidate uses a separate vector-disabled retrieval adapter and makes no Chroma/BGE requests. For a vector-mode candidate, collection identity/hash, metadata and count are rechecked before/after query, and the selected response is withheld if vector readiness fails rather than silently returning FTS as semantic success. Page returns only the requested path in that source's matching stored indexed snapshot. Requests with unrelated UUID/ref, path prefixes, missing CSRF, wrong origin, stale generation, disabled or unactivated candidate are refused. Authorization and exact index readiness are checked before, during and after retrieval; invalidated and foreign-scope results are withheld. The contract bounds request size, time and concurrency. Original primary Chat, history, Researcher, scheduling and machine grants are unchanged. A private restored copy explicitly deactivates all copied selected-source ACLs; the owner must separately activate them again after verifying restored data.

The next browser phase will use the existing-style compact Project/Source selector near chat title, show source name plus branch/folder and pinned revision, and start a separate source-bound conversation when changing the source. It must never silently mix a different source into an existing conversation.

Run `node --test tests/standalone-selected-source.test.js` for actual loopback retrieval/page, unactivated/foreign/wrong ref/path denial, password vs OTP, same-origin/CSRF, retained primary history/API, independently unavailable activated source, deactivation/disable, owner generation invalidation, restored activation deactivation and in-flight revoked/foreign-result withholding fixtures.

### Local dashboard

Open Dashboard from the local chat menu or workspace navigation. A password-authenticated owner can inspect counts for the approved pinned source, current index comparison status, vector readiness and count, and current-reference Researcher jobs and schedules. Chat and Researcher show separate UTC-day ledger summaries, including failed and outstanding reservations, reported token measurements and reservation bounds. Unknown usage remains unavailable rather than zero, and the page never estimates billing. Local vector health is a bounded service metadata check; disabled/unavailable vectors do not imply a zero count. Refresh does not start indexing, execute a schedule, create/recover a ledger reservation, or contact a paid AI provider. No raw filesystem paths, provider credentials or job contents are returned.

### Source-scoped chat history foundation

The private local history schema now backs the existing local primary chat and history routes. The first durable authenticated owner use creates or syncs the verified primary registry UUID under the already-held runtime lock and migrates its history. Bootstrap login alone cannot create or migrate history. Existing password and OTP primary history use the same source-bound store; the selected-source history routes are available to a password-authenticated owner; selected-source Chat execution is also available to the password-authenticated owner through an explicit source UUID/ref route. Its migration atomically assigns legacy chat IDs to the original verified primary registry UUID without copying or deleting turns. Each new chat has an immutable source binding; each new turn records the exact approved revision. Legacy turns with consistent cited revisions retain that revision, while uncited old turns are marked unknown rather than assigned a newer revision. Historical turns stay visible within their authorized source history, but cannot be reused as current-revision context or idempotent replay. All operations require a fresh trusted source authorization; email OTP does not authorize candidate source history. Private backup/restore verifies the mapping, owner/workspace binding and stored result scope and preserves existing chat IDs. A migrated database intentionally refuses the old unscoped history initializer. Existing primary routes never list or mutate other source histories. The password-owner browser source selector uses these scoped routes.


### Multi-source local Chroma proofs

This feature is for a workspace whose original local vector configuration has already been deliberately set up and independently verified. It does not activate external services or rewrite the workspace's vector endpoint/model/namespace. Candidate mode is selected explicitly at `sources:index`:

```text
Candidate index mode (fts-only or semantic-bge):
```

Choose `semantic-bge` to use the local BGE worker + Chroma, or `fts-only` for no vector calls. A workspace configured for `lexical-chroma` instead offers `fts-only` or `lexical-chroma`, which is deterministic lexical similarity, **not semantic AI**. The candidate is still registered but not exposed until `sources:activate` succeeds. To change mode, stop the workspace, deactivate the candidate, run the exact same-pin index command choosing the new mode and approve it, then explicitly activate and restart.

Every vector collection retains the existing immutable naming contract using workspace namespace, stable source slug, exact ref, and (for BGE) body/artifact contract. Its verified metadata also binds model, dimensions, chunk contract, expected count and snapshot content digest. The private source-mode record binds the approved candidate identity, its workspace vector configuration, the exact collection identity hash and complete source-derived snapshot proof. A different source with the same file basename or commit cannot reuse the wrong collection. Read-only verification never creates, repairs, deletes or promotes collections. Invalid/partial/foreign collections remain for explicit review; retried complete exact snapshots reuse verified existing collections rather than re-embed unnecessarily.

The registry reflects the independent local index status and index mode. `fts-only` means no vector calls for that source; `semantic-bge` or `lexical-chroma` is the explicitly persisted configured proof; `unverified` means no acceptable mode proof exists (even if SQLite publication completed). Activation requires the exact proof plus source and owner binding; changing mode invalidates/revokes old selected ACL authority. A candidate-specific vector failure never silently selects another source or returns a FTS substitute as a successful semantic answer. Page reads still return exact approved stored SQLite evidence, without executing a vector query. A configured mode listed in the source metadata is not a permanent service-health guarantee.

The existing **vector-disabled** backup/restore remains supported; portable backups of externally provisioned Chroma collections/vector-mode workspaces remain separate work. The original primary still uses its previously configured vector adapter and existing authorization. Browser ComboBox source selection, source-bound chat history, multi-source machine grants and Researcher are subsequent integration phases.

Run `node --test tests/standalone-multi-source-vector.test.js` for actual synthetic loopback HTTP protocol acceptance: semantic primary and separately registered candidate, candidate FTS-only/semantic switches, exact independent collection names and source metadata, proof-bound vector citations, wrong collection/digest/vector chunk denial, interrupted proof recovery, failed partial semantic build preserves previously verified FTS state, lexical diagnostic vectors and same-ref/distinct-slug proofs. These are disposable protocol fixtures, not evidence that production Chroma/BGE model artifacts or an HP service have been installed or tested.

### Selected-source history HTTP

Password-authenticated local owner only: POST `/local/sources/chats/available` with an empty JSON object lists the primary source and independently activated exact-ready candidate sources, each with immutable source ID, exact revision, label, branch state, configured index mode and a primary flag. It does not list raw source paths or activate candidates. The existing `/local/sources/available` remains candidate retrieval-only. POST `/local/sources/chats/{list,create,get,rename,pin,delete,delete-turn,delete-turns,import}` requires explicit exact `sourceId` and `ref` on every request, plus the action-specific chat ID/fields. Mutations and reads recheck the password session and source proof, do not change another source history, and do not contact an AI provider. Existing OTP sessions retain primary-only history through legacy routes. The history endpoints themselves do not generate answers; use the explicit Chat route below. The password-owner browser selector uses these scoped routes.

### Selected-source Chat HTTP

POST `/local/sources/chat` with exact `sourceId`, `ref`, `chatId`, `requestId`, `question` and explicit `mode` (retrieval or AI). The password-authenticated selected source proof, bound history, current indexed evidence and configured vector mode are rechecked before retrieval, provider dispatch, each validated streamed section and final history publication. Semantic/lexical vector failure stops this selected request rather than silently falling back to FTS or a different source. Chat uses the same existing configured Chat provider and owner/deployment ledger as the primary route, without additional provider calls; the primary and selected Chat paths share one local request gate. Completed exact request IDs replay saved results without billing again, even if the provider was subsequently disabled. JSON returns the completed result with its source descriptor; NDJSON clients receive actual stages and, only for supported official provider SSE, validated complete cited sections. Disconnect/Stop cancels pending work; only the final authorized result is committed. Existing primary legacy password/OTP routes remain unchanged. The local password-owner browser selector uses this explicit route for the chosen source.


### Read-only Sources management page

Open **Sources** from the existing local chat menu or workspace navigation. The password-authenticated owner can inspect the approved primary and registered candidates, permanent UUID/slug, display label, Git branch state (or documentation folder), exact pinned revision, registry lifecycle, verified SQLite/FTS/CodeGraph readiness, configured per-source vector mode, activation **configuration** and available index-change counts. A legitimate primary repin is shown at its current verified revision even if the private registry metadata has not yet been synchronized by the trusted history/registry workflow. A not-yet-initialized registry is presented as such, not assigned a fake UUID.

This page is deliberately read-only. Refresh verifies persisted index data and metadata without scanning source directories, querying Chroma, initializing or mutating the registry, issuing AI requests or changing activation/configuration. The displayed configured activation is not a runtime availability/health check. A missing candidate folder can still have a verified retained snapshot, while selected-source access may be unavailable. Raw filesystem paths, origin URLs, credential material and owner-generation proofs are not returned.

Use the live Sources Add an approved source form, or the copyable stopped-terminal commands, to add a Git/folder source. The form requires password-owner authentication, explicit read approval, exact preview and separate confirmation within five minutes. A confirmed registration is queued once in the shared worker, including when used in multiple project groups; the source is not served before its verified publication. Use the terminal commands to list inventory, rename an existing display label, explicitly publish an index, activate/deactivate selected-source access or permanently disable a candidate. Replace the private config example path and source slug, stop the workspace using its approved procedure, and perform each separate interactive approval in a private terminal. Desired Git branches must be prepared as clean independent checkouts/worktrees; the registry only records exact checked-out pins. The page also explains the supported same-bound primary documentation-folder repin (vector-disabled only). Primary vector-aware revision updates require explicit proof binding and the same-mode stopped-terminal workflow; live registration is available, while rename/delete/deactivate/explicit repin remain stopped-owner operations. Use the stopped owner terminal `sources:rename` command with the permanent slug of the primary or a non-disabled candidate. Enter a non-sensitive 1–80 character label (trimmed and NFC-normalized), then type the exact `RENAME <slug>` approval. Only the display label and metadata timestamp change; source UUID/slug, exact pin, proof, permissions, history and index remain unchanged. No candidate content scan, vector call or provider call occurs. Disabled identity tombstones cannot be renamed.

The authenticated read-only contract is `POST /local/source-management/status` with exact empty JSON `{}`, local password session, same-origin and CSRF. The page uses the existing local shell and Shoelace components. `node --test tests/standalone-source-management.test.js` verifies actual HTTP owner/OTP denial, primary and staged/disabled candidate metadata, exact incremental counts, no implicit registry initialization, no database mutation during refresh, safe response contents and existing navigation links using disposable synthetic sources. Browser visual acceptance remains a separate check.

### Refresh an existing candidate (preserve its verified index mode)

Stop the workspace. An indexed, registered candidate must be explicitly deactivated before updating it. Prepare a clean checkout of the same approved Git branch (or the same detached checkout) with the new commit, or edit the same bound local documentation folder. No fetch, checkout, or source execution is performed.

```sh
npm run sources:deactivate -- /absolute/private/runtime/config.json candidate-slug
npm run sources:repin -- /absolute/private/runtime/config.json candidate-slug
```

Type `SCAN <slug>`, review the exact old/new revisions and added, modified, removed, renamed and unchanged file counts (up to 50 changed paths per category), then approve `REPIN <slug> <old-full-ref> <new-full-ref>`. The same physical directory, Git branch/origin or folder binding, and exact manifest are checked again. Registry identity and history are unchanged; an atomic SQLite transaction publishes the new index, registered revision and disabled ACL proof. It never activates access. The previous ready revision stays intact if the transaction fails. The candidate retains its exact index mode. FTS-only performs no Chroma or embedding calls, even in a configured semantic workspace. Semantic/lexical refresh verifies the prior collection identity, exact snapshot and stored proof against the approved SQLite evidence; semantic mode reuses only body-compatible verified prior chunk embeddings and embeds new/changed chunks using the configured loopback worker. The new immutable collection and its proof must verify before the same SQLite publication commits the registry, index, mode and deactivated ACL. It never mutates or deletes a prior collection. Activate the new exact revision explicitly and restart; old citations are not silently redirected to the new revision.

If interrupted before commit, run `npm run sources:recover -- /absolute/private/runtime/config.json` in the stopped private owner terminal. Confirm the exact journal ID. Recovery verifies the same owner/workspace, old manifest/mode proof and exact new build lease, and restores the previous ready build state without rereading source content or querying Chroma. A completed orphan collection from a failed SQLite publication may be reused on an explicit same-revision retry only after full independent verification. An incomplete or incompatible orphan vector collection is retained and refused, requiring separate explicit recovery; no automatic deletion or fallback. It clears only a known candidate-repin lock with matching journal ID, current boot identity and demonstrably absent process; an ambiguous, live, different-boot or other lock is retained. A crash after commit but before lock removal may require manual lock review (no pending journal exists). Backup and unrelated registry operations refuse a pending journal. Live browser registration is supported separately; explicit repin/recovery remains a stopped-terminal operation.

### Browser project/source selection

The local password owner sees the existing Shoelace Project / source ComboBox in the chat sidebar. Options display the configured source label (with its stable slug when needed), exact recorded branch state and full pinned revision. Only the approved primary and independently activated ready sources are offered; the previous selection is remembered per browser tab only while the same exact UUID/ref remains available. A changed or missing pin requires explicit selection instead of silently switching to the primary. Switching clears the visible conversation, drafts, source viewer and provisional streamed sections, cancels the old request and reads the newly selected source history. Every history operation, Chat submission, saved-response recovery and candidate source viewer uses the explicit source ID/revision; historical citations do not open another revision. OTP owner sessions retain their existing single primary chat and history; hosted demo has separate explicitly approved public-source policy. The selector does not scan, activate, reindex, change branches or contact a model merely by switching.

### Bind the primary Git branch, without changing revision

The legacy Git installer records the full commit and approved checkout, but not the historical branch. It is unsafe to infer that branch from a moving HEAD. With the workspace stopped, prepare the **existing exact pinned commit** on the intended clean named branch in the same approved checkout, then run:

```sh
npm run sources:bind-primary-git -- /absolute/private/runtime/config.json
```

Type `SCAN <slug>` to verify the approved current source against its complete published SQLite index, then approve `BIND <slug> <branch> <full-ref>`. The branch, exact ref, physical directory identity and manifest are independently rechecked before writing the branch metadata. No fetch, checkout, provider, Chroma call or index mutation is performed. Detached or moved HEAD is refused rather than guessed; already bound branches cannot be silently switched. Stable source identity, revision and chat history stay unchanged. After binding, runtime startup checks the same branch, exact ref, owner/workspace, private config and physical checkout proof before any source/index/vector work; manually advancing the config is refused. Use the explicit primary Git repin workflow below for a new revision; do not edit the config or silently switch the bound branch.

### Refresh the bound primary Git revision (vector-disabled)

First complete the explicit named-branch binding above at the old verified commit. Stop the workspace. Prepare a clean committed new revision on the **same bound Git branch in the same canonical approved checkout**. This command never fetches, switches branches, runs source code or contacts a provider/vector service.

```sh
npm run repin:git -- /absolute/private/runtime/config.json
```

Type `SCAN`, review the source slug, branch, full old/new revisions and changed-file preview, then type `REPIN <slug> <old-full-ref> <new-full-ref>`. The content manifest and physical branch binding are checked again. A durable owner-only journal (the shared historical filename is `folder-repin.json`, Git journal format version 2) records both exact immutable config bytes, owner/workspace proof, old/new registry/source manifests and the exact SQLite build lease. Startup, backup and owner reset refuse an unresolved journal. The same atomic SQLite transaction publishes the new FTS/CodeGraph index, checkpoint and primary registry revision while preserving the stable UUID, label, branch, origin/root binding and history. No previous citation is redirected. A failed publication retains the old registry/index and restores the original config. If the checkout already advanced, old startup still requires the matching old commit or an explicit successful repin. The new config must be used after successful publication.

For an interrupted transaction, in the stopped owner terminal run `npm run recover:git -- /absolute/private/runtime/config.json` (same recovery engine as `recover:folder`). Approve the exact journal ID only. Recovery verifies the old/new config bytes, workspace/owner and registry/index/manifests, exact bound branch identity and lease, and finishes the verified old or new state without reading current Git contents. SQLite performs its own atomic rollback if interrupted. Live or ambiguous process locks, changed root, changed owner, mismatched proofs and unknown leases are refused, never silently cleared. A crash after journal removal but before lock cleanup may require manual stopped-process review; preserve uncertain locks. Vector-aware primary repin uses the separate proof-bound workflow below; no live browser source mutation.

### Portable JSON chat export

The chat menu offers Markdown and version 1 JSON (format `project-brain-transcript`). JSON exports only the selected authorized chat title and complete saved question/answer text. It omits source metadata, provider details, identifiers, access settings, hyperlinks and comments; retrieval-only answers are labeled as retrieval and their citations are omitted from the portable transcript. The existing Markdown export retains its existing citation-path behavior. JSON can be reimported as unverified transcript text, never as source authorization or grounding. The 1–50 complete turn and 64 KiB import bounds are enforced without silently truncating; use Markdown for larger chats. Local JSON export reuses the exact already-loaded authorized source/chat history in memory until invalidated by chat/source switches, submissions or history mutations. A fresh authorized history read is required when no matching snapshot is loaded; hosted export always performs its existing fresh invitation/source-policy check. No model is called for either export.

### Candidate-scoped machine integration grants

A password-authenticated owner can explicitly issue a separate SDK/CLI/MCP read-only bearer credential for one currently activated, exact candidate in its verified index mode through the [owner management API](../api/README.md#verified-standalone-loopback-activation). Status lists eligible verified candidates; issuance explicitly requires source UUID and exact revision in addition to the normal credential options. Existing primary-only grants, including Chrome, keep their prior behavior. The candidate credential cannot read the primary or another candidate and cannot survive a changed activation version, revision, source proof or owner generation. FTS-only grants never initiate Chroma or embedding requests; diagnostic lexical Chroma and semantic BGE grants require the exact verified vector proof before and after every search or indexed page. If vector proof fails, the machine read fails without fallback. No grant initiates Chat/Researcher requests. The same global grant/rate limits and restore revocation apply. Open Integrations and choose the Project / source in the existing ComboBox. The visible source slug and full pinned revision identify the one approved grant. The primary is shown on first load; if the selected candidate disappears or its pin/index mode changes, choose again explicitly. Selecting Chrome while a candidate is selected clears that selection and offers only the primary. The token panel displays the exact issued scope and clears on source/client change or dismissal. No multi-user or Teams authorization is implied.

**Upgrade note:** newer completed Mermaid answers may store a versioned artifact manifest within the private history result. Earlier standalone readers reject unknown stored result fields by design. Stop and create a verified private backup before upgrading; use forward-compatible restore/upgrade or an independently verified pre-upgrade backup. Do not perform a blind downgrade against a live newer workspace or modify history to bypass validation.

### Explicitly verify and bind an existing primary vector proof

This is the required preparation step for safe primary vector-aware refresh, not the refresh itself. An existing correctly provisioned semantic-BGE or diagnostic lexical-Chroma primary remains in legacy mode until explicitly verified. The Sources page distinguishes configured-but-unbound from a stored verified proof. For Git, first bind the existing exact named branch using the command above. Stop the workspace and keep the same approved old revision; the source and complete SQLite index must still match.

```sh
npm run sources:verify-primary-vector -- /absolute/private/runtime/config.json
```

Type `SCAN <slug>` and review the exact revision, mode and verified vector chunk count; approve `VERIFY <slug> <full-ref>`. This independently verifies the full existing immutable collection against the approved source-derived snapshot, including collection identity, digest, model/artifact, dimensions and exact vector rows. It performs no collection creation, vector embedding, repair or reindex; a missing or corrupt collection is refused. The stored primary proof and its binding are committed together, preserving source identity, configured mode, revision and history. Existing proof can be independently reverified, not silently replaced.

After explicit binding, runtime startup verifies the exact private config/owner/workspace, stored SQLite manifest and live immutable vector snapshot before serving and **does not auto-recreate or reindex** that primary collection. A missing/changed binding, proof or manually advanced ref is refused. Primary search requires the bound collection proof and returns unavailable rather than silently returning an FTS-only answer if vector verification fails. Candidate and unbound legacy paths retain their existing behavior. Sources shows stored proof configuration only, not a fresh Chroma health check. After binding, use the explicit same-mode primary repin workflow below; portable vector backups remain unsupported. No network outside the already explicitly configured loopback services is used.

### Refresh a proof-bound primary vector revision (Git or folder)

After explicit primary vector proof adoption, stop the workspace. Prepare a clean new commit on the same bound Git branch, or edit the same bound documentation folder. Use the existing `npm run repin:git -- /absolute/private/runtime/config.json` or `npm run repin:folder -- /absolute/private/runtime/config.json`. The exact configured semantic or lexical mode and existing loopback endpoints remain unchanged. Type `SCAN`, review the full old/new revisions, then approve `REPIN <slug> <old-full-ref> <new-full-ref>` (vector-disabled folder retains its shorter approval). Unbound, missing or mismatched primary proof is refused before vector writes.

The prior indexed source and immutable vector proof are verified before new writes. Semantic mode reuses unchanged verified chunks and embeds new/changed chunks; lexical stays diagnostic. Journal version 3 records exact old/new config, registry, mode, physical binding, lease and new verified vector proof. Registry, mode binding, index and checkpoint advance atomically. Previous collections, stable source identity and chat history are retained. On failure or interruption, use the matching stopped-workspace recovery command: it verifies the journal, manifest and mode proof without querying vectors or rescanning source. Complete orphans may be reused after independent verification; incomplete or incompatible collections are retained and refused. No automatic deletion or fallback. Start the exact new config after successful publication. Vector backup/restore and live browser mutations remain separate.

### Teams metadata (non-authorizing)

Open Teams from the local menu. Only the durable password-authenticated owner can view or explicitly create, rename or archive private team metadata. Labels are unique, bounded and case-insensitive; archived names remain reserved. Stable team UUIDs and optimistic versions survive restart and verified backup/restore, and the private metadata is bound to the same workspace and owner. No team membership, user admission, source permissions, additional accounts or email notifications are created by these operations. The page states this limitation explicitly. Profile job specialization remains a personal preference only. Manage local admission, memberships and explicit source permissions under Users.

Run `node --test tests/standalone-teams.test.js` for synthetic real HTTP permission checks, create/rename/archive, stale mutation denial, source access unchanged, persisted metadata, tampered owner binding refusal, verified backup/restore and actual OTP-session denial.

### Verified primary vector backup export

Stop your private Linux/Node24 workspace. Bind and verify its current primary vector snapshot first. Use a new private destination outside every source/runtime or Git checkout, on trusted encrypted storage.

```sh
npm run backup:primary-vector -- /absolute/private/runtime/config.json /absolute/private/new-backup
npm run verify:primary-vector-backup -- /absolute/private/new-backup
```

Approve `BACKUP VECTOR` explicitly. The normal private SQLite/config/owner/workspace backup and a versioned `primary-vectors.json` member are copied, checked independently, and bound by the new v2 manifest. The vector bundle contains only exact source UUID/slug/revision, immutable collection/model/artifact proof, source-relative IDs/paths/chunk hashes, numeric float32 vectors and row digests. It contains no raw document text, absolute source path, credential or loopback endpoint. The **whole backup is still sensitive**: the existing private config/SQLite members contain source descriptors, owner password hash, indexed evidence and history. No encryption or signature is supplied. Checksums detect corruption, not a malicious rewrite of the entire bundle and manifest.

Only the current proof-bound primary collection is exported, with a 32 MiB vector member limit and existing chunk/dimension bounds. Verification reads exact source-derived indexed rows, independently checks collection identity, vector bytes/digests, and copied SQLite binding. It never creates, deletes or re-embeds a collection. A candidate with verified FTS-only index can be included in SQLite; additional semantic/lexical or unverified candidate index proofs are refused, as are pending journals or invalid source bindings. Old revisions/orphan collections are not exported. The offline verification command independently checks exact bundle members, checksums, indexed source chunks and stored proof without accessing Chroma. Use only the explicit primary-vector restore workflow below for this v2 backup; the existing `restore:local` deliberately refuses it. A verified export alone is not a completed recovery rehearsal.

### Restore a verified primary vector backup into a fresh namespace

The v2 primary-vector restore creates a **new** private runtime on a distinct loopback web port and a freshly generated vector collection namespace at the exact configured loopback Chroma/BGE service/model. It does not migrate vector endpoints or change the approved source identity. The original pinned source must remain available at the identical approved path, physical binding and revision (and bound named Git branch). No additional semantic/lexical candidate collections are supported by this first slice.

```sh
npm run restore:primary-vector -- /absolute/private/backup /absolute/private/new-runtime 8082
```

Approve `RESTORE VECTOR`. The copied SQLite index and bundle checksums, exact source/chunks, numeric vectors and old immutable proof are verified. Import uses the saved float32 rows directly, without embedding or model requests, and refuses any preexisting target collection. The new immutable collection gets a different identity; every row is read back and verified against the export. Copied registry/mode/primary binding and FTS candidate mode scopes are rebound to the fresh namespace atomically; prior candidate activation is disabled. The existing copied-runtime restore protections rotate owner authority, revoke machine grants, disable provider/SMTP settings and pause schedules. Stable source IDs, index and history are preserved. Re-read the actual new proof before explicitly starting the new config.

If any step fails, the original workspace, backup and prior vector collections remain unchanged. The new partial runtime remains locked and a partial newly created collection is retained for manual review; retry only a new destination, not by clearing uncertain locks or overwriting collections. Export and restore do not enumerate, migrate or remove older/orphan collection revisions. Keep both backup and restored runtime on trusted encrypted storage. No external endpoint migration or production service operation is implied by the synthetic tests.

### Local member enrollment and account management

Open Users from the local owner menu. The durable password-authenticated owner may explicitly issue a one-time enrollment credential for a unique lowercase login handle (3-32 characters) and display label, with a 5-1440 minute expiry. The 256-bit credential is displayed once, stored only as a domain-separated hash, and never sent by email. Share it privately with the intended person, never in a URL, logs or public chat. They must open /member from the same computer in a separate local browser profile, redeem the credential once, and choose a private 15-128 character password. Enrollment does not sign the member in automatically. Sign in with the handle and password. Member sessions use separate scoped HttpOnly/SameSite cookies, CSRF for logout and bounded session/attempt limits. Owner password/OTP sessions remain unchanged.

Members have **no source access** until assigned to an active team with an explicit, currently valid source grant. Actual team memberships are managed separately. User accounts are real independently authenticated local identities, not email-verified identities or remote accounts. Owner can disable an account or invalidate its unconsumed invite; existing sessions are denied immediately. Disabled accounts cannot sign in or enroll. No automatic reactivation or password reset for members is provided by this stage. Verified backup/restore preserves member records but disables copied accounts, revokes enrollment credentials and requires explicit future re-admission; no copied member access is re-enabled. Run `node --test tests/standalone-members.test.js tests/standalone-teams.test.js` for synthetic local acceptance.

### Member-to-team membership

In Users, select an enrolled active member and an active team, then explicitly assign the membership. User and team UUIDs and current versions are verified; membership versions prevent stale assignments, reassignments and revocations. Member sign-in shows only that member's own active teams, never other users' records. Revoke a membership explicitly; archiving a team or disabling a member atomically revokes its active memberships. Verified backup/restore preserves the membership records but revokes copied active memberships and disables copied member accounts. Team membership alone is not source authorization. Explicit candidate read permission is described below; member Chat/Researcher/API grants remain denied. Run `node --test tests/standalone-memberships.test.js tests/standalone-members.test.js tests/standalone-teams.test.js` for actual synthetic local HTTP acceptance.

### Optional JS/TS AST named calls

Opt in with `npm ci --prefix shared/graph-runtime --ignore-scripts --omit=dev` and `PROJECT_BRAIN_JS_AST_ENABLED=true` before an explicitly approved local indexing publication. Without this optional parser, existing retrieval and declaration-only graph work; a requested AST build requires the pinned parser, never downloads it. Existing ready snapshots remain readable before rebuild. The bounded Babel AST subset resolves direct identifier calls inside simple top-level named functions or const arrows to a unique same-file declaration or direct named relative ESM import. Ambiguous bindings, writes, nested declarations, unsupported syntax and dynamic/member/optional expressions are skipped or unresolved. Both cited paths and exact ref are required, and static calls are not runtime dispatch or exhaustive compiler references. The hosted demo does not activate this local-only extraction.

### Back up and restore all current verified vector sources

For a workspace with several indexed repositories or folders, use the explicit v3 all-vector commands instead of the primary-only v2 export. Stop the private workspace first, with the primary proof bound and every included current vector candidate independently verified.

```sh
npm run backup:vectors -- /absolute/private/runtime/config.json /absolute/private/new-backup
npm run verify:vector-backup -- /absolute/private/new-backup
npm run restore:vectors -- /absolute/private/new-backup /absolute/private/new-runtime 8082
```

The same explicit `BACKUP VECTOR` / `RESTORE VECTOR` approvals apply. V3 contains the existing private SQLite/config backup plus `vectors.json`, containing every current verified semantic or lexical collection in source-scoped proof records. Source-relative path/chunk IDs, numeric vectors and digests are independently checked against each stored approved index; no raw content, absolute source paths, endpoint URLs or credentials are present in this vector member. The entire backup remains sensitive because it includes private database/config/owner material. FTS-only candidate indexes are preserved in SQLite without vector requests. Missing, extra, unverified or pending vector source proofs refuse the entire operation; nothing is silently omitted. Per-source vector JSON is capped at 32 MiB and total vector bundle at 64 MiB. Old revisions and orphan collections are not enumerated or exported. Existing v1 disabled and v2 primary-vector commands remain separate and refuse v3 bundles.

Restore uses a new private runtime and one fresh vector namespace on the same explicitly configured loopback service/model. Every exported collection is imported as exact saved float32 vectors, then independently read back and verified. No embedding calls, overwrites or deletes occur. New immutable collection identities and mode scopes are committed together in the copied database, preserving stable source IDs/revisions and history. Copied candidate activation, machine grants, provider/SMTP settings, member admissions and schedules are revoked/disabled using the stopped-workspace restore policy. The exact pinned primary source must remain present; candidate paths need not be present during restoration because vectors and evidence are verified from the private backed-up index. Candidate reactivation still requires the original approved source binding/revision and live proof. If any import fails, the new runtime remains locked and incomplete new collections retained, never removed automatically. Original sources, runtime, backup and collections remain untouched. Retry only a fresh destination; vector endpoint migration and older collection cleanup are not implemented.


### Read-only team source permissions

The password-authenticated owner opens Users, chooses an active team and an exact verified primary or activated candidate from the source picker (FTS-only, diagnostic lexical Chroma or semantic BGE), and explicitly grants read-only access. The private permission binds its source UUID, slug, exact ref, activation version and source proof, owner generation and optimistic grant version. A member must separately enroll, sign in via /member, belong to that active team, and explicitly choose a granted source. The member page searches approved indexed content and reads cited pages through a separate member-only cookie and same-origin CSRF-protected API. No owner login, chat/history, AI calls, management or machine grant is inherited.

Membership removal, member disable, permission revocation, team archive, generation rotation, activation changes, mismatched proof or unavailable index deny subsequent reads; active requests recheck the same membership/permission epoch before returning content. Existing grants apply to a newly assigned member of that team; revoke the team permission if it should not apply to future members. Restore revokes copied grants, memberships and member access. Prior authorized content already displayed cannot be retroactively withdrawn. Permissions do not follow a new revision automatically. Refresh and explicitly grant the new pin. This is loopback-only, not remote multi-user deployment. An unbound legacy vector primary is not eligible; use the explicit verified primary vector binding workflow first. Primary grants use a separate domain-bound source/workspace/index proof, not candidate activation or an owner session. A successful primary repin atomically revokes its old permissions, including if an earlier exact revision is later restored. Explicitly grant the newly approved revision. The candidate vector mode, collection identity/hash, count and exact indexed snapshot proof are checked before and after every authorized search or indexed page. Failure never falls back to FTS-only. FTS-only grants make no vector requests. Index mode is visible in the source picker; changing mode invalidates old authorization.

### Project groups (organization-only first phase)

Open **Project Settings → Project groups** with a durable owner password. Choose a main registered repository and one to seven related registered repositories or packages; a source can belong to more than one group. Assign a readable name and create the group. Edit or archive a group explicitly; changes are versioned, and archived names remain reserved. The workspace's primary source is not necessarily a group's main repository. Source display includes each source's exact pinned revision, configured index mode and registry/index/activation state. An unavailable or disabled member is not silently replaced.

The metadata phase stores private group organization only; the following sections describe later group retrieval, Chat and integration capabilities. Group membership never re-scans or duplicates a shared package's index, activates a source, changes access rights or calls a vector/model provider. Group search, Chat, dependency evidence and integration capabilities have distinct implementation and authorization contracts, described below. The existing individual source selector and permissions keep their prior behavior. Old private databases remain compatible; verified backup and restore preserve group organization without reviving copied permissions. See the [project groups development specification](../docs/development-project-groups.md) for exact contracts and acceptance sequence.

### Project group read-only retrieval API (second phase)

The Settings editor remains organization-only in the browser; the password-authenticated local owner now has separate **read-only** group retrieval routes. Use the existing same-origin session cookie and X-AI-Brain-CSRF, JSON POST, and exact group ID/version from the group settings list.

| Route | JSON body |
| --- | --- |
| /local/project-groups/search | {groupId,version,question} |
| /local/project-groups/page | {groupId,version,scopeDigest,sourceId,ref,path} from the exact search result |

Search resolves every group member against its own approved current source/ref and mode proof. It queries independent FTS/CodeGraph and, where explicitly proof-bound, semantic BGE or diagnostic lexical Chroma stores. FTS-only never contacts the vector service. One group request admits at most eight sources, two concurrent source queries, eight final citations, 16 KiB total excerpt bytes, and 30 combined graph/relation edges; the workspace permits one group request at a time and a cooperative 20-second deadline (synchronous SQLite verification can delay cancellation; overdue results are withheld). Full index proof is checked at entry and final delivery; request-local callbacks compare current bounded group/ACL/checkpoint metadata rather than hashing every index repeatedly. The result includes the immutable group scope digest, source-identified citations and per-source coverage, with no generated answer. Only actual relevant hits participate, main first and then deterministic reciprocal rank fusion. There are no cross-repository dependency edges yet. Same filenames in different repositories remain distinct.

Page reads require the exact scope digest and an explicitly authorized member source UUID/ref plus its canonical indexed file path (not a citation receipt; any indexed file within that member scope may be read); all group permissions and proofs, including vector-backed members, must remain valid. A changed group version, revoked/disabled member, changed source proof or failed required vector verification denies the whole group; no partial result, no implicit FTS/source fallback. A legacy unbound primary vector index is not eligible. Group membership still does not grant access or scan/index anything. These are owner-only routes, not member, bearer, OTP or hosted demo capabilities. Group Chat/history and cross-repository dependency evidence are separate implementation phases.

### Cross-repository package dependency evidence (third phase)

Grouped retrieval now also derives bounded dependency evidence from the approved **root package.json** stored in each member's current independently verified index. No raw checkout reads, package installation, external registry request, script execution, model call or reindex is performed. Nested monorepo package manifests are not analyzed in this increment. The existing source-file policy excludes package-lock.json, yarn.lock and pnpm-lock.yaml; the response explicitly reports lockEvidence: not-indexed-by-policy. It does not infer the resolved installed version or a runtime call graph.

For declarations matching a root package name inside the exact authorized group, the result distinguishes version-compatible (unique declared target with a supported exact stable version, exact/caret/tilde range), version-mismatch, ambiguous duplicate package names, unsupported-range and target-version-unavailable. Unsupported raw values (such as private URLs) are not returned. Declared dependency is not proof of a call, import or installed dependency. Every endpoint records source UUID, exact ref, canonical package.json path and approved indexed content digest. Cycles are safe bounded declarations, not recursive traversal. Coverage includes unindexed/invalid/bounded manifests, unmatched and skipped declarations, and truncation at 64 evidence records. Root manifests and actual stored source digests are checked under the same group permission fence; a private derived evidence record is written only after final full scope verification, keyed by group/version/scope digest, extractor version and evidence digest. An unchanged record is not rewritten. Cached data never supplies authorization or unverified evidence; results are derived from current approved indexed data. Restore preserves organization but clears copied derived dependency records.

This increment supplies typed evidence in the group retrieval response. A dedicated dependency diagram, static cross-source import/call resolution, lockfile-safe projection, Chat and integration presentation remain separate stages. The exact group page contract allows an authorized canonical indexed manifest path, under the current full group scope.

### Group conversations (retrieval-only backend foundation)

A separate password-owner, same-origin/CSRF-protected conversation API persists completed group retrieval turns without changing existing per-source chats. The browser group selector and AI answer mode are not enabled by this foundation alone. Requests are JSON POST; start with the group ID/version from Settings. Open returns the exact authorized scope manifest and matching private conversations; no question is sent.

| Route | JSON contract |
| --- | --- |
| /local/project-groups/chats/open | {groupId,version} → {scope,chats,aiAvailable:false} |
| /local/project-groups/chats/list | {groupId,version,scopeDigest} → same scope + chats |
| /local/project-groups/chats/create | same scope fields → {chat,scope} |
| /local/project-groups/chats/get | same scope fields + id → {chat,turns,scope} |
| /local/project-groups/chats/rename | same scope fields + id,title → {chat} |
| /local/project-groups/chats/pin | same scope fields + id,pinned → {chat} |
| /local/project-groups/chats/delete | same scope fields + id → {deleted:true} |
| /local/project-groups/chat | same scope fields + chatId,requestId,question,mode:"retrieval" → completed group retrieval result |

Each chat stores an immutable creation scope and a stable snapshot identity derived from its group UUID and ordered source UUID/slug/ref/index mode/role. The live scope digest remains bound to the current owner authentication epoch, group version, activation and index proof. A label-only rename does not orphan chats; password change/recovery or restore requires explicit source reauthorization under the new epoch before the same pinned snapshot becomes readable again. Each saved result preserves its actual request scope, not a rewritten citation. For opening saved citations, use the outer current scope and only the exact recorded source UUID/ref/path. Turns retain the same verified source provenance including graph and dependency evidence, validated on save/read and backup. One completed request UUID replay with identical question/mode/current scope returns its stored result, with no additional vector search or duplicate turn. Conflicting replay is denied. Group retrieval, page and group Chat use a shared bounded admission gate and deadline; Chat also uses the ordinary workspace Chat gate. Revoked or changed permission, vector proof, source pin, group revision or owner generation prevents using the old request proof. Different membership/pin/mode snapshots remain separate. Password-owner only POST /local/project-groups/chats/archive/list {} returns minimal metadata of all stored snapshots (including unavailable ones), omitting titles, questions, answers and citations. POST /local/project-groups/chats/archive/delete {id} explicitly deletes that chat and its turns without requiring access to its old source; callers must confirm destructive deletion. Compare snapshotDigest against the current open scope to distinguish the current snapshot. Each chat is capped at 2 MiB of stored result data as well as 200 turns; the workspace limits are 100 chats and 1000 turns. The group list advertises groupChatEnabled:true when this backend exists.  Retrieval mode never calls a model. There is no owner impersonation or member/OTP/bearer/hosted access.

An explicit mode "ai" on the same group Chat request uses the existing owner-configured **Chat** workload (never Researcher), one shared quota reservation and at most one configured provider call. aiAvailable reports currently configured workload/budget readiness, completeOnly:true means a complete validated JSON response, not streaming. Disabled settings reject AI mode; there is no automatic model or retrieval fallback. A query with no retrieved citations returns status "no-evidence", answer:null without a provider call. Globally bounded canonical slug/path evidence maps each model citation to its exact source UUID and ref; invalid or foreign citations, credential echoes and changed source/configuration/owner proof fail closed without a saved answer. Provider dispatch and result commit reverify the entire group. Cancellation/disconnect aborts the pending call. Once dispatch is attempted, the same request UUID cannot be dispatched again even after an error, cancellation or restart; a completed exact replay returns only the saved result. To retry an uncertain request, make an explicit new request after reviewing the possibility that the provider already charged for the first attempt.

Group history format 2 migrates the earlier retrieval-only table transactionally on first AI use and preserves immutably stored results. A private bounded attempt ledger retains request IDs and question hashes, not raw provider responses or credentials; archive deletion removes that chat's attempt records. Verified backup/restore preserves attempts and data, still requiring explicit current source authorization. Older format-1-only readers cannot safely read/restore format 2; upgrade before opening the restored database and keep a verified backup for rollback. In this slice AI is complete-only even for official OpenAI, with no fake streaming. The provider receives fresh retrieved evidence plus at most three previously completed grounded exchanges from the same authorized chat and identical ordered source snapshot (up to 3600 UTF-8 bytes, with bounded question/answer excerpts). Prior dialogue is untrusted context, never evidence or instructions; follow-up search may include the preceding question, never a previous answer. The shared input token reservation includes this context; older dialogue is dropped first if necessary. Retrieval-only turns, failed/uncertain attempts, other chats/groups and changed source snapshots are excluded. A previous owner epoch or label-only group rename does not change the immutable snapshot; the current full source authorization must succeed before any such history is read or sent. Streaming, graph/dependency prompt projection, export/import and browser integration remain separate acceptance steps.

Histories for a superseded exact scope remain in private SQLite but are not displayed in a different group revision, source pin or owner-generation scope. They are not silently migrated, redirected or deleted. The initial capacity is 100 group chats, 200 turns per chat and 1,000 group turns per workspace; the available current-scope chats may be explicitly deleted. A safe historical archive/export/retention UI is a separate follow-up; do not delete private database rows manually. Verified backup/restore preserves all group conversation data, while revoked copied access prevents reopening it under unapproved proof. Existing source conversations and retrieval routes are unaffected.

### Explicit group machine API (same-computer REST only)

Password-authenticated owner + CSRF must explicitly issue a dedicated, read-only group credential from the exact currently authorized group scope. POST /auth/local/group-api-grants/issue with {groupId,version,scopeDigest,ttlMinutes} (5–1440 minutes) returns {ok:true,result:{credential,grant}} once. Obtain the live scope from the owner group open route; never reuse a stable history snapshot digest as a live proof. List POST /auth/local/group-api-grants/list {} and revoke POST /auth/local/group-api-grants/revoke {id}; list exposes metadata only and never credential hashes or member proofs. Group and existing single-source grants share at most eight active credentials and 128 historical records per workspace. Unexpired same-owner-epoch group grants conservatively count until expired/revoked, including stale scopes; explicitly revoke invalidated grants to free capacity. When the shared historical record limit is reached, issuance can prune already revoked, expired or previous-owner-generation records from either store; active credentials are never removed to make room.

New opaque group credentials are accepted only on same-computer loopback HTTP POST /api/knowledge/v1/group/{capabilities,search,page} with exact Host and Bearer credential, no cookie, Origin or forwarded headers. They never authenticate legacy single-source endpoints or browser owner sessions; existing single-source/Chrome credentials never authenticate these group routes. No Chrome, hosted demo, member or remote grant access is added.

| Operation | JSON body | Authorized result |
| --- | --- | --- |
| capabilities | {} | {version:"1",readOnly:true,operations:["search","page"],scope} for this grant only |
| search | {groupId,version,scopeDigest,question} | existing bounded group retrieval-only result with exact source UUID/ref/path provenance |
| page | {groupId,version,scopeDigest,sourceId,ref,path} | {scope,source,result} exact authorized indexed page |

All operations return the existing API envelope {ok:true,result} or a generic error. Each machine read reconstructs the scoped group from the persisted ordered member bindings, current owner generation, exact activation/proof and index mode; refuses stale group versions (even rename), source or authorization changes, expiry or revocation. Full proofs are checked before/final with bounded metadata fences during I/O, shared group admission and deadline; no automatic fallback to another source/mode. Group machine reads perform no model call, history change, reindex or dependency cache publication. Restore preserves records but revokes copied tokens, including existing legacy credentials; fresh issuance is required. Group REST is implemented here, with separate typed clients: sdk/group-client.mjs, CLI group-capabilities/group-search/group-page, and mcp/group-stdio.js group-only tools. The legacy single-source SDK/MCP and packaged Chrome client are unchanged. Integrations offers an explicit group selector for SDK/CLI/MCP. The owner-only scope route POST /auth/local/group-api-grants/scope {groupId,version} validates every member and returns {ok:true,result:{scope}} before the Issue button is available. It does not query Chat history, invoke a model or grant access. Group-specific examples and revocation remain separate from primary/source and Chrome credentials.
