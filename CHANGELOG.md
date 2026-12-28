# Changelog

This branch contains the hosted demonstration of Project Brain. The standalone product is developed on main; its capabilities and release history are tracked separately. The package version is 0.1.0; the deployment checkpoints below are Git revisions, not new package versions or versioned GitHub releases.

## Hosted demo — 28 December 2026

### Prepared, not deployed

- Hosted Phase 2 (candidate only): explicitly approved immutable fixed-pin repair candidates use a fresh private vector namespace. Ordinary Fabric candidates can reuse verified unchanged Git blobs and vector bodies while staging a separately approved exact successor; serving SQLite and vectors remain unchanged. Reviewed Project Brain runtime inputs remain pinned. No activation, scheduler tracking or automatic pin advance.

### Deployed and verified

- Two approved public, individually pinned repositories, AI Agent Fabric and Project Brain, with repository-scoped Chat/history and keyword, graph and semantic retrieval (#140).
- Improved mobile workspace and dialogs (#143).
- Accessible scroll-to-top in Chat (#147).
- Clearer repository scope and revision in Chat and Dashboard/Researcher views (#155).
- Shared role-aware navigation across hosted pages (#157).
- First-visit demo access request shown before Sign In, with accessible dismissal, local browser preference and persistent access-request recovery link (#158).

The combined UI update was deployed from demo commit `d59416b3470c5159dd302ad681c2c2d5ee9481d0`. Anonymous route authorization, public/local version and canonical asset checks passed, both repository and separate history stores were available, and prior mutable data was backed up. Desktop/mobile UI interactions were tested with synthetic authentication; no paid model requests or real OTPs were part of release verification.

### Subsequent live checkpoint

- Per-source Researcher Settings and Stats now allow selecting either approved public repository and inspecting its exact revision, indexed files, graph/vector counts and available status (#161, #164). Existing Fabric scanner history is source-scoped; Project Brain reports staged read-only status without invented scan cycles, browser execution or scheduling.
- Demo source also includes standalone group metadata, read-only retrieval and package dependency evidence for isolated local tests (#164); these are not hosted group capabilities.

The source-status update was deployed and verified from demo commit `ba7f7808fe65ac25d90995c04a1dfa13ee07e88d`. Both repository and history stores were available, five protected routes including the new source-status route denied anonymous access, and public/local version and canonical asset checks passed. Three mutable databases were backed up and verified; existing source indexes were retained. No real OTP, paid model requests, scans or schedules were run during release verification.

### Standalone source parity

- Standalone owner-only private group history, scoped Chat UI and optional configured Chat model in explicit complete-only AI mode are now included in demo branch source for local regression (#159, #165, #166, #167). These standalone owner-only functionality changes do not extend hosted access or model privileges.

### Fixed hosted group — live checkpoint

- One fixed logical group, Project Brain + AI Agent Fabric, is available in the Chat source selector when both approved public repositories remain independently authorized (#173, #175). Group retrieval returns bounded source-qualified evidence; the existing shared retrieval allowance charges two operations and no model call. Group history is isolated from each repository’s history. Dashboard, Researcher and Stats identify the selected group separately from per-repository status.
- The fixed group was explicitly enabled and deployed from demo commit `f1058215f2cfc2c06e012c0345d021751671731a`. Actual startup confirmed the group setting and history schema, both repository/history stores and unchanged indexes; public/local version and nine canonical assets, anonymous group/standalone-machine route denial and protected three-database backup checks passed. Synthetic authenticated HTTP and browser fixtures verified the workflow; no actual OTP or model call was used in deployment verification.

### Standalone source parity awaiting deployment

- The branch includes standalone owner-only manual Researcher dispatch across exact authorized candidate pins, the existing shared worker’s approved deterministic initial-index queue, and group machine REST/SDK/CLI/stdio MCP with explicit owner-issued read-only credentials (#171, #172, #174, #176). These are local regression capabilities only, not remotely enabled hosted features. Runtime group retrieval helper and knowledge changes are source-only; the hosted fixed group was first verified at #175.

### Standalone tracked updates (source parity only)

- Local owner-approved named-branch tracking, live two-step Git/folder onboarding, one-worker A/B/C priority and failure isolation, and explicit Linux public GitHub HTTPS polling with private bounded object storage are included in demo source for standalone local regression (#180, #181, #182). Fixed pins do not advance. The synthetic acceptance covered tracked update/registration behavior, while the existing hosted environment passed only a bounded credential-free HTTPS reference lookup. No hosted tracked update, fetch, rescan, schedule or republish is claimed by this parity promotion.

### Immutable Fabric and fixed verification — live checkpoint

- The hosted AI Agent Fabric source now uses an independently staged, read-only SQLite and strict semantic vector proof at the same approved revision `55be53177d3721b52f860ff7a893123db7ef1cf5`: 278 files and 2,386 verified embedding chunks (#187, #188). No source advance occurred. Project Brain retains its existing reviewed pin, 202 files and 2,203 chunks.
- Revision-bound Fabric history preserved compatible current history in place. Older, mixed, unknown and incompatible revisions are available only through the user's read-only archive when present (#188).
- One explicitly enabled fixed-pin verification worker handles both approved repositories in the existing app (#183, #187, #188). Both exact source handles and queue rows were confirmed on startup; the worker is configured to verify fixed proofs, not advance either pin. At this checkpoint, tracking was not enabled and no completed scheduled cycle was claimed.
- Deployed and verified from demo commit `523c86e8b834dd9fa5215f38a8d45f411c3dca91`. One app restart followed a protected consistent backup of three mutable databases; both immutable source proofs, prior data, existing embedding service and public access remained intact. Public/local version, nine canonical assets and anonymous protected routes passed. No paid model or real OTP request was used.

### Dual public tracking — live checkpoint

- Explicitly approved tracking of both public `main` branches is now enabled in the same hosted Researcher worker, with a 60-minute interval and a maximum of eight immutable generations per source (#189–#191). Ordinary exact descendants can publish independently after proof validation and a bounded traffic drain. Reviewed Project Brain runtime changes require exact operator approval before staging; previous data remains available. Both sources' revision-qualified histories and owner-scoped archives remain separate.
- The first real scheduled Fabric update automatically published `f630d612b49d8a8e6560d3f4c51c4d7c0357b0f9`: 291 indexed files and 2,353 vector chunks, from 31 changed indexed files. It read 30 changed blobs, reused 262 and created 590 embeddings while reusing 1,763. The prior publication was retained and the new immutable proof and SQLite hash matched the active registry.
- The first real scheduled Project Brain check correctly held observed revision `85aab194e8f42dcd2ac52efdac7b3ddb0b11ac82` for review of changed `runtime/http-handler.js`, `runtime/knowledge.js`, `runtime/public-info.js` and newly eligible `runtime/navigation.js`. The existing approved `e6c3011ee4e6b769d3a705350a99e98cc509b88f` publication (202 files, 2,203 vector chunks) remained active, with unchanged proof and SQLite hash. No candidate embeddings or publication were attempted for the held revision.
- Actual deployment from demo commit `e0c324a882a620a40d5d246d0c8674bea05f0c0c` passed one-app cutover, consistent protected database backup, both source/history handles, public/local version, canonical assets and anonymous protected-route checks. Existing local BGE/Chroma services remained in use; no paid model or real OTP call was required.

### Reviewed Project Brain increment and login recovery — live checkpoint

- The hosted Project Brain source now supports an explicitly approved, policy-bound semantic chunk ceiling of 3,500 (#196); the normal 2,600 limit for other sources is unchanged. Exact reviewed public runtime approval excludes the hard-denied authentication transport. Capacity and review holds continue to fail closed before candidate writes.
- After exact approval and the #196 deployment from `2919253db4b66151be3ca0dbe3c5daa69a33c12c`, the same shared scheduled worker resumed the held Brain candidate automatically. Revision `85aab194e8f42dcd2ac52efdac7b3ddb0b11ac82` was published in about nine minutes: 243 files and 2,711 semantic chunks, 111 changed indexed files, 112 blob reads and 133 reused, 1,289 newly embedded chunks and 1,422 reused vectors. Both the new and previous immutable proofs were retained and verified; no paid model call, full re-embedding or app restart occurred during source promotion.
- The hosted login demo invitation remains discoverable through code entry, clipboard/autofill, back/resend and unsuccessful validation (#197). Persistent dismissal is only recorded after explicit dismissal or confirmed successful sign-in; the prior ambiguous browser preference is reset once. Anonymous request acknowledgement retains its uniform response and recoverable access link without changing admission rules.
- The login-only release `4af00a8901e15eba0a409120af702db3ee4c9856` passed targeted synthetic authentication tests, actual public/local login and exact login script/asset checks, anonymous protected routes, and protected consistent backups of four mutable databases (including both retained and current Brain histories). Both active and both retained source proof/SQLite pairs were unchanged. One app restart, no new service, OTP or paid model request.

### Scope and pending work

The hosted demo remains limited to the approved public sources and existing access policies. Standalone arbitrary project group configuration, dependency evidence, machine credentials and group AI are not hosted capabilities. The fixed hosted group is retrieval-only. Full secondary-repository Researcher execution is not claimed as restored. Complete-only group AI is a standalone capability; hosted group AI and group AI streaming are not enabled.

See the [README](README.md) for current hosted and standalone instructions.
