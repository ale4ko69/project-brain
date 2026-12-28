# Project Brain architecture and operating model

Project Brain is a single application for exploring approved software repositories and documentation. It combines exact text search, local semantic search and structural code evidence, then either returns that evidence or asks an explicitly configured model to explain it. Source approval, identity, knowledge indexing, search, conversations and publishing are different operations. A successful source registration does not mean an index is ready; an index being ready does not grant access; merging a pull request does not deploy the demonstration.

Start here for the system map; follow the linked guides for the exact interfaces, installation commands and recovery procedures. This guide distinguishes the independent self-hosted product from the public demonstration. A capability marked as implemented in source is not a claim of a live release.

## 1. Components and trust boundaries

The diagram is conceptual. SQLite tables are logical stores, not three database servers per repository. The hosted deployment may use separate immutable source databases and a separate mutable operational database.

```mermaid
flowchart LR
    UI["Browser: Chat, Sources, Dashboard, Settings"] --> App["One authenticated Node.js application"]
    Clients["SDK / CLI / MCP / Chrome"] --> API["Scoped read-only HTTP API"]
    API --> App
    App --> Gate["Identity and current source authorization"]
    Gate --> Query["Bounded retrieval coordinator"]
    Query --> FTS["SQLite FTS5: indexed text"]
    Query --> Graph["SQLite CodeGraph: static relationships"]
    Query --> Vector["Private Chroma: semantic vectors"]
    Vector --> BGE["Local embedding worker"]
    Query --> Evidence["Validated evidence and citations"]
    Evidence --> Chat["Chat workload: optional model"]
    Evidence --> UI
    Chat --> UI
    Chat --> History["Private scoped chat history"]
    App --> Registry["Approved source and group registry"]
    Registry --> Worker["One Researcher dispatcher and index queue"]
    Worker --> Ingest["Approved Git objects or folder snapshot"]
    Ingest --> Candidate["Candidate index and proof"]
    Candidate --> Verify["Verified atomic publication gate"]
    Verify --> FTS
    Verify --> Graph
    Verify --> Vector
    Worker --> Research["Researcher workload: separately approved model"]
    Research --> Notes["Private research notes / approved Wiki"]
```

- **Application and UI:** one shell and one role-aware top-right navigation component across pages. The Node backend serves the interface and enforces the same source/role boundary on every route. Browser visibility is not authorization. Chat, Dashboard, Sources, Researcher Settings and Stats, Integrations, Teams, Users, About and Help expose only their supported actions.
- **Storage:** the standalone runtime separates source metadata, exact-revision SQLite text/graph indexes, immutable vector collections where configured, and owner-bound history/control records. The hosted runtime deliberately separates mutable operational/auth/history records from immutable approved source publications. Chroma, embedding services, private Git object stores, models and runtime data remain private; only the approved application ingress is exposed.
- **Identity:** standalone uses a one-time owner bootstrap followed by the owner's own password; optional owner email OTP uses an explicitly configured private SMTP/mailbox authority. Restricted team/member identities and machine credentials have distinct grants. Hosted uses its separately configured authentication and guest admission policies; no standalone fork depends on the demonstration's authentication server. See [access](access.md), [administration](administration.md) and [configuration](configuration.md).
- **Workloads:** Chat and Researcher have separate explicit provider/model/endpoint/credential configuration, limits and budgets. Indexing and retrieval need no generative model. Semantic indexing and querying use local embeddings, distinct from a paid Chat/Researcher model. No model is an automatic fallback for another workload; a failed configured index is not advertised as a successful semantic search. See [models](models.md) and [Researcher](researcher.md).

## 2. Source onboarding, indexing and updates

A source denotes a stable approved identity, not simply its label or filename. The registry records the canonical binding, exact Git commit or captured folder digest, selected index mode, readiness and access activation. A logical project group references the same source identity; it does not duplicate the repository or trigger another scan.

