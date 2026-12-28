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

### Source changes awaiting deployment

- Per-source Researcher status and repository selection: read the exact approved source/revision and its available state, without claiming secondary job execution, scheduling or scanned history (#161). This change is merged to demo source but not included in the verified live checkpoint above.

### Scope and pending work

The hosted demo remains limited to the approved public sources and existing access policies. Standalone project group settings, retrieval, dependency evidence and history are not hosted group capabilities. Full secondary-repository Researcher execution and group Chat frontend/AI answers are not claimed as restored.

See the [README](README.md) for current hosted and standalone instructions.
