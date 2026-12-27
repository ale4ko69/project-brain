# Project Brain: initial private local workspace
This is a **working single-owner, single approved Git source, retrieval-first entrypoint** for POSIX systems (Linux or a verified POSIX VM). It is not the hosted demonstration and never contacts hosted authentication. It contacts an AI provider only after the owner explicitly configures Chat and selects AI answer. The temporary local owner key is used only to establish a permanent owner password. The UI uses the ordinary Project Brain shell, private chat history and source viewer.

## Installation and first launch
Prerequisites: Node.js 24, npm, Git, a clean local Git checkout you are authorized to index, and private owner-controlled POSIX storage. No paid APIs are needed. Browser assets are pinned and verified; the installer downloads only documented third-party browser dependencies.

From a trusted Project Brain `main` checkout, run the supported interactive first-run command:

```sh
npm run setup:local
```

The installer asks for these settings:

1. Absolute path of a clean, approved local Git checkout. It resolves and displays the current full commit hash, then asks for explicit permission to index that snapshot. It does not fetch or execute source code.
2. Stable source slug (suggested from the folder name).
3. Absolute path of a **new** private runtime directory, outside both Project Brain and the approved source. The parent directory must exist.
4. Loopback port (8080 by default). It refuses an occupied or invalid port.
5. Permission to download pinned browser assets if verification shows they are missing or invalid.

The installer preflights the source, port and assets before writing anything. It creates an owner-only runtime (0700), private `config.json` (0600), and the owner identity record containing a hashed temporary key, never its plaintext. It prints the bootstrap key **once in the interactive terminal** and starts the workspace. Do not capture or share terminal output containing the key.

Open the printed `http://127.0.0.1:<port>` address on the same computer. Enter the temporary owner key, choose and confirm a 15–128-character password, and sign in again with that password. Ordinary workspace actions are unavailable until password setup completes. The bootstrap key and its session are invalidated after setup. No email, hosted authentication or paid AI calls are used.

If initialization fails in preflight, correct the displayed condition and rerun setup. An existing runtime is never overwritten. After setup creates the runtime, use its saved configuration to start or restart:

```sh
npm start -- /absolute/private/project-brain-runtime/config.json
```

The existing `npm run start:local -- <config>` is an equivalent explicit alias. The hosted demo startup and indexing commands are not supported installation commands on `main`.

A verified clean commit snapshot is indexed into private SQLite on each launch. Search and code graph produce citations to the approved snapshot; click a citation to inspect the file. Chat history persists across restarts, and cannot be repurposed for another source or owner. Sessions expire and are invalidated by restart. This service rejects proxy forwarding, remote sockets and cross-origin requests; do not expose it over a tunnel or reverse proxy.

For advanced operators the lower-level command `node standalone/index.js init <new-private-runtime-dir>` still creates an owner identity without a config. The config contract is illustrated below. Use exactly the full commit hash, canonical paths, and an owner-controlled file. `expectedOrigin: null` explicitly approves a local repository without a remote identity check; alternatively set its exact credential-free HTTPS origin.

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
The explicit `disabled` setting uses actual SQLite FTS5 and CodeGraph; vector status is reported unavailable. It is not semantic or hybrid vector retrieval. For optional lexical vector search, separately provision a **dedicated private local Chroma v2 service** and change the configuration in a newly initialized workspace:

```json
"vector": { "mode": "lexical-chroma", "url": "http://127.0.0.1:8000/" }
```

This mode uses lexical hashed vectors, not semantic embeddings, and creates a runtime-specific collection namespace. Chroma must be listening on the specified exact loopback port; failed indexing refuses startup. Do not connect to someone else's service or an existing shared Chroma instance. True semantic/BGE retrieval is not yet supported by this initial standalone entrypoint.

## Project Settings

After signing in with the durable local owner password, open **Settings → Project Settings** in the chat header or visit `/settings`. Temporary-key sessions cannot open or modify this page. The page displays the approved source, pinned revision, index and vector status, password change and local recovery instructions, and independent Chat and Researcher configuration.

For either workload, save or disable the provider, exact model identifier, exact chat-completions endpoint, local credential source, timeout, request limits, and input/output/daily token budgets. Chat becomes available when its explicit saved configuration, local credential and pinned source are ready; Researcher execution is not enabled yet. Saving a configuration does not contact the endpoint, verify provider credentials remotely, or incur charges. A locally present credential is not proof that a provider accepts it. Retrieval is the default; select AI answer explicitly to make a provider request. Each request uses only authorized evidence from the pinned source and the configured owner/deployment request and token limits, without demo quotas or silent fallback. Chat returns a complete grounded JSON response rather than streaming partial sections. Provider failure, quota exhaustion, revoked credentials, or changed configuration/source withholds the answer without saving a partial result.

Choose one credential source per workload:

- **Local environment**: Chat uses `CHAT_AI_API_KEY`; Researcher uses `RESEARCHER_AI_API_KEY`. Supply it privately to the server process before starting. Restart after changing the process environment.
- **Private file**: create a `credentials` directory under the private runtime with owner-only permissions (0700). Put the corresponding credential in the fixed regular file `chat.credential` or `researcher.credential` with owner-only permissions (0600). No symlinks or shared/hard-linked files. Supply secrets privately; do not include them in commands, logs, the project config or Git.

The UI never accepts, renders, or returns provider secrets. A missing or invalid selected credential prevents an enabled configuration from replacing the previous saved settings. Disabling one workload does not affect the other. Email OTP/SMTP is optional and disabled by default; procedure below requires explicit verification before activation.

To change the local owner password, enter the current password, choose and confirm the new password from Project Settings. A successful change revokes existing sessions and requires a new sign-in. Use the explicit operator recovery command below if the current password is lost.

## Scope and recovery
- The source must be clean, explicitly approved, inside its configured source root, and checked out at the exact full ref. The loader reads supported committed files, never executes project code or reads ignored/untracked files.
- Changing the source identity, owner or vector configuration requires a separate new private runtime. A new revision of the same source can be pinned explicitly on the next launch; old historical citations keep their former ref and cannot open a different snapshot.
- This entrypoint is deliberately local-only, owner-only, single-source, and retrieval-first. No hosted demo invitations, Researcher execution, organization administration, or external MCP endpoints are enabled here. Chat AI is opt-in and independently configured. Those are separate restoration stages.
- Normal shutdown uses Ctrl+C and releases the runtime lock. An interrupted/crashed index may leave a lock or pending checkpoint. Do not delete them automatically; first verify the process is stopped and preserve the private database. Index/lock recovery tooling is a separate task.
- If the temporary key is lost or the password needs resetting, stop the workspace, then run `npm run recover:local -- /absolute/private/project-brain-runtime` in a private terminal and type `RESET` when asked. It generates a new temporary key, revokes old credentials, and preserves the owner identity and history. Restart using the saved config and choose a new password. It refuses recovery while the workspace lock exists. Do not delete a lock automatically.
- Windows ACL support is not yet implemented. Do not substitute permissive mode bits or publish private config.

## Verification
Run `node --test tests/standalone.test.js` after verifying the pinned browser assets. This suite starts the actual loopback application with fresh synthetic Git and SQLite data. It exercises owner sign-in, CSRF, source/path isolation, FTS and CodeGraph, citation view, restart history, and explicit Chroma API contract through an injected test transport. The Chroma fixture does not prove a live external Chroma installation.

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