The standalone owner first installs one approved primary source, then can register additional approved local Git/folder sources in Sources. Live registration uses an explicit preview and separate confirmation; read approval applies only to the selected binding. The initial-index queue owns one durable identity per source and waits for verified publication before activation. Existing stopped-workspace commands cover unsupported live management/recovery operations.

```mermaid
sequenceDiagram
    actor Owner
    participant Registry as Source registry
    participant Worker as One dispatcher
    participant Git as Approved source
    participant Stage as Candidate indexing
    participant Proof as Publication verifier
    participant Readers as Search and Chat
    Owner->>Registry: Preview binding and exact revision
    Owner->>Registry: Confirm approved source
    Registry->>Worker: Durable initial-index job
    Worker->>Git: Read approved immutable snapshot
    Worker->>Stage: Build text, graph, configured vectors
    Stage->>Proof: Verify complete candidate and authorization
    alt Candidate valid
        Proof->>Readers: Publish exact ready revision
    else Failure or interruption
        Proof-->>Registry: Hold job, retain prior ready scope
    end
    loop Explicitly approved tracked branch is due
        Worker->>Git: Resolve and verify approved fast-forward ref
        alt Ref unchanged
            Worker-->>Registry: Record unchanged, no new indexing
        else Approved change
            Worker->>Stage: Reuse verified unchanged bodies and embeddings
            Stage->>Proof: Verify changed-only candidate and current authority
            alt Verified and safe to commit
                Proof->>Readers: Atomically advance scope and invalidate stale grants
            else Busy, invalid or review required
                Proof-->>Registry: Defer or hold, old publication remains serving
            end
        end
    end
```

### Single dispatcher and priority

The standalone Researcher worker coordinates initial indexing, tracked maintenance and supported model jobs/schedules, with a shared execution guard. Initial registrations are prioritized ahead of waiting routine tracked updates, with stable queue ordering, bounded work and failure isolation. A failed or interrupted source job is explicit, not an invitation to silently run it again. Model-backed jobs are distinct from deterministic indexing and require their own current permission and workload approval. Candidate owner-manual Researcher execution is available; paid scheduling and generated Wiki for candidates, and group-wide model Researcher, remain separate work.

The hosted demonstration has one separate, branch-specific shared dispatcher for its two approved repositories. Fixed-pin checks verify the existing published index rather than scan source. Optional approved tracking uses the same worker/lock, with at most two consecutive fixed checks while tracked work is due and round-robin tracked dispatch. This avoids running an application or worker per repository. The distinction between fixed integrity verification, indexing and model-backed research is visible in status and statistics.

### What counts as an incremental update

| Source policy | Behavior |
| --- | --- |
| Fixed Git commit or folder snapshot | No automatic advance. A new pin requires the appropriate explicit approval/repin path. |
| Tracked local named Git branch | Explicitly approved committed fast-forward; no worktree mutation, no new registration, verified prior checkpoint. |
| Approved public GitHub named branch | Opt-in Linux credential-free HTTPS to the approved public origin, local checkout anchor and bounded managed bare object store. Fetch/inspect immutable objects, not arbitrary remote repositories or the active checkout. Private GitHub credentials, URL-only onboarding and Windows remote polling are not implemented. |
| Hosted approved public tracking | Separate explicit default-off operator policy for the fixed demonstration repositories only. Ordinary safe descendants can be staged and verified; Project Brain's reviewed runtime exceptions require the exact successor review described below. |

A changed snapshot is compared with the verified previous manifest. Added, modified, deleted and renamed files are reconciled; unchanged approved bodies can be reused rather than read again. Full-text rows and supported syntax descriptors are reused where compatible. Semantic vectors are reusable only with verified body, chunking, model/artifact and collection proof; an actual embedding is needed only for changed/new eligible chunks (or when the existing proof/mode cannot be reused). A candidate may require a new immutable Chroma collection, not a second invocation of the generative Chat model. An unchanged revision does no new indexing. Unsupported paths, credentials, unsafe bindings, non-fast-forward changes and incomplete proofs are refused rather than guessed.

