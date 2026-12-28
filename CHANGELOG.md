# Changelog

User-visible changes to Project Brain are recorded here. Entries are grouped by version when a GitHub release is published. Unreleased changes describe this development branch, not the live hosted demo.

## Unreleased

### Added

- Public contribution guide, structured bug reports, feature requests and questions, pull request template, community conduct, responsible security reporting and maintainer workflow (#144).
- Owner-only project group settings: organize a main repository and up to seven related sources, reuse independently indexed packages across groups, and preserve organization through backup and restore (#148, #149).
- Read-only group retrieval across approved, independently pinned FTS/CodeGraph and proof-bound vector indexes, with source-qualified citations, bounded results and whole-group authorization (#152).
- Cross-repository dependency evidence from approved root npm manifests, including version compatibility and explicit coverage limits (#153).
- Private group chat-history and retrieval API: immutable group scope, separate history, exact source/ref citations and guarded backup/restore (#159).

- Read-only, per-source Researcher status: select an approved repository and inspect its exact revision, indexed files and available capabilities; secondary execution/scheduling is not enabled by this status view (#160).

### Changed

- Improved mobile workspace and dialogs, plus accessible scroll-to-top in Chat (#142, #146).
- Clearer repository selection, exact revision display, source-specific Dashboard/Researcher context and shared role-aware navigation across workspace pages (#154, #156).
- Whole-feature impact and acceptance checklist for future changes, including separate main/demo verification (#151).

### Scope

- Group retrieval and history are implemented as owner-only local APIs; grouped Chat frontend and AI-generated group answers are not yet available. Package declaration evidence is not a runtime call graph. Full secondary-repository Researcher execution is not yet verified.
- The hosted demo has its own deployment and scope; see the demo branch changelog for deployed changes.

The current development package version is 0.1.0. No versioned GitHub release has been published yet. See the [README](README.md) for capabilities and limitations and the [maintainer workflow](docs/maintainer-workflow.md) for release procedures.
