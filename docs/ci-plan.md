# CI and release gating: gap analysis and plan (task 4)

Reference: `mongodb-developer/claude-agent-sdk-mongodb-session-store`, read on
2026-11-25. No Evergreen project there; its gates are GitHub Actions plus
repository settings. Evergreen is used only through the
`mongodb-labs/drivers-evergreen-tools` action, which starts MongoDB servers.

## What the Python repo gates on

| Gate | Python repo | This repo |
| --- | --- | --- |
| Lint and types | `ruff check`, `ruff format --check`, `mypy` (job `lint`) | `tsc --noEmit` and `prettier --check` exist as `npm run check`; no CI |
| Tests, minimum and current | Python 3.10 + lowest declared deps + MongoDB 7.0; Python 3.14 + latest SDK and PyMongo + MongoDB 9.0 | None in CI |
| Coverage report | HTML artifact on the current job | None |
| Cross-platform | macOS and Windows on `main` and releases, not on PRs | None |
| Aggregate required check | `CI Success`, the only required status check | None |
| Workflow audit | zizmor on PRs and `main`; GitHub actions ref-pinned, others SHA-pinned | None |
| Dependency updates | Dependabot monthly, 7-day cooldown, grouped, for actions and pip | None |
| Release | On a published GitHub release: tag must equal the version, build, `twine check`, test the built wheel in a clean environment, Garasign GPG signing, trusted publishing to PyPI, signatures and `SHA256SUMS` attached to the release | None |
| `main` ruleset | No deletion, no force push, linear history, PR with 1 approval (stale approvals dismissed), squash merge only, `CI Success` required | No ruleset or branch protection; merge, squash and rebase all allowed |
| Security settings | Secret scanning, push protection, Dependabot security updates on | All off |
| Environments | `release-signing` (AWS OIDC role for Garasign), `pypi` (branch policy) | None |
| Visibility | Public | Internal |

## Plan

### Phase 1: CI workflows (one PR; no repository settings needed)

`.github/workflows/tests.yml`, triggered on PRs, pushes to `main`, manual runs
and calls from the release workflow:

- `lint`: `npm ci`, `npm run typecheck`, `npm run format:check`.
- `tests` matrix, each with `npm test`, `npm run build` and `npm run test:live`
  against a server from `drivers-evergreen-tools`:
  - Minimum: Node.js 22, `mongodb` 6.18.0, SDK 0.3.318, MongoDB 7.0.
  - Current: newest Node.js LTS, newest `mongodb` 7.x, newest SDK 0.3.x,
    MongoDB 9.0.
  - Replica set: Node.js 22, pinned dependencies, MongoDB 8.0 replica set,
    which also exercises the primary read preference on a real topology.
- `package`: `npm pack`, install the tarball and both peers into an empty
  project, then `import`, `require()` and typecheck it there (the clean-install
  gap noted in the README and the design document).
- `cross-platform` (not on PRs): macOS and Windows, current dependencies.
- `ci-success`: fails if any job failed or was cancelled; the one check to
  require.

`.github/workflows/zizmor.yml` and `.github/zizmor.yml`, copied from Python.

`.github/dependabot.yml`: `github-actions` and `npm`, monthly, 7-day
cooldown, grouped.

Not in CI, by decision or until decided: the local Python interop suite (the
committed fold corpus covers the port), the paid smoke, and Atlas.

### Phase 2: repository settings (needs a repository admin)

- Ruleset "Protect main", matching Python's: no deletion, no force push,
  linear history, PR with 1 approval and stale approvals dismissed, squash
  merge only, required check `CI Success`.
- Merge methods: squash only (PR titles become the commit titles, already
  Conventional Commits).
- Secret scanning, push protection and Dependabot security updates on.

### Phase 3: release (with the R-2 release PR)

`.github/workflows/release.yml`, on a published GitHub release, with dry runs
on manual dispatch:

1. Run `tests.yml`.
2. Check the tag equals `v` + the `package.json` version; build and
   `npm pack`.
3. Test the packed tarball in a clean project (as the `package` job).
4. Sign the tarball with Garasign, reusing Python's `release-setup` and
   `sign-artifacts` composite actions, in a `release-signing` environment.
5. Publish to npm with trusted publishing (OIDC) and provenance, in an `npm`
   environment with a branch policy.
6. Attach the tarball, its `.sig` and `SHA256SUMS` to the GitHub release.

The release PR also sets 0.1.0, adds the CHANGELOG, removes `private`, and
adds a "Verifying releases" README section.

Needs from the organisation: publish rights on the `@mongodb` npm scope and
a trusted-publisher entry for this repository; the AWS signing role trusting
this repository's OIDC subject and its three secrets; the two environments.
npm provenance requires a public source repository, so the repository must
be public before the first release.

## Decisions needed

1. MongoDB versions: 7.0 minimum and 9.0 current like Python, plus 8.0 for the
   replica set?
2. Node.js: 22 minimum and the newest LTS current?
3. Coverage: add a coverage report (Vitest's V8 coverage) like Python's?
4. Optional jobs: an Atlas run (needs a test cluster URI as a secret) and a
   manually triggered paid smoke (needs an approved API key as a secret)?
5. Visibility: make the repository public before the first release?
