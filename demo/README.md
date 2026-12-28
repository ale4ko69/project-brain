# Project Brain hosted demo runtime

See [architecture](../docs/architecture.md), [operations](../docs/operations.md), and [configuration](../docs/configuration.md). Use fresh isolated stores and explicit configuration. Runtime source is taken from the verified standalone application; private deployment files, existing databases and credentials are not included.

This permanent `demo` branch is separately published; never use it as the default local installation. With reviewed private configuration and prepared data, hosted operators use explicit `npm run start:demo` (identical to the existing systemd command `node demo/index.js serve`) or the separate `npm run index:demo`. No bare npm start/index launches a hosted process. Source staging via `npm run publish:demo` is not activation. For private project installation use `main`.

The hosted embedding launcher is explicit: `npm run embedding:demo` is equivalent to the existing direct supervised command `node demo/bge-worker.mjs` and accepts legacy deployment configuration aliases. The neutral `npm run embedding` command is kept for isolated local tests and uses only canonical owner inputs. Neither command installs model artifacts or starts Chroma.

### Fixed hosted chat source

The authenticated hosted chat displays one disabled Project / source ComboBox for the approved public AI Agent Fabric repository. It shows the full currently published ready index commit only when the current session has valid Fabric source-policy proof, otherwise the revision is unavailable. This is read-only metadata, not a branch claim, selector, source-discovery API or new access grant. Both guest and administrator chat remain bound to the same hosted source. The standalone password-owner multi-source selector and OTP primary-only behavior are unchanged.

### Weekly manual scan history

Researcher Stats includes a Monday UTC week selector. The administrator
can inspect the recorded manual pinned-scan counts and export the aggregate
JSON; invited demo viewers see only counts for their currently authorized
public Git revision. The counts reflect persisted scan starting events
and their current recorded outcomes. Missing history storage is reported
as not collected; zero means no matching recorded cycles. This does not
schedule scans, invoke the AI Researcher, estimate its quality, or expose
other sources, private paths, account details or internal cycle identifiers.

### Optional second approved public repository

Disabled unless the operator explicitly sets `DEMO_SECONDARY_SOURCE_ENABLED=true`, `DEMO_SECONDARY_SOURCE_DIR` (owner-only direct child of private DATA_DIR), `DEMO_SECONDARY_SOURCE_REF` (exact reviewed pinned public main revision), and `DEMO_SECONDARY_SOURCE_PROOF_SHA256` (exact separately reviewed source-proof.json hash). The staged knowledge.sqlite must be closed, checksum verified, contain the exact approved source manifest and complete graph/FTS snapshot; the dedicated immutable Chroma collection must pass actual strict BGE artifact identity and vector snapshot proof verification. The service opens the staged DB read-only and creates separate owner-only per-ref chat history under DATA_DIR. Existing primary Fabric DB/history/vector and quota ledger are unchanged. When Chat AI is enabled, `DEMO_AI_POLICY_ACK=public-fabric-and-project-brain-only` explicitly authorizes the two public repos; an unavailable second source falls back only to the existing Fabric service, never a different source for a selected request. No background indexing/model dispatch or public endpoint change is triggered.
