# Release staging: production and demo

Two entrypoints share the same source-verification and staging implementation:

| Command | Required checked-out branch | Purpose |
| --- | --- | --- |
| `node tools/release/publish-production.mjs` | `main` | Stage public/self-hosted production release source |
| `node tools/release/publish-demo.mjs` | `demo` | Stage the separately hosted demo release source |

These commands do not deploy or restart services. They default to validation-only
(dry-run). Explicit `--stage` writes a new source artifact to a separate existing
output directory. No target URLs, credentials, databases, or other live
configuration should be added to the repository. The actual target activation
is a separately controlled operator step.

## Requirements and use

Use Node.js 24 and Git in a clean checkout of the intended branch. Create
external JSON configuration (not committed and not inside the checkout) with
exactly the following five keys. This example is intentionally illustrative and
not a complete approved application manifest:

```json
{
  "profile": "demo",
  "branch": "demo",
  "targetId": "hosted-demo",
  "repository": "https://github.com/example/project-brain.git",
  "files": ["LICENSE", "README.md", "package.json"]
}
```

For production use `"profile": "production"`, `"branch": "main"`, and
a separate approved target ID. Use the exact credential-free origin URL from
the intended checkout. File paths must be exact tracked regular files (no
directories, globs, symlinks, archive data or private config). Review the
allowlist against the actual desired release; `git ls-files` can provide
candidate names, but does not constitute a license/security or publication
review. Do not put any real secret in the config; only a neutral target ID.
The config controls the allowed files, not arbitrary commands or remote hosts.

From the checkout root after reviewing the exact GitHub branch SHA:

```sh
node tools/release/publish-demo.mjs --repo . --config /outside/demo.json \
  --target hosted-demo --commit <full-reviewed-demo-sha> --output /outside/artifacts
```

The dry-run verifies the clean named branch, exact approved local SHA, configured
origin, current remote branch SHA, intended target, and file allowlist. Use the
same command with `--stage` to create an artifact. The final remote pin is
rechecked before publication of the staging directory. It fails closed if
anything changed, if a file was missing or unsafe, or if the output exists.
Only immutable Git blob contents are copied; ignored/local data is never
used as input. The staging output contains `stage.json` with branch, SHA,
neutral target ID, `activation: false`, and per-file SHA256/mode/size.
It is a *source artifact*; it does not contain downloaded vendor assets, and
does not prove runtime compatibility.

Production example (separate checkout, config and reviewed main SHA):

```sh
node tools/release/publish-production.mjs --repo . --config /outside/production.json \
  --target public-release --commit <full-reviewed-main-sha> --output /outside/artifacts --stage
```

The reserved target ID `hosted-demo` is accepted only for the demo profile.
Never reuse a demo target config or assume that a production runtime host exists.
Do not stage from a detached, stale, dirty, or wrong-branch checkout.

## Branch-specific startup

The public `main` checkout defaults to the standalone entrypoint: `npm run setup:local` for first setup, then `npm start -- /absolute/private/config.json`. No demo indexing or hosted authentication starts through these commands. Hosted operators use the dedicated `demo` branch and its explicit demo runtime command (the existing service invokes `node demo/index.js serve` directly). Keep that branch-specific command separate when reconciling shared source changes. Release staging commands are independent of the runtime startup command and never start a service.

## Runtime build and activation

The installer/vendor download, tests, runtime manifests, source-specific
configuration, private service paths and deployment activation are intentionally
separate. For the hosted demo operator:

1. Maintain a dedicated, clean source checkout on the approved development/VM
   environment for the `demo` branch. Fetch the intended branch and reconcile
   the exact reviewed release SHA. Maintain the independent public `main` release
   checkout. Use neither live release directory nor old databases as the source.
2. Convert the existing reviewed runtime allowlist into the exact source paths,
   keeping credentials, databases, environment files (other than a generic example),
   private configuration, internal documentation and logs excluded. Include
   the vendor installer, manifest and required licensing files when applicable.
   Run the demo staging command with an explicit external config and SHA.
3. Build in a fresh isolated candidate directory using that staged source,
   not the running app. Run the existing pinned vendor installer and verification
   there (where applicable), targeted tests and runtime smoke checks on approved
   synthetic data. Hash the complete built candidate including downloaded
   assets separately; record its source-stage manifest and runtime hash manifest.
   A generated runtime manifest must not claim the downloaded assets were Git
   blobs. Do not start the actual app or install dependencies on the user's laptop.
4. Verify the current active release path, durable data location, service identity,
   expected deployment-specific admission policy, configuration and rollback.
   Keep the old release and operator-managed configuration intact. In a separately
   approved maintenance operation, activate only the verified runtime candidate
   for that target using the existing service/activation mechanism. Record the
   actual active branch, source SHA, artifact digest, target ID, and previous
   working release; validate health and authorization after activation. Roll back
   through the preserved previous release if startup/health fails. Neither
   staging entrypoint performs this action.
5. Production packaging uses the production entrypoint and separate external
   configuration. An actual production service requires a verified existing
   target or separately approved setup; never silently point it at the hosted
   demo.

