# Changelog

User-visible changes to Project Brain are recorded here. Entries are grouped by version when a GitHub release is published. Unreleased changes describe this development branch, not the live hosted demo.

## Unreleased

### Added

- Public contribution guide, structured bug reports, feature requests and questions, pull request template, community conduct, responsible security reporting and maintainer workflow (#144).
- Owner-only project group settings: organize a main repository and up to seven related sources, reuse independently indexed packages across groups, and preserve organization through backup and restore (#148, #149).
- Read-only group retrieval across approved, independently pinned FTS/CodeGraph and proof-bound vector indexes, with source-qualified citations, bounded results and whole-group authorization (#152).
- Cross-repository dependency evidence from approved root npm manifests, including version compatibility and explicit coverage limits (#153).
- Private group chat-history and retrieval API: immutable group scope, separate history, exact source/ref citations and guarded backup/restore (#159).
- Owner-only grouped Chat workspace with explicit scoped group selection, separate persistent history, multi-source citations and source-specific indexed pages (#165).
- Optional grounded group AI answers use the configured local Chat workload, exact group evidence, scoped context, source-qualified citations and full authorization rechecks; no hidden fallback (#166).
- Explicit group AI mode in Chat, presenting complete answers only after validation; retrieval-only mode remains available (#167).
- Read-only, per-source Researcher status: select an approved repository and inspect its exact revision, indexed files and available capabilities; secondary execution/scheduling is not enabled by this status view (#160).
- Approved candidate repositories support owner-initiated manual Researcher jobs, exact activation/revision and workload binding, shared sequential dispatch and budget, isolated validated notes, stale approval cancellation, and verified backup/restore (#171).
- Explicit owner-issued, read-only project-group machine REST grants bind the exact authorized group/member proofs and share the existing credential limits; no implicit single-source or hosted access (#172).
- Owner-issued group credentials now have Integrations UI management and dedicated SDK, CLI and stdio MCP clients for exact read-only scoped capabilities/search/page; existing single-source clients remain separate (#176).
- Approved new fixed-pin source registrations can enter one durable initial-index queue owned by the existing sequential worker: verified FTS/CodeGraph and configured vector publication, FIFO priority, atomic ready/activation, held failures and no LLM dispatch (#174).
- Opt-in tracked local Git branch maintenance with bounded priority/backoff, actual changed-blob reuse, immutable previous snapshot during staging, atomic revision/activation advancement and restored approval revocation (#180).
- Password-owner live Sources preview/confirm onboarding: add approved local Git/folder sources without restarting; one UUID/initial queue across project groups, verified priority and failure isolation (#181).
- Explicit owner-approved public GitHub named-branch polling through the single existing worker, bounded private bare Git fetch, immutable previous checkpoint, incremental blob reuse and no mutation of the original checkout (#182).

### Changed

- Improved mobile workspace and dialogs, plus accessible scroll-to-top in Chat (#142, #146).
- Clearer repository selection, exact revision display, source-specific Dashboard/Researcher context and shared role-aware navigation across workspace pages (#154, #156).
- Whole-feature impact and acceptance checklist for future changes, including separate main/demo verification (#151).

### Scope

- Group retrieval, history and Chat are owner-only local features. Group AI answers require explicit mode selection and a separately configured Chat model; complete-only delivery is supported, streaming group AI is not. Package declaration evidence is not a runtime call graph. Manual candidate Researcher execution uses the same existing coordinator and explicit provider cost approval; tracked local branch deterministic updates and new-source onboarding are implemented. Candidate paid scheduling/generated Wiki remain separate; public GitHub polling is an explicit policy, private GitHub remains unsupported, and fixed pins never advance. No additional worker/service. Group SDK, CLI and stdio MCP access is explicitly scoped to its separate machine credential; no group Chrome/member/hosted access is implied.
- Tracked update/onboarding and managed GitHub polling acceptance used isolated synthetic fixtures, including the A/B/C single-worker priority/failure trace. A bounded credential-free HTTPS reference lookup succeeded in the existing hosted environment, but no hosted tracked update or republish was run; live deployment remains separate.
- The hosted demo has its own deployment and scope; see the demo branch changelog for deployed changes.

The current development package version is 0.1.0. No versioned GitHub release has been published yet. See the [README](README.md) for capabilities and limitations and the [maintainer workflow](docs/maintainer-workflow.md) for release procedures.
