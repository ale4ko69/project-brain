# Project Brain standalone runtime

See [architecture](../docs/architecture.md), [operations](../docs/operations.md), and [configuration](../docs/configuration.md). Use fresh isolated stores and explicit configuration. Runtime source is taken from the verified standalone application; private deployment files, existing databases and credentials are not included.

### Fixed hosted chat source

The authenticated hosted chat displays one disabled Project / source ComboBox for the approved public AI Agent Fabric repository. It shows the full currently published ready index commit only when the current session has valid Fabric source-policy proof, otherwise the revision is unavailable. This is read-only metadata, not a branch claim, selector, source-discovery API or new access grant. Both guest and administrator chat remain bound to the same hosted source. The standalone password-owner multi-source selector and OTP primary-only behavior are unchanged.