Test without remote network or deployment:

```sh
node --test tests/release-stage.test.js
```

The tests use temporary local bare Git remotes and exercise both profile
artifacts, default dry-run, branch/SHA/target mismatch, moved remote branch,
dirty checkout, unsafe allowlist, target isolation and no activation.

## Remote branch hygiene

Keep the permanent `main` and `demo` branches and any genuinely active,
unmerged work. After each reviewed group of merges, refresh remote refs and
open pull requests. Delete only an exact immutable tip proven to be an ancestor
of current main or demo, with no active pull request. Protect both permanent
branches, recheck candidate refs just before deletion using exact expected-tip
leases, and verify the resulting remote refs afterward. Never blanket-delete
unknown or unmerged branches, enable automatic deletion as a substitute for
review, rewrite a branch, or force-push. This is separate from staging or
deploying releases.

## Promoting shared main changes into the permanent demo branch

Develop shared features against `main`. The default branch is the private
standalone source distribution and contains no `demo/` implementation.
Develop demo-only policy or UI changes against `demo`, and never merge that
implementation back into `main`. Promotion is a reviewed source operation,
not activation of the online demonstration.

### Preserve the hosted overlay, not a second copy of the product

The physical branch split was validated in demo merge #109 (tree
`30e5c1c40782d7f3e58653f5bcbcd06c72f44338`). At that baseline the hosted
overlay had 38 files under `demo/`, ten original hosted-only test suites, and
13 separate `tests/hosted-*.test.js` suites split from formerly mixed tests.
The hosted tests live at the same directory level as common tests, so their
relative imports retain the original paths. Common tests remain under their
ordinary filenames and run in both branch checkouts.

Before each promotion refresh and record the **full** main and demo tip SHAs.
Inspect the previous approved demo tree, for example:

```sh
git ls-tree -r <reviewed-demo-sha> -- demo
git ls-tree -r <reviewed-demo-sha> -- tests
git merge-tree --write-tree <reviewed-demo-sha> <reviewed-main-sha>
```

Record path, Git blob ID and SHA-256 of the approved hosted-only files. Do
not reuse an old inventory blindly if the hosted source has changed. Preserve:

- The exact reviewed hosted-only `demo/` paths (including the supervised
  entrypoint, fixed admission/source policy, browser and authentication
  adapters, and hosted README). A main-side deletion of this directory is
  intentional and must **not** delete the deployment variant.
- The hosted-only tests `admin-observability`, `auth-transient`,
  `config-env`, `guest-observability`, `notifications`, `otp-clipboard`,
  `provider-settings`, `r10-budget`, `scanner`, and `source-policy`
  (each named `tests/<name>.test.js`), plus the exact reviewed hosted split
  suites `tests/hosted-*.test.js`. Retain their cases without restoring old
  copies of the ordinary mixed/common test files.
- The hosted-only root `.env.example`, `docs/configuration.md` and
  `docs/operations.md` examples. They describe neutral inactive
  configuration shapes only; never copy active deployment files, keys,
  data, account details or addresses.
- The branch-specific `package.json` command aliases and
  `tests/standalone-entry.test.js`. Demo must retain explicit
  `start:demo`, `index:demo`, `embedding:demo`, the existing supervised
  `node demo/index.js serve` command and the local test/setup aliases
  from latest main. Do not introduce bare `npm start` or bare index
  startup on demo. Main retains its own default standalone start.
- The product README and standalone guide: reconcile their shared latest
  content with the current demo branch introduction and explicit local
  test alias; bare `npm start` is the main-only command. Reconcile
  `.gitignore` by keeping current common allowlist changes and adding
  precise hosted paths/tests. Do not replace newer common ignore rules
  with an older whole-file copy.

In a fresh isolated review branch from the recorded demo SHA, reconcile the
recorded main SHA, including modify/delete conflicts from the intentional
standalone split. Restore the exact recorded hosted-only blobs, resolving any
genuine hosted changes explicitly. Review the final tree against both
parents: shared application code, UI, dependencies, common tests and
current documentation should match main except the narrow declared
profile overrides above. Never restore old shared runtime, Chat or
standalone modules from the previous demo tree. Check all hosted test
cases remain present; do not use skipped tests to conceal a removal.
Record the expected resulting tree and file digests before merging.

Run the appropriate focused grouped tests during individual changes and
one complete main and demo integration group for the reviewed promotion
boundary. Verify pinned browser assets, actual package versions, source
closures, local standalone behavior and fixed hosted source/guest/OTP/
quota protections; source/fixture tests do not by themselves establish
visual browser or live service acceptance. Review both profile builds
and update each external release allowlist for added, moved and removed
paths. Staging must use the exact reviewed branch and commit and remains
separate from the controlled activation/rollback procedure above.

After merge and remote verification, clean up only positively identified
merged feature/review refs using the branch hygiene checks above. Keep
the permanent branches and unmerged/open work; do not delete a branch
that appeared after the inventory without a fresh ancestry and open-PR
check. No branch promotion or cleanup changes a running release.
