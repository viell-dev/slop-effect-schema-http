import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import semver from "semver";
import { commitOfTag, gh, startedDirectly } from "./check-live.mjs";

async function npmLatest(name, fetch) {
  const response = await fetch(
    `https://registry.npmjs.org/-/package/${encodeURIComponent(name)}/dist-tags`,
    { cache: "no-store", signal: globalThis.AbortSignal.timeout(10_000) },
  );
  assert.ok(
    response.ok,
    `npm answered HTTP ${response.status} for ${name} dist-tags`,
  );
  const { latest } = await response.json();
  assert.ok(
    semver.valid(latest),
    `npm dist-tags have no valid latest version for ${name}`,
  );
  return latest;
}

/** Check the release and tag before the upload, and enforce stable version order. */
export async function checkBeforeUpload(
  { name, version, sourceCommit },
  { repository, github = gh, fetch = globalThis.fetch },
) {
  assert.ok(repository, "Missing GitHub repository");
  const release = github(`repos/${repository}/releases/tags/${version}`);
  assert.ok(
    release?.tag_name === version && release.draft === false,
    `Publish the GitHub release for ${version} before uploading to npm`,
  );
  assert.equal(
    commitOfTag(github, repository, version),
    sourceCommit,
    `GitHub tag ${version} must point to the qualified commit ${sourceCommit}`,
  );
  if (semver.prerelease(version)) return;

  const latest = await npmLatest(name, fetch);
  assert.ok(
    semver.gt(version, latest),
    `Stable version ${version} must be newer than npm latest (${latest})`,
  );
}

/** The upload has happened. Check that the stable dist-tag actually advanced. */
export async function checkAfterUpload(
  { name, version },
  fetch = globalThis.fetch,
) {
  if (semver.prerelease(version)) return;

  const latest = await npmLatest(name, fetch);
  assert.equal(
    latest,
    version,
    `npm latest is ${latest} after uploading ${version}. See RELEASING.md#correct-npm-latest-after-upload for recovery without republishing.`,
  );
}

if (startedDirectly(import.meta.url)) {
  const [, , phase, file] = process.argv;
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  if (phase === "before") {
    await checkBeforeUpload(manifest, {
      repository: process.env.GITHUB_REPOSITORY,
    });
  } else {
    assert.equal(phase, "after", "Expected before or after");
    await checkAfterUpload(manifest);
  }
}
