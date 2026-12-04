# Releasing

This guide takes a version from preparation to publication. `VERSION` stands for the exact version
being released, without a `v`, and `X.Y` for its first two numbers.

While the package remains `0.x`, compatible fixes raise the patch number and breaking changes raise
the minor number. A breaking release needs a short migration note. Tags have no `v` prefix. A
version normally goes straight to stable; [use a prerelease](#use-a-prerelease) when a build has to
be tried first.

Routine CI and release qualification publish nothing; publication is a separate, authorized step. A
release runs in this order:

1. [Prepare and qualify a candidate](#prepare-a-candidate).
2. [Publish it on GitHub](#publish-on-github).
3. [Publish the same bytes to npm](#publish-to-npm), which [deploys its
   documentation](#release-documentation-and-corrections) by itself.
4. [Check the published state](#check-the-published-state).

## Choose a release unit

Batch related user-facing changes into one release around a consumer outcome. Several implementation
PRs can contribute to the same release. Release an urgent fix as soon as its candidate qualifies.
Record findings outside the batch through [review triage](./CONTRIBUTING.md#triage-findings).

Choose the version from the combined consumer-visible behavior. A changed successful result, newly
refused supported call or widened public input type can require a breaking minor even when the
change is small. Use the [documentation correction route](#release-documentation-and-corrections)
for published documentation fixes. Compatible Effect updates are [ordinary branch
updates](./CONTRIBUTING.md#effect-updates).

## Prepare a candidate

1. Review open issues, PRs, failed checks and the [dependency
   overview](https://github.com/viell-dev/slop-effect-schema-http/issues/41). Reproduce reported
   defects and record their dispositions. Keep required checks intact.
2. In a task branch, set the same version in `package.json` and both root entries of
   `package-lock.json`. Keep `private` absent. Then update everything that names the release:

   - **`CHANGELOG.md`:** turn `## Unreleased` into `## VERSION — DATE`, and link the release note
     from that entry. `npm run release:prepare` refuses a version with no matching heading.
   - **`docs/release-notes/X.Y.md`:** give the consumer-visible changes in a short note for a new
     minor. For a breaking change, state what changed, who needs to update and how. Add an example
     to the executable docs when callers need one to migrate. Update the current note for a patch
     when it changes the consumer experience. Keep maintenance details in the changelog.
   - **Release navigation:** keep the current note visible in `docs/.vitepress/config.ts`; move its
     predecessor into the collapsed history group and update `docs/release-notes/index.md`. README
     and Versions link to that index rather than growing their own older-release lists.
   - **Release status:** README, including its list of documents, `docs/index.md`, `docs/api.md`,
     `docs/versions.md` and the release note. Remove any wording that says this release is not
     published yet, which the checks cannot find. Update the tarball names, download links and
     checksum examples in `docs/versions.md`.
   - **Tested versions:** update the candidate's version and configurations in the [qualification
     matrix](./docs/limits.md#tested-configurations). Routine dependency updates leave this record
     alone. Release preparation checks it against the manifest, lockfile, Node.js pin, preparation
     options, workflows and Playwright version at the hostile suite pin. Remove the previous
     release's run link and add the candidate's evidence to the release PR. When the suite commit is
     absent locally, only the Playwright comparison is skipped. Release qualification fetches the
     suite history.
   - **Source links:** the version-pinned `blob/VERSION` link at the end of each module guide.
   - **Hostile suite:** the commit pinned in `.github/workflows/release.yml`, when this release
     needs suite changes. A breaking release usually does. Suite changes reach the
     `hostile-servers-test` branch through their own pull request first.

   `scripts/check-doc-links.mjs` checks version agreement across these files. Stable onboarding
   keeps unversioned installation commands such as `npm install viell-effect-schema-http`, in every
   package-manager tab; exact versions belong in artifact verification and historical instructions.
   The user guides assume an existing project with a compatible Effect peer.

3. Run the ordinary checks in CONTRIBUTING, then review the complete diff. Obtain an independent
   release review of compatibility, implementation, the package, docs and unresolved defects. Scale
   the depth to the changes and record the scope and limits of any evidence reused from earlier
   reviews. Substantial API or main workflow changes need the [agent usability
   review](./CONTRIBUTING.md#before-a-release) of the packed build. Record the reviewed commit,
   findings and evidence limits. Use the [focused re-check](./CONTRIBUTING.md#triage-findings) for
   fixes.
4. Commit the complete candidate. From a clean checkout with `.nvmrc` selected and `npm ci`
   complete:

   ```sh
   npm run release:prepare
   ```

   This checks the matrix, clears the local generated `dist/`, and runs type, format and lint
   checks, a fresh build, behavior and socket tests, release tooling tests, executable docs, site
   and link checks, and dependency audits. It packs once and tests installation of those exact bytes
   in isolated consumers with the current Effect peer, the peer floor, and the newer TypeScript
   compiler. Each consumer verifies strict declarations, every export and the synthetic example.

   The production audit (`--omit=dev`) requires zero findings. The full audit blocks
   moderate-or-higher advisories unless [explicitly allowed](./scripts/release-audit.mjs) by
   advisory ID, package and range. Preparation also fails if an allowance stops matching or npm
   reports a fix within the declared ranges or a non-major fix for an affected package. Adopt the
   fix and remove the allowance. Recheck upstream before each release as recorded in
   [#41](https://github.com/viell-dev/slop-effect-schema-http/issues/41).

   Outputs are under `artifacts/VERSION/`: the `.tgz`, `SHA256SUMS`, `manifest.json` (file list,
   integrity, source commit and tool versions), and `release-check.mjs`. Existing output is refused;
   inspect and move it before regenerating. A failed consumer is retained and its path printed.
5. Merge through a PR after required CI and review pass. Main must remain protected, including
   administrators. Never bypass checks to release.
6. Run **Release qualification** (`release.yml`) on `main` with the exact version:

   ```sh
   gh workflow run release.yml --ref main -f version=VERSION
   ```

   Require the whole run to succeed at the exact merged commit. The workflow qualifies that SHA
   across the [matrix](./docs/limits.md#tested-configurations), including the peer floor and the
   four lanes of the pinned hostile suite. The library composes Effect's unstable Schema and HTTP
   modules and reads public HTTP fields. A minor or patch update can change behavior, so exercise
   the floor through the behavior suite as well as the consumer fixture. The full source floor lane
   uses the [saved-lockfile procedure](./CONTRIBUTING.md#development-and-verification), also used in
   ordinary CI. The current-peer lane covers the existing comparison whose Effect helper is
   unavailable at the floor.

   Retain the Actions run, candidate SHA and results in the release PR. Pending, skipped or failing
   required work cannot qualify a release. Qualify again if the release candidate changes.
7. Download `candidate-ubuntu-latest` from that successful run. Use its tarball for publication; do
   not rebuild it. `candidate-windows-latest` and `hostile-suite-results` are supporting evidence.
   Check the manifest's source commit, package identity/version, complete assets, and `SHA256SUMS`.

## Publish on GitHub

Create the release at the qualified full commit SHA with the tested assets and a short summary of
consumer changes. Link the release note for migration guidance when it applies. Link the detailed
changelog rather than copying its maintenance log. Supply explicit version, target and prerelease
state. The notes link the qualification PR/run, remaining limits and any pending review. After
qualification and authorization, for example:

```sh
gh release create VERSION ./artifacts/VERSION/* --target COMMIT \
  --title VERSION --prerelease=false --latest --notes-file release-notes.md
```

Replace COMMIT with the qualified full SHA. For a prerelease, use its version and set
`--prerelease --latest=false`. Before creating a release, verify that neither its tag nor release
exists. `gh release create` uploads the assets to a draft before publishing them. Never replace
published assets or move a published tag. No repository immutability setting is required by this
procedure.

Download the public assets into a fresh directory and verify their checksums, version and manifest.
From the matching checkout, verify the downloaded tarball directly:

```sh
npm run test:package -- --tarball /absolute/path/to/viell-effect-schema-http-VERSION.tgz
```

The command checks the exact downloaded bytes, declarations, exports and runnable example. Record
the release URL, tag target and checksum.

## Publish to npm

The package exists on npm and its trusted publisher is configured, so publication needs only the
workflow below. [Issue #68](https://github.com/viell-dev/slop-effect-schema-http/issues/68) records
that setup. The npm `rc` tag retains `0.1.0-rc.1`. Leave it in place. Removing it requires the
owner's npm account and no release step depends on it. A stable publication advances `latest`.

### Publish a qualified version

Use **Publish qualified npm package** (`publish.yml`) on `main`. Supply the successful qualification
run for that exact current commit. The workflow downloads the already-tested Linux tarball, checks
its manifest and checksums, and chooses `rc`/`beta`/`alpha` for a prerelease or `latest` for stable.
It never rebuilds the package.

Registry verification waits up to eight minutes for HTTP 404 visibility delays from the version or
attestation endpoint, sharing one deadline. Requests have a ten-second timeout capped by the
remaining deadline. Other HTTP failures, malformed responses and integrity/provenance mismatches
fail immediately. A successful upload followed by a verification failure must never be republished.

Visibility and request failures report each phase's attempts, last HTTP status and elapsed time,
plus the shared elapsed/remaining budget. An attestation phase with zero attempts can mean version
visibility consumed the budget first. Request or response-body failures retain their original cause.
Use that context to diagnose the delay, then follow the read-only recovery below; an expired budget
does not authorize a repeated upload or a weaker provenance check.

First dispatch with `publish=false` to verify the producer and dry-run publication. This publishes
nothing and does not prove that OIDC authentication works. An existing version may be rejected even
in npm's dry run; never treat that as permission to replace it.

Before actual publication, verify that the release PR records the review and qualification, and that
publication is authorized. The repository variable `NPM_PUBLISH_ENABLED` must be `true`; dispatch
with `publish=true`. Before uploading, the workflow requires a published GitHub release whose tag
points to the qualified commit. A stable version must be newer than npm's current `latest`. The
workflow publishes through OIDC with provenance and verifies registry integrity and provenance
against the artifact, commit and workflow. For a stable version it also confirms npm's `latest`
points to the uploaded version before the [documentation
deploys](#release-documentation-and-corrections).

Install the published exact version in a fresh empty-cache consumer. Run the release's
`release-check.mjs` and `npm audit signatures`, inspect dist-tags, and compare registry integrity
with the manifest. Signature verification complements the workflow's provenance-content check.

### Maintain the trust configuration

The npm trusted publisher must match these values:

| Setting           | Required value                          |
| ----------------- | --------------------------------------- |
| Provider          | GitHub Actions on GitHub-hosted runners |
| Owner             | `viell-dev`                             |
| Repository        | `slop-effect-schema-http`               |
| Workflow filename | `publish.yml`                           |
| Environment       | `npm-release`                           |
| Permission        | Direct publication with `npm publish`   |

Keep the GitHub environment restricted to the named `main` branch. Use the repository's pinned
Node/npm versions, package 2FA, and no bypass-2FA tokens. Do not add a long-lived npm token to
GitHub. See [npm's trusted-publishing guide](https://docs.npmjs.com/trusted-publishers/) when
changing the account configuration; the owner performs changes requiring their identity or second
factor.

### Bootstrap reference

For a new registry package, npm requires the package to exist before its trusted publisher can be
configured. Bootstrap by having the owner publish the verified candidate tarball interactively under
an explicit prerelease tag, then configure trust and verify registry bytes and installation. A local
upload has no GitHub OIDC provenance. This step is already complete for this package; its commands
and evidence are retained in #68.

The exact-artifact and trust approach follows [Markdown Tools' release
guide](https://github.com/viell-dev/slop-markdown-tools/blob/main/RELEASING.md#publication-prerequisites).
Its workflow filename, immutable-release setting and product-specific test matrix are not this
project's configuration. This project's release-review scope is in [Before a
release](./CONTRIBUTING.md#before-a-release).

## Use a prerelease

Use a prerelease when a build has to be installed before its release is final, for example so that
someone can try it. Give it a SemVer prerelease version, such as `-rc.1`, and follow the same
preparation, qualification and publication steps. The GitHub release sets
`--prerelease --latest=false`, npm publishes it under its own tag, and installation commands name
its exact version. The public site keeps describing the newest stable release, so publishing a
prerelease deploys nothing. `npm run check-live` then reports the prerelease as not yet published,
because the stable surfaces stay where they are.

To promote a candidate, set the stable version and update the same surfaces as any release, moving
the Unreleased entry into the stable one and retaining the candidate's publication history.

Record the candidate-to-stable diff and reuse independent implementation review only where its
assumptions still hold. Run fresh exact-commit qualification: the stable package, documentation
comments and release metadata produce different bytes. Do not relabel the candidate's tarball or
move its tag.

Documentation-only improvements do not require another candidate. If a correctness fix changes
behavior or the public API, fix and requalify it and use another candidate when needed. Evaluate
ergonomic additions for a later release rather than expanding this candidate's feature set.

## Release documentation and corrections

A verified publication deploys its documentation. Every completed **Publish qualified npm package**
(`publish.yml`) run on `main` starts **Release documentation** (`pages.yml`), which reads what the
run did. It continues only if the run's `Verify the published package` step passed, which happens
only after a real upload, and only for a stable version. A dry run, a failed run and a prerelease
leave the site as it is. A publication that has no matching tag fails, and says what to do, so
create the GitHub release first. A server error from GitHub's API, or an answer that lacks the step,
is read again up to three times, 20 seconds apart, before the run fails. The workflow then builds
the tag's source and deploys through `github-pages`; normal main pushes only check docs. The
handover runs on `main`, so that environment keeps its restriction to the `main` branch.

Dispatch `pages.yml` by hand on `main` with `tag=VERSION` to recover from a failure, or to deploy
the newest candidate before the first stable release. It accepts only the newest stable GitHub
release, or newest candidate before stable.

For a current-release documentation error, create a task branch from its tag and change only `docs/`
and the embedded TypeScript example modules allowed by
[`scripts/documentation-scope.mjs`](./scripts/documentation-scope.mjs). The allowlist covers the
introductory, module, recipe and migration snippets; it excludes example runners, the distributed
`examples/release-check.mjs`, production source, manifests and publication code. New snippet sources
need a separately reviewed policy update on main, with their execution path checked. Deliver the
correction through a PR into a protected `site-VERSION` branch rooted at the tag. Keep the same
package version, preserve the correction on main as appropriate, then dispatch `pages.yml` with that
release tag and the full correction commit in `correction`. The main-branch policy verifies tag
ancestry and both sides of renames before the workflow checks out the correction. Reconciliation
uses the same path classifier; published package and release-asset bytes remain unchanged. Build and
execute the examples against the unchanged release source before deployment. Record the deployed
commit without moving the software tag. Use the same procedure for another correction; the next
release deploys its own docs.

## Check the published state

The last step of a release, once its site has deployed, compares every published surface with this
repository and with each other. From a checkout of `main` at the release, with `gh` signed in:

```sh
npm run check-live
```

It changes nothing. It downloads the GitHub package and release checker, requiring exactly one
correct checksum entry for each and no other rows. It also compares the release's manifest identity,
npm `latest`, the deployed site's `library-version` and `documentation-commit`, the release's tag
target, GitHub's labels against `.github/labels.json`, the repository description and homepage
against `package.json` and the README, and whether each `currently …` test links an open issue.

Registry reconciliation compares npm's reported SRI integrity with the downloaded GitHub tarball.
The fresh registry-consumer step separately downloads and verifies the npm package, including its
signatures and provenance.

Each line starts with what it found:

- `ok`: the surfaces agree.
- `PENDING`: not yet published. A surface is behind the newest version, which is normal part-way
  through a release. Finish the step it names. The exit status is 2 if nothing is worse.
- `DIFFERS`: two surfaces disagree, or a surface is ahead of the newest version. Follow the line's
  advice, and [recovery](#partial-failure-and-recovery) for a published surface. The exit status
  is 1.
- `UNREAD`: a surface could not be read, so nothing is known about it. The exit status is 1.

A release is complete when the command exits with status 0. Pages can take a few minutes to serve a
new deployment, so rerun it before investigating a site that is one version behind. Maintenance can
run it at any time.

## Partial failure and recovery

- A preparation failure publishes nothing. Preserve failed logs, fix the cause, and qualify anew.
- A draft GitHub release can be completed at the verified target. If publication succeeded, do not
  rerun creation or replace bytes. Download and verify the existing assets.
- If npm succeeded but verification failed, dispatch **Verify existing npm publication**
  (`verify-publication.yml`) on `main`, supplying the original successful `qualification_run` and
  full `source_commit`. For example, the first stable release can be verified with:

  ```sh
  gh workflow run verify-publication.yml --ref main \
    -f qualification_run=41742659434 \
    -f source_commit=506562e81589bb6624963bb08d95a19207021455
  ```

  This read-only workflow checks that the commit belongs to main's history, validates the original
  qualification producer, downloads its exact Linux artifact, checks identity and checksums, then
  verifies registry integrity and provenance. It supports an older qualified commit after main has
  advanced. It contains no publication step or write/OIDC permission. Expired qualification
  artifacts make this path fail; do not substitute rebuilt bytes. Locally, verify the retained
  qualified artifact with `node scripts/verify-registry.mjs artifacts/VERSION/manifest.json`; set
  `GITHUB_ACTIONS=true` and `GITHUB_REPOSITORY` to require provenance too. Complete fresh-consumer
  and `npm audit signatures` checks separately. Never rerun the publish job for an existing version.
  If npm's `latest` does not point to the intended stable version, [correct it
  first](#correct-npm-latest-after-upload). Then dispatch `pages.yml` by hand. Only a publish run
  whose verification passes deploys automatically.
- If published bytes are wrong, release a new version. Never replace published bytes, move the
  GitHub release tag, or move npm's `latest` backwards.
- A Pages failure does not invalidate the package. Fix/retry the verified release or a scoped docs
  correction, then run `npm run check-live`. Keep the prior deployment until success.

### Correct npm latest after upload

- If the stable upload succeeded but npm's `latest` points elsewhere, verify the uploaded version
  with the read-only workflow above and confirm it is still the intended latest stable release. Only
  the owner can correct the tag, using the owner's npm account:

  ```sh
  npm dist-tag add viell-effect-schema-http@VERSION latest
  ```

  Replace `VERSION` with that verified stable version. Confirm `latest` with
  `npm dist-tag ls viell-effect-schema-http` before dispatching `pages.yml`.

## Release goal and human checkpoint

The agreed goal of the first stable release, `0.1.0`, covers the finite-body API, ESM, Node.js 24 on
Windows and Linux, and Chromium Fetch with Effect 4. The [release
tracker](https://github.com/viell-dev/slop-effect-schema-http/issues/2) records that goal and its
qualification. [Before a release](./CONTRIBUTING.md#before-a-release) defines the human release
checkpoint and links the decision that sets its scope.
