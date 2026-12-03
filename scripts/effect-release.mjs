import console from "node:console";
import { execFileSync } from "node:child_process";
import process from "node:process";
import { compareVersions, gh, startedDirectly } from "./check-live.mjs";

// Keep one issue open while a branch locks an older Effect than npm's latest, so that a release is
// adopted when it is published instead of waiting for Dependabot's monthly batch. CONTRIBUTING's
// "Effect updates" says how an agent adopts it. This script changes no branch.
//
// The issue is retitled when a newer release appears, and closed once every branch locks the
// release. Run with --dry-run to print the plan without changing anything.

/** The branches that develop or test against Effect, each with its own lockfile. */
export const branches = ["main", "hostile-servers-test", "warded-test"];

const titlePrefix = "Adopt Effect ";

/** The Effect version a parsed package-lock.json installs. */
export function lockedEffect(lock, branch) {
  const version = lock?.packages?.["node_modules/effect"]?.version;
  if (typeof version !== "string")
    throw new Error(`${branch}'s package-lock.json locks no effect package`);
  return version;
}

/** The issue text for `latest`, given the branches that lock an older version. */
export function issueBody(repository, latest, behind) {
  const guide = `https://github.com/${repository}/blob/main/CONTRIBUTING.md#effect-updates`;
  return [
    `Effect ${latest} is npm's \`latest\` release. These branches still lock an older Effect:`,
    "",
    ...behind.map(([branch, version]) => `- \`${branch}\`: ${version}`),
    "",
    `[Effect updates](${guide}) in CONTRIBUTING adopts each Effect release as soon as it is published: one pull request per branch, with the checks and evidence it lists.`,
    "",
    "The scheduled Effect release check opened this issue. It updates the issue when another release appears and closes it once every branch locks the release.",
  ].join("\n");
}

/**
 * What to do for npm's `latest`, given each branch's locked version and the open issues titled
 * "Adopt Effect …": nothing, create an issue, update the first open one, or close them all.
 */
export function plan({ repository, latest, locked, open }) {
  const behind = Object.entries(locked).filter(
    ([, version]) => compareVersions(version, latest) < 0,
  );
  const ours = open.filter((issue) => issue.title.startsWith(titlePrefix));
  if (behind.length === 0)
    return ours.length === 0
      ? { action: "none" }
      : { action: "close", numbers: ours.map((issue) => issue.number) };
  const title = `${titlePrefix}${latest}`;
  const body = issueBody(repository, latest, behind);
  const [current] = ours;
  if (current === undefined) return { action: "create", title, body };
  if (current.title === title && current.body === body)
    return { action: "none" };
  return { action: "update", number: current.number, title, body };
}

/** npm's `latest` Effect version. */
export async function latestEffect(fetch) {
  const response = await fetch("https://registry.npmjs.org/effect/latest");
  if (!response.ok)
    throw new Error(`npm answered ${response.status} for effect@latest`);
  const { version } = await response.json();
  if (typeof version !== "string")
    throw new Error("npm's effect@latest has no version");
  return version;
}

if (startedDirectly(import.meta.url)) {
  const repository =
    process.env.GITHUB_REPOSITORY ?? "viell-dev/slop-effect-schema-http";
  const dryRun = process.argv.includes("--dry-run");
  const latest = await latestEffect(globalThis.fetch);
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
  const open = gh(
    "--paginate",
    "--slurp",
    `repos/${repository}/issues?state=open&per_page=100`,
  )
    .flat()
    .filter((issue) => issue.pull_request === undefined);
  const next = plan({ repository, latest, locked, open });
  console.log(JSON.stringify({ latest, locked, plan: next }, undefined, 2));

  const write = (...parameters) => {
    if (!dryRun)
      execFileSync("gh", ["api", ...parameters], {
        stdio: ["ignore", "ignore", "inherit"],
      });
  };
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
        `body=Every branch now locks Effect ${latest}, npm's \`latest\` release.`,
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
