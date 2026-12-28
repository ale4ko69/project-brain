# Installation, configuration and operations

The default `main` branch is a private standalone knowledge workspace. It uses Node.js 24 on supported POSIX systems, SQLite FTS5 and structural CodeGraph search. The separately hosted online demonstration uses the permanent `demo` branch, not a default local runtime or shared production target.

Read the [architecture and operating model](architecture.md) for the component, source lifecycle, project group and deployment diagrams. The branch changelog distinguishes verified source changes from live activation.

## First launch

From a trusted, clean checkout, run one interactive command in a private terminal:

```sh
npm run setup:local
# or, for an approved Linux documentation folder:
npm run setup:folder
```

Review and approve the exact source and revision, a new private runtime directory and a free loopback port. The installer verifies pinned browser assets and requests permission before downloading them. Copy the one-time owner key privately, open the printed loopback address, choose a permanent password, and sign in again. Never capture bootstrap credentials in shared logs. Restart from the same saved owner-only configuration:

```sh
npm start -- /absolute/private/project-brain-runtime/config.json
```

For setup, documented vector modes, recovery, registry and explicit workload configuration, see the [local workspace guide](../standalone/README.md) and [configuration contract](configuration.md). Do not expose the loopback runtime via a public reverse proxy or tunnel. No provider credentials, separate Chroma or model service, or paid AI request is necessary for the default retrieval-only setup.

## Browser asset installation

The source checkout retains original license texts, not prebuilt/minified browser libraries. Run `npm run vendor:install` to retrieve only the exact version-pinned manifest files with verified SHA-256 and size; a mismatched file is never overwritten. Verify them with `npm run vendor:verify`. The offline installer test is `npm run vendor:test`. Browser assets must be verified before the UI and grouped application tests. Do not redistribute installed model weights or binaries indiscriminately; read the [third-party notices](third-party.md) and the [vendor installer](../tools/vendor/README.md).

## Retrieval, workloads and recovery

The knowledge request has a 15-second retrieval deadline and cancellation is propagated to the private vector and embedding HTTP clients when configured. Client disconnect stops follow-on work; an already-running ONNX kernel in the separately provisioned bounded worker may still finish. A configured vector service failure is explicitly reported rather than silently switching to another vector mode. The local owner configures each AI workload's provider and limits independently. Retrieval does not dispatch a model; optional Chat/Researcher requests are bounded by their configured model and quota policy, with no automatic provider fallback or retry. Recognizable credential shapes are rejected before retrieval/model/history, but this is not comprehensive secret detection: never submit private credentials.

Workload reservations remain charged to request/token bounds even if a provider returns no usage. On supported Linux single-host deployment, owner lease recovery requires verified dead process identity; alive, inaccessible or ambiguous owners are not abandoned. Do not share one private runtime database between machine clones, containers or independent processes.

An explicitly approved source index is published atomically, with previous checkpoints preserved on failure. Use the existing stopped-workspace recovery/repin commands rather than changing private identities or forcibly deleting uncertain locks. Additional sources have exact independent pins and explicit activation. Follow the [local workspace guide](../standalone/README.md) for current supported scope; a stopped vector-disabled workspace can be backed up and restored to a new private directory with verified manifests and copied dispatch authority disabled. Verified stopped-workspace vector collection backup/restore is also available for supported proof-bound modes using fresh namespaces and explicit recovery; arbitrary endpoint migrations, automatic installed-workspace upgrades and Windows ACL support are not established.

## Release staging

Use the [release staging guide](../tools/release/README.md) for the exact reviewed branch, source SHA, external file allowlist and separate target configuration. Production staging does not activate any service. Verify rights, license/notice inventory, dependencies, secret exclusion and source closure before publication. Keep actual environment, credentials, databases, source data and backups private. Do not use a public demo deployment as the target for a private workspace.
