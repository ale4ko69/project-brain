# Changelog

This branch contains the hosted demonstration of Project Brain. The standalone product is developed on main; its capabilities and release history are tracked separately. The package version is 0.1.0; the deployment checkpoints below are Git revisions, not new package versions or versioned GitHub releases.

## Hosted demo — 28 December 2026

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

### Source parity awaiting deployment

- Standalone owner-only private group history, scoped Chat UI and optional configured Chat model in explicit complete-only AI mode are now included in demo branch source for local regression (#159, #165, #166, #167). Hosted users do not gain group selection, group API access or model privileges. The current hosted deployment remains the verified #164 checkpoint above.

### Scope and pending work

The hosted demo remains limited to the approved public sources and existing access policies. Standalone project group settings, retrieval, dependency evidence and history are not hosted group capabilities. Full secondary-repository Researcher execution is not claimed as restored. Private group Chat and complete-only AI are standalone capabilities only; hosted groups and group AI streaming are not enabled.

See the [README](README.md) for current hosted and standalone instructions.
