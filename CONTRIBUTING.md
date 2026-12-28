# Contributing to Project Brain

Thanks for taking a look at Project Brain! Whether you found a bug, have an idea, or want to improve the documentation, you're welcome here. A clear report is just as valuable as a pull request.

## Start here

- Read the [README](README.md) and [documentation](docs/README.md) to understand the project.
- Search [existing issues](https://github.com/ale4ko69/project-brain/issues) (including closed ones) before opening a new one.
- Use the [issue forms](https://github.com/ale4ko69/project-brain/issues/new/choose) for bugs, feature ideas, or questions and documentation feedback. For security vulnerabilities, follow [SECURITY.md](SECURITY.md) instead.
- For a large change, discuss the problem and proposed approach first. Small, focused fixes are welcome.
- Please follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Choose the right branch

`main` is the public, independently self-hosted application and the shared product code. It is the default branch and the starting point for most contributions. The separate `demo` branch contains the hosted demonstration and its specific adapters, public-source policy and restrictions. A demo-only change should target `demo`; a shared improvement should normally land in `main` first, then be deliberately reconciled into `demo` by the maintainer. Do not copy hosted credentials, guest policies or deployment configuration into the standalone application.

Fork the repository on GitHub, clone **your fork**, and add the original repository as an upstream remote:

```sh
git clone https://github.com/YOUR-USERNAME/project-brain.git
cd project-brain
git remote add upstream https://github.com/ale4ko69/project-brain.git
git fetch upstream
git switch main
git merge --ff-only upstream/main
git switch -c fix/short-description
```

If fast-forwarding is not possible, stop and reconcile your own changes deliberately. Do not force-push or overwrite someone else's work. For demo-only changes, first create a separate local branch from `upstream/demo`. Push the topic branch to your fork and open a pull request against the intended upstream branch.

## Develop and test locally

Use Node.js 24 on a supported POSIX system. See the [standalone setup guide](standalone/README.md) for the exact interactive commands, prerequisites and limitations. Use a disposable, synthetic source and a separate private runtime directory. The hosted invitation and deployment infrastructure is not required to contribute.

For browser assets, use the existing pinned installer when needed:

```sh
npm run vendor:install
npm run vendor:verify
```

The installer downloads the pinned dependencies; do not commit downloaded assets. Install only the additional dependencies required by your change, following the relevant component guide (for example [MCP](mcp/README.md)). Unit and integration tests use Node's built-in test runner. Run the affected tests together, for example:

```sh
node --test tests/approved-git-source.test.js tests/standalone-source-registry.test.js
```

Run `npm test` for broader integration changes; run `npm run vendor:test` for vendor changes and `npm run release:test` for release staging changes. Documentation-only fixes need link, spelling and formatting checks, not an unrelated full runtime run. Record commands, outcomes and what you could not verify. If a change affects authorization, source isolation, backups or release safety, include both successful and denied cases.

Use synthetic fixtures and mocked services, never actual private source code, live production data, real accounts or paid AI endpoints. Do not distribute credentials, runtime databases, logs, tokens, private paths, proprietary code or material for which you lack distribution rights. Review new dependencies and their licenses; retain third-party notices. The repository uses a default-deny publication allowlist in `.gitignore`: add only the exact new public files needed, not a broad exception or a force-add of ignored material.

## Open a pull request

Keep commits focused and describe the problem, what changed, and how you verified it. Link the relevant issue if one exists. For a user-facing change, show before/after behavior with sanitized screenshots or a reproducible example. For changes to the data format, source permissions or configuration, describe compatibility, migration and rollback implications.

The pull request is the place for review and discussion. A passing test or an AI-generated patch is not, by itself, approval to merge or deploy. Review feedback in good faith; the maintainer decides whether and when to merge. Do not publish a release or activate a hosted service from a contribution branch.

The separate [maintainer workflow](docs/maintainer-workflow.md) explains how changes are triaged, reconciled and staged for release. Updating an already installed workspace is not yet a documented automatic upgrade workflow; do not replace a working runtime or its database with a fresh checkout.

Thank you for helping make Project Brain better.
