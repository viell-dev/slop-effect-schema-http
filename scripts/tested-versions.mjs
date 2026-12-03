import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

// Compare the tested versions the documents state with the files that set them.
//
// Those statements record what a release was qualified on, so release preparation compares them,
// not every pull request: a routine dependency update merges without a release and cannot edit
// prose. Between releases the documents keep describing the last qualification.

const matrixFile = "docs/limits.md";
const matrixHeading = "### Tested configurations";
const matrixLink = "./docs/limits.md#tested-configurations";
const guideSections = {
  "CONTRIBUTING.md": "## Before a release",
  "RELEASING.md": "## Prepare a candidate",
};

const sectionOf = (text, heading) => {
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `Missing the section "${heading}"`);
  const sameOrHigher = new RegExp(`^#{1,${heading.indexOf(" ")}} `);
  const end = lines.findIndex(
    (line, index) => index > start && sameOrHigher.test(line),
  );
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
};

/** The qualification statements and allowed tool versions for the checkout at `root`. */
export function testedStatements(root = ".") {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const workflow = (name) => read(`.github/workflows/${name}`);
  const manifest = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const prepare = read("scripts/prepare-release.mjs");
  const preparedWith = (option) =>
    new RegExp(`"--${option}",\\s*"([^"]+)"`).exec(prepare)?.[1];
  const nodeVersion = read(".nvmrc").trim();
  const newestNodes = new Set(
    ["ci.yml", "release.yml"].flatMap((name) =>
      Array.from(
        workflow(name).matchAll(/node-version: "(\d+)"/g),
        (match) => match[1],
      ),
    ),
  );
  assert.equal(
    newestNodes.size,
    1,
    "CI and release qualification must test the same newest Node.js major",
  );
  const [newestNode] = newestNodes;
  const effectFloor = preparedWith("effect");
  const consumerCompiler = preparedWith("typescript");
  assert.equal(
    manifest.peerDependencies.effect,
    `^${effectFloor}`,
    "Release preparation must test the floor of the Effect peer range",
  );
  const effect = lock.packages["node_modules/effect"].version;
  const compiler = lock.packages["node_modules/typescript"].version;

  // The pin is on the suite's own branch, which a shallow checkout does not have.
  const suiteCommit = /ref: ([0-9a-f]{40})/.exec(workflow("release.yml"))?.[1];
  assert.ok(suiteCommit, "Missing the hostile suite's pin in release.yml");
  let playwright;
  if (
    spawnSync("git", ["cat-file", "-e", `${suiteCommit}^{commit}`], {
      cwd: root,
    }).status === 0
  ) {
    const suite = JSON.parse(
      execFileSync("git", ["show", `${suiteCommit}:package-lock.json`], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
    playwright = suite.packages["node_modules/playwright"].version;
  }
  const testedNode = `Node.js ${nodeVersion} and the newest Node.js ${newestNode}`;
  const testedEffect = `Effect ${effectFloor} and ${effect}`;
  return {
    suiteCommit,
    supportStatements: [
      `Node.js ${nodeVersion.split(".")[0]} or ${newestNode} on Windows or Linux`,
      `\`${manifest.engines.node}\``,
    ],
    matrixStatements: [
      `**Release ${manifest.version}.**`,
      testedNode,
      testedEffect,
      `strict TypeScript consumers using ${compiler} and ${consumerCompiler}`,
      ...(playwright ? [`Playwright ${playwright}`] : []),
    ],
    versions: {
      "Node.js": [nodeVersion],
      Effect: [effectFloor, effect],
      TypeScript: [compiler, consumerCompiler],
      Playwright: playwright ? [playwright] : undefined,
    },
  };
}

/** Throw if the release matrix disagrees with the checkout or a guide omits its link. */
export function checkTestedVersions(root = ".", note = console.log) {
  const { matrixStatements, supportStatements, suiteCommit, versions } =
    testedStatements(root);
  if (!versions.Playwright) {
    const prefix = process.env.GITHUB_ACTIONS === "true" ? "::notice::" : "";
    note(
      `${prefix}Skipped the Playwright version: the hostile suite commit ${suiteCommit} is not in this checkout.`,
    );
  }
  const limits = readFileSync(join(root, matrixFile), "utf8");
  const support = sectionOf(limits, "## Compatibility and scope").replace(
    /\s+/g,
    " ",
  );
  const matrix = sectionOf(limits, matrixHeading).replace(/\s+/g, " ");
  for (const [section, statements] of [
    [support, supportStatements],
    [matrix, matrixStatements],
  ]) {
    for (const phrase of statements) {
      assert.ok(
        section.includes(phrase),
        `Update the tested versions in ${matrixFile}: expected "${phrase}"`,
      );
    }
  }
  for (const [, tool, ...stated] of matrix.matchAll(
    /\b(Node\.js|Effect|TypeScript|Playwright) (\d+\.\d+\.\d+)(?: and (\d+\.\d+\.\d+))?/g,
  )) {
    for (const version of stated.filter(Boolean)) {
      assert.ok(
        versions[tool]?.includes(version) ?? true,
        `${matrixFile} states ${tool} ${version}, which is not a tested version`,
      );
    }
  }
  for (const [file, heading] of Object.entries(guideSections)) {
    const guide = readFileSync(join(root, file), "utf8");
    assert.ok(
      sectionOf(guide, heading).includes(`](${matrixLink})`),
      `Link to the qualification matrix in ${file}`,
    );
    assert.ok(
      !guide.split("\n").includes(matrixHeading),
      `Keep the qualification matrix in ${matrixFile} and link to it from ${file}`,
    );
  }
}
