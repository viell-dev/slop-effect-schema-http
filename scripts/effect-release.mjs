import console from "node:console";
import { execFileSync } from "node:child_process";
import process from "node:process";
import semver from "semver";
import manifest from "../package.json" with { type: "json" };
import { gh, startedDirectly } from "./check-live.mjs";

// Track the newest supported Effect release and assess unsupported major versions separately.
// Run with --dry-run to print the plan without changing GitHub issues.

/** The branches that develop or test against Effect, each with its own lockfile. */
export const branches = ["main", "hostile-servers-test", "warded-test"];

const ownership = "<!-- effect-release-check: ";
const adoptionMarker = `${ownership}adoption -->`;
const owns = (issue, marker) =>
  issue.user?.login === "github-actions[bot]" &&
  issue.user.type === "Bot" &&
  issue.body?.split(/\r?\n/).includes(marker);

/** The Effect version a parsed package-lock.json installs. */
export function lockedEffect(lock, branch) {
  const version = lock?.packages?.["node_modules/effect"]?.version;
  if (typeof version !== "string")
    throw new Error(`${branch}'s package-lock.json locks no effect package`);
  return version;
}

/** The issue text for the adoption target, given the branches that lock an older version. */
export function issueBody(repository, target, behind) {
  const guide = `https://github.com/${repository}/blob/main/CONTRIBUTING.md#effect-updates`;
  return [
    `Effect ${target} is the newest stable release in the declared peer range. These branches still lock an older Effect:`,
    "",
    ...behind.map(([branch, version]) => `- \`${branch}\`: ${version}`),
    "",
    `[Effect updates](${guide}) in CONTRIBUTING adopts each compatible Effect release as soon as it is published: one pull request per branch, with the checks and evidence it lists.`,
    "",
    "The Effect release check updates this issue for newer supported releases and closes it when every branch has caught up.",
    "",
    adoptionMarker,
  ].join("\n");
}

function planIssue(current, title, body) {
  if (!current) return { action: "create", title, body };
  if (current.title === title && current.body === body) return null;
  return { action: "update", number: current.number, title, body };
}

function adoptionPlan(repository, target, locked, issues) {
  if (target === null) return null;
  const behind = Object.entries(locked).filter(([, version]) =>
    semver.lt(version, target),
  );
  const ours = issues.filter(
    (issue) => issue.state === "open" && owns(issue, adoptionMarker),
  );
  if (behind.length === 0)
    return ours.length === 0
      ? null
      : {
          action: "close",
          numbers: ours.map((issue) => issue.number),
          version: target,
        };

  return planIssue(
    ours[0],
    `Adopt Effect ${target}`,
    issueBody(repository, target, behind),
  );
}

function assessmentPlan(latest, peerRange, issues) {
  if (semver.prerelease(latest) || semver.satisfies(latest, peerRange))
    return null;

  const major = semver.major(latest);
  const marker = `${ownership}compatibility ${major} -->`;
  const matching = issues.filter((issue) => owns(issue, marker));
  if (matching.some((issue) => issue.state === "closed")) return null;

  return planIssue(
    matching[0],
    `Assess compatibility with Effect ${major}`,
    [
      `Effect ${latest} is npm's \`latest\` release and falls outside the library's declared peer range (\`${peerRange}\`).`,
      "",
      `Review the upstream changes and assess the Effect ${major}.x line before deciding whether to expand the peer range. Record the decision here and close the assessment when it is complete.`,
      "",
      marker,
    ].join("\n"),
  );
}

/** Plan adoption of the newest supported stable release and any separate major assessment. */
export function plan({ repository, latest, versions, locked, issues }) {
  const peerRange = manifest.peerDependencies.effect;
  if (!semver.valid(latest) || !semver.validRange(peerRange))
    throw new Error(
      `Cannot compare Effect ${latest} with peer range ${peerRange}`,
    );

  const stable = versions.filter((version) => !semver.prerelease(version));
  const target = semver.maxSatisfying(stable, peerRange);
  return [
    adoptionPlan(repository, target, locked, issues),
    assessmentPlan(latest, peerRange, issues),
  ].filter(Boolean);
}

/** The latest dist-tag and available version keys from npm's abbreviated package metadata. */
export async function effectReleases(fetch) {
  const response = await fetch("https://registry.npmjs.org/effect", {
    headers: { Accept: "application/vnd.npm.install-v1+json" },
    signal: globalThis.AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(
      `npm answered ${response.status} for Effect package metadata`,
    );
  const metadata = await response.json();
  const latest = metadata?.["dist-tags"]?.latest;
  const versions = metadata?.versions;
  if (
    !semver.valid(latest) ||
    !versions ||
    typeof versions !== "object" ||
    !Object.hasOwn(versions, latest)
  )
    throw new Error(
      "npm's Effect package metadata lacks a valid latest release",
    );
  return { latest, versions: Object.keys(versions) };
}

if (startedDirectly(import.meta.url)) {
  const repository =
    process.env.GITHUB_REPOSITORY ?? "viell-dev/slop-effect-schema-http";
  const dryRun = process.argv.includes("--dry-run");
  const releases = await effectReleases(globalThis.fetch);
  const locked = Object.fromEntries(
    branches.map((branch) => [
      branch,
      lockedEffect(
        gh(
          "-H",
          "Accept: application/vnd.github.raw+json",
          `repos/${repository}/contents/package-lock.json?ref=${branch}`,
        ),
        branch,
      ),
    ]),
  );
  const issues = gh(
    "--paginate",
    "--slurp",
    `repos/${repository}/issues?creator=github-actions%5Bbot%5D&state=all&per_page=100`,
  )
    .flat()
    .filter((issue) => issue.pull_request === undefined);
  const actions = plan({ repository, ...releases, locked, issues });
  console.log(
    JSON.stringify(
      { latest: releases.latest, locked, plan: actions },
      undefined,
      2,
    ),
  );

  const write = (...parameters) => {
    if (!dryRun)
      execFileSync("gh", ["api", ...parameters], {
        stdio: ["ignore", "ignore", "inherit"],
      });
  };
  for (const next of actions) {
    if (next.action === "create")
      write(
        "-X",
        "POST",
        `repos/${repository}/issues`,
        "-f",
        `title=${next.title}`,
        "-f",
        `body=${next.body}`,
        "-f",
        "labels[]=Type: Maintenance",
      );
    if (next.action === "update")
      write(
        "-X",
        "PATCH",
        `repos/${repository}/issues/${next.number}`,
        "-f",
        `title=${next.title}`,
        "-f",
        `body=${next.body}`,
      );
    if (next.action === "close")
      for (const number of next.numbers) {
        write(
          "-X",
          "POST",
          `repos/${repository}/issues/${number}/comments`,
          "-f",
          `body=Every branch now locks Effect ${next.version} or newer.`,
        );
        write(
          "-X",
          "PATCH",
          `repos/${repository}/issues/${number}`,
          "-f",
          "state=closed",
          "-f",
          "state_reason=completed",
        );
      }
  }
}
