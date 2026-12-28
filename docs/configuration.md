# Private standalone configuration

Install from the default `main` branch using the [local workspace setup guide](../standalone/README.md). The installer creates a private owner-only runtime directory and `config.json`. There is no implicit configuration from an environment file, no remote sign-in service, and no automatic paid provider request.

See the [architecture and operating model](architecture.md) for source registration, shared dispatcher, group scope, and the distinction between standalone and hosted configuration.

## Workspace and source

The saved JSON configuration identifies the exact approved source, private runtime directory and loopback origin. Use a clean, explicitly approved local Git checkout or a supported Linux documentation folder. The installer verifies the source, asks for a specific revision approval, and defaults to FTS5 and CodeGraph retrieval with vector mode disabled. Do not invent a source pin or folder identity, copy another workspace's configuration, or change the saved authority fields without the supported recovery/repin workflow.

A private owner password is established once at first launch. The bootstrap key is shown only in the interactive setup terminal; do not redirect/capture or share it. The local runtime rejects non-loopback sockets, forwarded requests and invalid origins. Do not expose it through a public tunnel or reverse proxy.

## Optional services and credentials

- **Vector retrieval:** explicitly choose lexical Chroma or semantic BGE in a newly initialized private workspace. The Chroma server and BGE worker are separate loopback services with independent storage/model preparation. Their URLs belong in the private workspace JSON, not a browser or public endpoint. A real semantic index uses the approved local artifact identity, not an implicit model download. Read the [vector setup contract](../standalone/README.md#vector-search).
- **Chat and Researcher workloads:** configure the exact provider, endpoint, model, credential reference, request and token budgets independently in local Project Settings. They are disabled until deliberately configured; retrieval needs no model. The optional private process environment references are `CHAT_AI_API_KEY` and `RESEARCHER_AI_API_KEY`. Do not store actual credentials in tracked configuration; a reference does not enable dispatch by itself.
- **Optional local Email OTP sign-in:** owner mailbox binding and verified SMTP settings are explicit private operations. `SMTP_AUTH_PASSWORD` is the optional process environment credential reference if that storage mode is selected. Password-only access does not require email. Password recovery remains the explicit stopped-workspace recovery command.
- **Scheduled Researcher:** the worker remains disabled unless the operator explicitly sets `PROJECT_BRAIN_RESEARCH_SCHEDULER_ENABLED=true` and approves the schedule and workload. Copied/restored workspaces do not inherit active dispatch authority.

The [root example](../.env.example) documents optional standalone process inputs only. It is not read automatically, contains no real credentials, and does not define the workspace's source, port, storage, provider defaults or vector service URLs. The separate BGE worker reads `EMBEDDING_MODEL_DIR` and the explicit `PB_LOCAL_BGE_ARTIFACT_IDENTITY=1` flag when semantic retrieval is chosen.

Keep private configuration, model files, credentials, runtime databases, vector collections, logs and backups out of source distribution. Use the project license and [third-party notices](third-party.md) for distribution review. The separately hosted demonstration has its own branch and operator configuration; its public link does not authorize exposing a private local workspace.