Standalone publication uses verified checkpoints and atomic SQLite publication; new approved exact scope replaces the prior ready scope only after successful validation. Failure retains the previous completed snapshot. Hosted tracked publication uses an isolated private source database and a distinct immutable ref-scoped Chroma collection within the approved namespace, strict manifest and row verification, durable generation registry and a bounded traffic pause/drain before promotion. A same-pin repair instead requires a fresh private namespace, never replacement of the serving collection. New requests during the brief drain can receive a retryable response; a busy candidate is deferred, not forcefully swapped or rebuilt. Old history and retained exact sources remain independent. A committed generation is recovered from its durable registry on restart, not inferred from a directory name. Automatic rollback to stale or unknown content is not promised: use the documented stopped-process, verified backup/restore procedures and explicit approval. See [source lifecycle contract](development-researcher-source-scope.md), [folder source](local-folder-source.md), [standalone operations](../standalone/README.md), and [operations](operations.md).

For the hosted Project Brain repository, a reviewed runtime manifest preserves the explicitly approved public runtime coverage. Identical verified entries can carry forward automatically; changed, removed or newly eligible runtime files hold before publication until the operator approves an exact commit-bound, hash-verified review. Ordinary safe updates to the other repository need not wait for that held review. No unrestricted runtime/source access or automatic review bypass is part of the policy. Hosted-specific operator instructions belong on the [demo branch](https://github.com/ale4ko69/project-brain/blob/demo/demo/README.md).

## 3. Knowledge search and source-qualified answers

Every search begins with a current authorized source or exact group scope. A repository may have FTS/graph only, diagnostic lexical Chroma, or configured semantic BGE vectors. The system reports what was actually searched.

| Channel | Purpose | Limit |
| --- | --- | --- |
| SQLite FTS5 | Terms, identifiers, paths, configuration and text | Lexical matching, not semantic inference |
| Chroma / BGE | Meaning-based passage retrieval with compatible local embeddings | Requires configured and verified semantic mode; lexical-hash diagnostics are not semantic AI |
| CodeGraph | Independently find structural files/symbols and bounded import/static relationships | Conservative syntax evidence, not a full compiler, cross-language runtime call graph or proof of runtime dispatch |

The coordinator searches independent channels, ranks and deduplicates candidates, retains relevant graph-only evidence, and assembles bounded excerpts and relationships. One configured AI call, when explicitly selected, receives this evidence plus authorized recent dialogue. Retrieval-only mode displays evidence without dispatching a generative model. Answers are validated against the actual repository/ref/path evidence; an unsupported claim does not gain a citation because the model names a file.

Python AST declarations and conservative JS/TS declarations/imports are indexed without executing project code. Supported static Python call/inheritance and narrow TypeScript declaration relationships have explicit coverage and unresolved cases. The richer relation subset is implementation-dependent; do not assume every source/runtime indexes every relation. See [knowledge](knowledge.md), [Chat](chat.md) and the detailed local setup guide.

A citation identifies the actual source, exact revision, canonical indexed path and relevant excerpt/channels (and verified symbol/line where supplied). The file viewer reads the stored authorized indexed page, not the current filesystem or an arbitrary URL. A stale revision cannot silently open newer bytes. Current authorization and proof are rechecked before results are returned; a required unavailable source/vector proof is reported as unavailable. This is not a comprehensive secret scanner: do not approve confidential material through a public/demo policy or submit credentials to a chat.

## 4. Multiple repositories, logical projects and histories

A software product may contain an application, services and shared npm libraries in separate repositories. The password owner can create a group in Project Settings with one main repository and up to seven related sources. Another group may reuse those exact same registered libraries. Group membership changes organization, not access, index identity or storage. There is no extra group Chroma collection or automatic source scan. Different approved revisions/configurations require their own verified scope; overlapping source roots are not silently deduplicated.

Group retrieval resolves all current member identities, exact pins/index modes and approvals on the server. It searches the existing independent indexes with one shared deadline, bounded concurrent fan-out and global evidence limits, and fuses ranks rather than comparing raw incompatible scores. A group result retains the actual source/ref on every citation; if a required member is stale or denied the whole group is unavailable, not silently reduced. Declared cross-repository npm dependency evidence comes from approved indexed root package manifests with explicit compatibility and ambiguity reporting. It does not prove installed runtime relationships; lockfiles are presently excluded by policy, and no external dependency fetch/package execution is needed.

**Chat scope and history are explicit.** Individual source histories remain separate. Selecting another source/group does not delete existing chats or submit a question. Individual turns retain their recorded revision; a changed revision does not become new context for old evidence. Group histories bind a stable exact member snapshot, with a separate live request proof: label rename does not discard history, membership or revision change creates a different snapshot, and stale evidence never enters new context. Owner identity remains checked on every read. The standalone group archive exposes minimal old-snapshot metadata and explicit deletion when authorized, not revoked content. Single-source local historical citations cannot open an unavailable original revision. Hosted source archives keep old original per-owner conversations read-only; historical citation viewing requires retained exact verified source material and current authorization. A file not retained/verified stays unavailable.

Standalone password-owner group Chat can optionally produce one complete grounded AI answer through the configured Chat workload; it does not pretend to stream. Other group operations retain boundaries: no group Chrome grants, local OTP/member group Chat, scheduled Researcher aggregation, group transcript import or rendered group Mermaid. The hosted fixed logical example contains Project Brain and AI Agent Fabric only, is offered when both are independently permitted, uses the existing shared retrieval allowance and is retrieval-only. It is not evidence of a real npm dependency between these projects. See the [group specification and acceptance matrix](development-project-groups.md) and [Chat guide](chat.md).

## 5. Screens and external integrations

Each affected view must tell the user which source or group it describes; a repository revision is not the application's version. The shared navigation keeps links/order consistent for the same role, while Chat-only actions remain in Chat. Responsive panels, dialogs and menu behavior use the existing UI components. An unavailable action is not a misleading enabled button.

| Surface | Context and responsibility |
| --- | --- |
| Chat and Sources viewer | Explicit source/group selection, repository revision and source-specific histories, actual citation provenance, Quick Hints and related questions; supported single-source Mermaid, Markdown and transcript controls |
| Sources and Project Settings | Approved identity, exact pin, configured index, readiness, access, queue and optional project group membership; group membership does not index |
| Dashboard / Researcher Settings / Stats | Selected-source labels, actual per-source file/graph/vector evidence and currently supported operations; separate group context, no invented aggregate jobs or statistics |
| Teams / Users / Access | Explicit roles and individual scoped grants; group selection never enlarges visibility |
| Integrations | Exact source/group scope where supported, issued credential and documented client; no implicit browser-session or credential fallback |
| About / login / Help | Product version, third-party notices and help, distinct from repository revisions; no private settings/authorization data |

Clients access the same protected read-only knowledge contract, not SQLite files, Chroma, the local filesystem or Chat/provider credentials. A local password owner may issue distinct source or group machine grants for supported SDK/CLI/MCP clients. Group credentials bind exact membership/version/proofs and cannot be reused on single-source routes. Chrome remains single-source/primary as documented. The system keeps these local loopback contracts separate from hosted guest access.

- [REST API](../api/README.md), [JavaScript SDK](../sdk/README.md), [CLI](../cli/README.md), [stdio MCP](../mcp/README.md), [Chrome extension](../chrome-extension/README.md).
- These are separate components in the same project, not separate Project Brain deployments. Installation, source selection, credential issuance/revocation and supported client capabilities are described in each guide. No paid provider call or history mutation is implied by machine retrieval.

## 6. Installation, configuration, deployment and updates

| | Standalone product | Hosted demonstration |
| --- | --- | --- |
| Source branch | Default `main` | Permanent `demo` |
| Runtime | Owner-controlled private POSIX loopback workspace | One hosted Node application; reviewed public source policies only |
| First use | `npm run setup:local` or Linux `npm run setup:folder`; printed one-time bootstrap, choose own password | Hosted login/admission, separate operator configuration; no default demo config in a fork |
| Subsequent start | `npm start -- <private-config>` | Explicit demo runtime startup controlled by operator |
| Model/OTP | Independent owner-configured Chat/Researcher and optional local email OTP | Separate hosted configuration/quotas; no private credentials distributed |
| Release artifact | `npm run publish:production` (main) | `npm run publish:demo` (demo) |

The release scripts share a dry-run and staging implementation, but check their distinct branch, reviewed SHA, exact tracked file allowlist and neutral target configuration. Explicit staging creates an immutable source artifact; it does **not** install dependencies, deploy, restart or activate the target. The operator verifies candidate closure, assets, dependency/license inventory, private backup/recovery, and the exact runtime before controlled activation and health/protected-route checks. No separate main runtime is implied on the hosted VM. Private configuration, databases, secrets, model data and backups stay outside Git and release artifacts. See [installation](../standalone/README.md), [operations](operations.md), [release staging](../tools/release/README.md), [maintainer workflow on main](https://github.com/ale4ko69/project-brain/blob/main/docs/maintainer-workflow.md), and [third-party notices](third-party.md).

A GitHub fork can use the public main instructions, keep its own private configuration, and sync upstream changes through Git review/merge. There is no automatic installed-workspace migration or guarantee that every update can simply overwrite a private runtime. Community changes begin with an issue/feature request or pull request, reviewed tests and license/provenance checks; general improvements flow to main, then deliberately into demo where appropriate. Demo-only config/restrictions do not flow back. See [contributing on main](https://github.com/ale4ko69/project-brain/blob/main/CONTRIBUTING.md) and [security reporting on main](https://github.com/ale4ko69/project-brain/blob/main/SECURITY.md).

## 7. Capability status and evidence

This architecture describes the reviewed source through standalone main PR [#184](https://github.com/ale4ko69/project-brain/pull/184) and hosted demo PR [#197](https://github.com/ale4ko69/project-brain/pull/197). Exact live deployment and version claims belong in the [standalone change history on main](https://github.com/ale4ko69/project-brain/blob/main/CHANGELOG.md) and [demo change history](../CHANGELOG.md), not inferred from the newest merge. At this review:

- **Standalone source:** tested initial private setup, multi-source owner Chat/retrieval/history, logical groups and complete-only optional group AI, read-only scoped machine integration, source-aware manual Researcher, initial indexing, local tracked branches and explicit public GitHub polling. Local fixtures verify contracts and failure cases; separate external service/provider deployment acceptance remains necessary where indicated. Fixed pins do not advance.
- **Hosted verified baseline:** individually pinned public Fabric and Project Brain, fixed two-repository retrieval group, role-aware common menu, mobile views, separate source/group histories, exact source status. The same-pin immutable Fabric loader and owner archive (#188) were deployed and verified. The reviewed #191 runtime has subsequently been deployed, with both explicit approved public tracking policies enabled at 60-minute intervals alongside fixed-pin integrity checks. Both first tracked source advances are now verified: Fabric automatically published an ordinary descendant, and Project Brain held its reviewed runtime changes until exact operator approval and the source-specific 3,500-chunk capacity companion (#196), then published through the same worker. The previous generations and revision-bound histories remain retained. The hosted login access-request visibility correction (#197) is also live. See the demo changelog for the exact deployed revisions, historical source counts and verification evidence.
- **Known boundaries:** public GitHub polling is explicitly approved and credential-free; private GitHub remote ingestion, arbitrary hosted source registration, hosted group AI, group streaming, group Researcher jobs/schedules, automatic fork migrations and unrestricted remote standalone deployment are not established. Standalone and demo have different authorization rules. Report actual vector/service availability and never label a fixed pin verification as a changed-file scan.

For current implementation detail and acceptance evidence, use the [documentation index](README.md). For a new feature, identify the affected screens, API/client contracts, data and permission boundaries, indexing, history, backup/recovery and release branch before implementation. Verify the real entry point and negative cases with synthetic data. Update the documentation and changelog with the exact reviewed result; distinguish tests, staged artifacts and deployed behavior.
