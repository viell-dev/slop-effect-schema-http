import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { githubWith } from "./check-live.mjs";
import {
  assertDocumentationPaths,
  verifyDocumentationCorrection,
} from "./documentation-scope.mjs";
import { checkAuditReport } from "./release-audit.mjs";
import {
  selectPublishedRelease,
  verifiedStep,
  withRetries,
} from "./select-published-release.mjs";
import { checkTestedVersions, testedStatements } from "./tested-versions.mjs";

const temporaryRoot = realpathSync(tmpdir());
const temporary = mkdtempSync(join(temporaryRoot, "schema-http-release-gate-"));
const script = fileURLToPath(
  new URL("./check-qualification.mjs", import.meta.url),
);
const qualified = {
  id: 123,
  repository: { full_name: "example/library" },
  path: ".github/workflows/release.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  head_sha: "a".repeat(40),
  status: "completed",
  conclusion: "success",
};

const picomatchAdvisory = {
  name: "picomatch",
  dependency: "picomatch",
  url: "https://github.com/advisories/GHSA-fc5q-39xc-vjpf",
  severity: "high",
  range: "<=4.0.7",
};
const picomatchFinding = {
  name: "picomatch",
  severity: "high",
  via: [picomatchAdvisory],
  fixAvailable: { name: "vitest", version: "3.1.4", isSemVerMajor: true },
};
const vitestFinding = {
  ...picomatchFinding,
  name: "vitest",
  via: ["picomatch"],
};

/** What an allowance for that advisory looks like. The advisory itself was withdrawn. */
const allowed = [
  {
    id: "GHSA-fc5q-39xc-vjpf",
    package: "picomatch",
    range: "<=4.0.7",
    reason: "Development tooling only. No patched release exists.",
    issue: "https://github.com/example/library/issues/1",
    removal: "Adopt a patched picomatch and remove this allowance.",
  },
];

function auditResult(...findings) {
  return {
    status: findings.length ? 1 : 0,
    stdout: JSON.stringify({
      auditReportVersion: 2,
      vulnerabilities: Object.fromEntries(
        findings.map((finding) => [finding.name, finding]),
      ),
      metadata: {
        vulnerabilities: {
          info: 0,
          low: 0,
          moderate: 0,
          high: findings.length,
          critical: 0,
          total: findings.length,
        },
      },
    }),
  };
}

test("the release audit refuses a production finding even when it is allowed in development", () => {
  assert.match(checkAuditReport(auditResult(), "Production"), /0 findings/);
  assert.throws(
    () =>
      checkAuditReport(
        auditResult(picomatchFinding, vitestFinding),
        "Production",
        allowed,
      ),
    /Production dependency audit refused:\nGHSA-fc5q-39xc-vjpf picomatch.*picomatch, vitest.*\nUpdate/,
  );
});

test("the release audit refuses an unlisted advisory on an otherwise allowed package", () => {
  const unlistedAdvisory = {
    ...picomatchAdvisory,
    url: "https://github.com/advisories/GHSA-xxxx-xxxx-xxxx",
    severity: "moderate",
  };
  assert.throws(
    () =>
      checkAuditReport(
        auditResult(
          { ...picomatchFinding, via: [picomatchAdvisory, unlistedAdvisory] },
          vitestFinding,
        ),
        "Full",
        allowed,
      ),
    /Full dependency audit refused:\nGHSA-xxxx-xxxx-xxxx picomatch.*moderate.*picomatch, vitest.*Update/,
  );
});

test("the release audit permits the named dev advisory and all its transitive findings", () => {
  const cycle = { ...vitestFinding, name: "test-runner", via: ["vitest"] };
  const vitest = { ...vitestFinding, via: ["picomatch", "test-runner"] };
  const report = auditResult(picomatchFinding, vitest, cycle);
  assert.match(
    checkAuditReport(report, "Full", allowed),
    /3 package findings, 1 advisory allowed/,
  );
  assert.throws(
    () => checkAuditReport(report, "Full", []),
    /GHSA-fc5q-39xc-vjpf/,
  );
});

test("the release audit refuses a stale allowance when its advisory disappears or changes range", () => {
  const changed = {
    ...picomatchFinding,
    via: [{ ...picomatchAdvisory, range: "<=4.0.8" }],
  };
  for (const report of [auditResult(), auditResult(changed)])
    assert.throws(
      () => checkAuditReport(report, "Full", allowed),
      /Stale allowance for GHSA-fc5q-39xc-vjpf picomatch.*Adopt any available fix and remove/,
    );
});

test("the release audit refuses an allowance once npm reports a compatible fix", () => {
  for (const fixAvailable of [
    true,
    { name: "vitest", version: "5.1.1", isSemVerMajor: false },
  ]) {
    assert.throws(
      () =>
        checkAuditReport(
          auditResult(picomatchFinding, { ...vitestFinding, fixAvailable }),
          "Full",
          allowed,
        ),
      /GHSA-fc5q-39xc-vjpf picomatch.*compatible fix.*remove this allowance/,
    );
  }
});

test("the release audit refuses malformed or unsuccessful npm output", () => {
  for (const report of [
    { status: 1, stdout: "not JSON" },
    { status: 1, stdout: '{"error":{"code":"EAUDITNOLOCK"}}' },
    { status: 1, stdout: auditResult().stdout },
    auditResult(vitestFinding),
    auditResult({ ...vitestFinding, via: ["vitest"] }),
  ])
    assert.throws(
      () => checkAuditReport(report, "Full"),
      /Full npm audit returned malformed or unsuccessful output.*rerun/,
    );
});

test("only the successful exact-commit qualification producer admits publication", (t) => {
  t.after(() => {
    assert.equal(dirname(temporary), temporaryRoot);
    assert.equal(resolve(realpathSync(temporary)), resolve(temporary));
    rmSync(temporary, { recursive: true });
  });
  const file = join(temporary, "run.json");
  const check = (run) => {
    writeFileSync(file, JSON.stringify(run));
    return spawnSync(process.execPath, [script, file], {
      encoding: "utf8",
      env: {
        ...process.env,
        QUALIFICATION_RUN: "123",
        GITHUB_REPOSITORY: "example/library",
        GITHUB_SHA: "a".repeat(40),
      },
    });
  };
  const valid = check(qualified);
  assert.equal(valid.status, 0, valid.stderr);
  for (const change of [
    { id: 124 },
    { repository: { full_name: "fork/library" } },
    { path: ".github/workflows/ci.yml" },
    { event: "pull_request" },
    { head_branch: "task-branch" },
    { head_sha: "b".repeat(40) },
    { status: "in_progress" },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { conclusion: "skipped" },
  ]) {
    const rejected = check({ ...qualified, ...change });
    assert.equal(rejected.status, 1, JSON.stringify(change));
    assert.match(rejected.stderr, /AssertionError/);
  }
});

const publication = {
  id: 456,
  repository: { full_name: "example/library" },
  path: ".github/workflows/publish.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  head_sha: "a".repeat(40),
  status: "completed",
  conclusion: "success",
};
function select({
  run,
  conclusion = "success",
  version = "1.2.3",
  tag = { type: "commit", sha: "a".repeat(40) },
  annotation,
}) {
  const base = "repos/example/library";
  const responses = {
    [`${base}/actions/runs/456`]: { ...publication, ...run },
    [`${base}/actions/runs/456/jobs`]: {
      jobs: [
        {
          name: "publish",
          steps: [{ name: verifiedStep, conclusion }],
        },
      ],
    },
    [`${base}/contents/package.json?ref=${"a".repeat(40)}`]: {
      content: Buffer.from(JSON.stringify({ version })).toString("base64"),
    },
    ...(tag && { [`${base}/git/ref/tags/${version}`]: { object: tag } }),
    ...(annotation && { [`${base}/git/tags/${tag.sha}`]: annotation }),
  };
  return selectPublishedRelease({
    run: 456,
    repository: "example/library",
    github: githubWith(([path]) => {
      if (path in responses) return JSON.stringify(responses[path]);
      // What gh does with a failed request: it exits with the status on stderr.
      throw Object.assign(new Error(`Command failed: gh api ${path}`), {
        stderr: path.includes("/commits/tags/")
          ? "gh: No commit found for SHA: tags/9.9.9 (HTTP 422)\n"
          : "gh: Not Found (HTTP 404)\n",
      });
    }),
  });
}

test("the site follows a verified stable publication and nothing else", () => {
  assert.deepEqual(select({}), { tag: "1.2.3" });
  // A dry run succeeds with this step skipped, and only the step tells it from a real publication.
  assert.match(select({ conclusion: "skipped" }).reason, /published nothing/);
  assert.match(select({ version: "1.3.0-rc.1" }).reason, /is a prerelease/);
  for (const run of [
    { repository: { full_name: "fork/library" } },
    { path: ".github/workflows/ci.yml" },
    { event: "push" },
    { head_branch: "task-branch" },
    { status: "in_progress" },
    { conclusion: "failure" },
  ]) {
    assert.throws(
      () => select({ run }),
      /AssertionError|Expected/,
      JSON.stringify(run),
    );
  }
});

test("a verified publication that cannot be matched to its release fails loudly", () => {
  assert.throws(
    () => select({ tag: null }),
    /its tag does not exist.*dispatch this workflow/,
  );
  assert.throws(
    () => select({ tag: { type: "commit", sha: "b".repeat(40) } }),
    /not the commit npm published/,
  );
});

test("an annotated tag is followed to the commit npm published", () => {
  const tag = { type: "tag", sha: "c".repeat(40) };
  assert.deepEqual(
    select({
      tag,
      annotation: { object: { type: "commit", sha: "a".repeat(40) } },
    }),
    { tag: "1.2.3" },
  );
  assert.throws(
    () =>
      select({
        tag,
        annotation: { object: { type: "commit", sha: "b".repeat(40) } },
      }),
    /not the commit npm published/,
  );
});

test("a renamed verification step fails instead of silently leaving the site stale", () => {
  const base = "repos/example/library/actions/runs/456";
  assert.throws(
    () =>
      selectPublishedRelease({
        run: 456,
        repository: "example/library",
        github: (path) =>
          path === base
            ? publication
            : { jobs: [{ name: "publish", steps: [{ name: "Renamed" }] }] },
      }),
    /lists no "Verify the published package" step/,
  );
});

// What gh leaves on stderr when GitHub answers with a server error.
const serverError = () =>
  Object.assign(new Error("Command failed: gh api"), {
    stderr: "gh: Server Error (HTTP 502)\n",
  });

test("#466 a server error or an answer without the step is read again", async () => {
  const base = "repos/example/library/actions/runs/456";
  const answers = [
    serverError,
    () => ({ jobs: [{ name: "publish", steps: [] }] }),
    () => ({
      jobs: [
        {
          name: "publish",
          steps: [{ name: verifiedStep, conclusion: "skipped" }],
        },
      ],
    }),
  ];
  const waits = [];
  const logged = [];
  const result = await withRetries(
    () =>
      selectPublishedRelease({
        run: 456,
        repository: "example/library",
        github: (path) => {
          if (path === base) return publication;
          const answer = answers.shift()();
          if (answer instanceof Error) throw answer;
          return answer;
        },
      }),
    { sleep: async (ms) => waits.push(ms), log: (line) => logged.push(line) },
  );
  assert.match(result.reason, /published nothing/);
  assert.deepEqual(waits, [20_000, 20_000]);
  assert.equal(logged.length, 2);
  assert.match(logged[0], /Attempt 1 of 4 failed.*Command failed/);
  assert.match(logged[1], /Attempt 2 of 4 failed.*lists no/);
});

test("#466 other failures are not read again, and the last transient one is thrown", async () => {
  let calls = 0;
  const waits = [];
  const options = { sleep: async (ms) => waits.push(ms), log: () => {} };
  await assert.rejects(
    withRetries(() => {
      calls++;
      return select({ tag: null });
    }, options),
    /its tag does not exist/,
  );
  assert.deepEqual([calls, waits.length], [1, 0]);
  await assert.rejects(
    withRetries(() => {
      calls++;
      throw serverError();
    }, options),
    (error) => /HTTP 502/.test(error.stderr),
  );
  assert.deepEqual([calls, waits.length], [5, 3]);
});

const workflowFile = (name) =>
  readFileSync(
    new URL(`../.github/workflows/${name}`, import.meta.url),
    "utf8",
  );
const permissionsOf = (workflow) =>
  Array.from(
    workflow.matchAll(/^ +([a-z-]+): (read|write)$/gm),
    ([, scope, access]) => `${scope}: ${access}`,
  );

test("publication hands over to the documentation workflow", () => {
  const publish = workflowFile("publish.yml");
  const pages = workflowFile("pages.yml");
  const name = /^name: (.+)$/m.exec(publish)[1];
  assert.ok(
    pages.includes(
      `workflow_run:\n    workflows: [${name}]\n    types: [completed]\n    branches: [main]\n`,
    ),
    "pages.yml must follow publish.yml by its workflow name, on main",
  );
  assert.match(pages, /workflow_dispatch:\n {4}inputs:\n {6}tag:/);
  assert.match(pages, /correction:/);
  assert.match(pages, /node scripts\/select-published-release\.mjs/);
  assert.match(
    pages,
    /needs: resolve\n {4}if: needs\.resolve\.outputs\.tag != ''/,
  );
  assert.match(pages, /deploy:\n {4}needs: build/);
  assert.ok(
    publish.includes(
      `- name: ${verifiedStep}\n        if: \${{ inputs.publish }}\n`,
    ),
    "The step pages.yml reads must run only for a real publication",
  );
  assert.match(
    publish,
    new RegExp(
      `- name: Publish to npm[^]*npm publish "\\./\\$TARBALL" --ignore-scripts[^]*- name: ${verifiedStep}`,
    ),
    "Verification must follow the upload",
  );
});

test("publication checks advancement around the real upload", () => {
  const publish = workflowFile("publish.yml");
  assert.match(
    publish,
    /- name: Check GitHub release and npm version order\s+if: \$\{\{ inputs\.publish \}\}[^]*node scripts\/check-publication\.mjs before [^]*- name: Publish to npm[^]*npm publish "\.\/\$TARBALL" --ignore-scripts/,
  );
  assert.match(
    publish,
    /- name: Verify the published package[^]*node scripts\/verify-registry\.mjs "\$MANIFEST"\s+node scripts\/check-publication\.mjs after "\$MANIFEST"/,
  );
});

test("the handover gives neither workflow a new write permission", () => {
  assert.deepEqual(permissionsOf(workflowFile("pages.yml")), [
    "contents: read",
    "contents: read",
    "actions: read",
    "pages: write",
    "id-token: write",
  ]);
  assert.deepEqual(permissionsOf(workflowFile("publish.yml")), [
    "contents: read",
    "actions: read",
    "contents: read",
    "actions: read",
    "id-token: write",
  ]);
  assert.doesNotMatch(workflowFile("publish.yml"), /gh workflow run/);
  const pages = workflowFile("pages.yml");
  assert.ok(
    pages.indexOf("pages: write") > pages.indexOf("  deploy:"),
    "Only the deployment job receives Pages and OIDC permissions",
  );
});

// A checkout with documents that state what its files say, whatever the versions are today, so
// that a dependency update cannot fail these tests.
function testedFixture(t) {
  const root = mkdtempSync(join(temporaryRoot, "schema-http-tested-versions-"));
  t.after(() => rmSync(root, { recursive: true }));
  for (const path of [
    ".github/workflows/ci.yml",
    ".github/workflows/release.yml",
    ".nvmrc",
    "CHANGELOG.md",
    "package-lock.json",
    "package.json",
    "scripts/prepare-release.mjs",
    "scripts/release-audit.mjs",
    "scripts/tested-versions.mjs",
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(new URL(`../${path}`, import.meta.url), join(root, path));
  }
  mkdirSync(join(root, "docs"));
  const { matrixStatements, supportStatements } = testedStatements(root);
  const writeMatrix = (addition = "") =>
    writeFileSync(
      join(root, "docs/limits.md"),
      `## Compatibility and scope\n\n${supportStatements.join(". ")}.\n\n### Tested configurations\n\n${matrixStatements.join("\n")}\n${addition}`,
    );
  const guideHeadings = {
    "CONTRIBUTING.md": "## Before a release",
    "RELEASING.md": "## Prepare a candidate",
  };
  const writeGuide = (file, body) =>
    writeFileSync(join(root, file), `${guideHeadings[file]}\n\n${body}\n`);
  writeMatrix();
  for (const file of Object.keys(guideHeadings)) {
    writeGuide(
      file,
      "[Qualification matrix](./docs/limits.md#tested-configurations)",
    );
  }
  return { root, writeMatrix, writeGuide };
}

test("release preparation refuses a tested version the documents no longer state", (t) => {
  const { root } = testedFixture(t);
  const tools = mkdtempSync(join(temporaryRoot, "schema-http-fake-npm-"));
  t.after(() => rmSync(tools, { recursive: true }));
  const npm = join(tools, "npm.mjs");
  const calls = join(tools, "calls.txt");
  writeFileSync(
    npm,
    `import fs from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log(process.env.TEST_NPM_VERSION);
  process.exit();
}
fs.appendFileSync(process.env.NPM_CALLS, args.join(" ") + "\\n");
if (args[0] === "audit") {
  const result = ${JSON.stringify(auditResult())};
  process.stdout.write(result.stdout);
  process.exitCode = result.status;
}
`,
  );
  const commit = () => {
    const identity = [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.test",
    ];
    const git = (...args) =>
      execFileSync("git", [...identity, ...args], { cwd: root, stdio: "pipe" });
    git("init", "--quiet");
    git("add", "--all");
    git("commit", "--quiet", "--no-gpg-sign", "--message", "candidate");
  };
  const pinned = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ).packageManager.replace(/^npm@/, "");
  const prepare = (version = pinned) =>
    spawnSync(process.execPath, [join(root, "scripts/prepare-release.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env,
        npm_execpath: npm,
        NPM_CALLS: calls,
        TEST_NPM_VERSION: version,
      },
    });

  commit();
  const agreed = prepare();
  assert.equal(agreed.status, 0, agreed.stderr);
  const commands = readFileSync(calls, "utf8");
  assert.match(commands, /^run check\n/);
  assert.match(
    commands,
    /audit [^\n]+ --omit=dev\naudit [^\n]+ --include=dev\nrun test:package/,
  );

  rmSync(calls);
  const unpinned = prepare("12.2.0");
  assert.equal(unpinned.status, 1);
  assert.match(unpinned.stderr, /requires the npm version pinned/);
  assert.ok(!existsSync(calls), "The npm check precedes all release commands");

  const file = join(root, "package-lock.json");
  const lock = JSON.parse(readFileSync(file, "utf8"));
  lock.packages["node_modules/effect"].version = "999.0.0";
  writeFileSync(file, JSON.stringify(lock));
  commit();
  const stale = prepare();
  assert.equal(stale.status, 1);
  assert.match(
    stale.stderr,
    /Update the tested versions in docs\/limits\.md: expected "Effect [\d.]+ and 999\.0\.0"/,
  );
  assert.ok(!existsSync(calls), "The comparison comes before anything else");
});

test("only the current matrix has to match; a history keeps what it recorded", (t) => {
  const { root, writeMatrix } = testedFixture(t);
  const notes = [];
  const check = () => checkTestedVersions(root, (note) => notes.push(note));
  const recorded = "Qualified on Effect 1.2.3 and TypeScript 1.2.3.\n";
  writeMatrix(`\n## Release history\n\n${recorded}`);
  check();
  assert.match(notes[0], /Skipped the Playwright version/);
  writeMatrix(recorded);
  assert.throws(
    check,
    /docs\/limits\.md states Effect 1\.2\.3, which is not a tested version/,
  );
  writeFileSync(join(root, "docs/limits.md"), "## Compatibility and scope\n");
  assert.throws(check, /Missing the section "### Tested configurations"/);
});

test("release preparation requires guides to link to the single matrix", (t) => {
  const { root, writeGuide } = testedFixture(t);
  const check = () => checkTestedVersions(root, () => {});
  for (const file of ["CONTRIBUTING.md", "RELEASING.md"]) {
    writeGuide(
      file,
      "[Wrong section](./docs/limits.md#compatibility-and-scope)",
    );
    assert.throws(check, {
      message: `Link to the qualification matrix in ${file}`,
    });
    writeGuide(
      file,
      "[Qualification matrix](./docs/limits.md#tested-configurations)\n\n### Tested configurations",
    );
    assert.throws(check, {
      message: `Keep the qualification matrix in docs/limits.md and link to it from ${file}`,
    });
    writeGuide(
      file,
      "[Qualification matrix](./docs/limits.md#tested-configurations)",
    );
  }
  check();
});

test("the matrix must name the candidate version", (t) => {
  const { root } = testedFixture(t);
  const file = join(root, "docs/limits.md");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      /Release \S+\.\*\*/,
      "Release 999.0.0.**",
    ),
  );
  assert.throws(
    () => checkTestedVersions(root, () => {}),
    /Update the tested versions in docs\/limits\.md: expected "\*\*Release /,
  );
});

test("a dependency update cannot fail the ordinary documentation check", () => {
  assert.doesNotMatch(
    readFileSync(new URL("./check-doc-links.mjs", import.meta.url), "utf8"),
    /node_modules\/|tested-versions/,
  );
});

test("qualification has the history the Playwright comparison reads", () => {
  // Without it the comparison would skip, with a note, in the one place it has to run.
  assert.match(
    workflowFile("release.yml"),
    /candidate:(?:(?!\n {2}\w)[^])*?fetch-depth: 0(?:(?!\n {2}\w)[^])*?npm run release:prepare/,
  );
});

test("a release correction permits embedded examples but refuses software and publication changes", () => {
  const root = mkdtempSync(join(temporaryRoot, "schema-http-docs-correction-"));
  const git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const commit = () => {
    git(["add", "."]);
    git([
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "Synthetic correction fixture",
    ]);
    return git(["rev-parse", "HEAD"]).trim();
  };
  try {
    git(["init", "--initial-branch=main"]);
    mkdirSync(join(root, "examples"));
    mkdirSync(join(root, "docs"));
    writeFileSync(
      join(root, "examples/quickstart.ts"),
      "// Original snippet\n",
    );
    writeFileSync(join(root, "docs/guide.md"), "Original prose\n");
    commit();
    git(["tag", "0.15.0"]);
    writeFileSync(
      join(root, "examples/quickstart.ts"),
      "// Corrected snippet\n",
    );
    const correction = commit();
    assert.doesNotThrow(() =>
      verifyDocumentationCorrection("0.15.0", correction, git),
    );
    git(["tag", "0.16.0"]);
    writeFileSync(
      join(root, "examples/migration-0-16.ts"),
      "// Corrected embedded migration\n",
    );
    const migrationCorrection = commit();
    assert.doesNotThrow(() =>
      verifyDocumentationCorrection("0.16.0", migrationCorrection, git),
    );
    git(["tag", "0.17.0"]);
    writeFileSync(
      join(root, "examples/migration-0-17.ts"),
      "// Corrected embedded migration\n",
    );
    const nextMigrationCorrection = commit();
    assert.doesNotThrow(() =>
      verifyDocumentationCorrection("0.17.0", nextMigrationCorrection, git),
    );
    git(["tag", "0.18.0"]);
    writeFileSync(
      join(root, "examples/migration-0-18.ts"),
      "// Corrected embedded migration\n",
    );
    const lastMigrationCorrection = commit();
    assert.doesNotThrow(() =>
      verifyDocumentationCorrection("0.18.0", lastMigrationCorrection, git),
    );
    git(["tag", "0.19.0"]);
    writeFileSync(
      join(root, "examples/migration-0-19.ts"),
      "// Corrected embedded migration\n",
    );
    const previousMigrationCorrection = commit();
    assert.doesNotThrow(() =>
      verifyDocumentationCorrection("0.19.0", previousMigrationCorrection, git),
    );
    git(["tag", "0.20.0"]);
    writeFileSync(
      join(root, "examples/migration-0-20.ts"),
      "// Corrected embedded migration\n",
    );
    const currentMigrationCorrection = commit();
    assert.doesNotThrow(() =>
      verifyDocumentationCorrection("0.20.0", currentMigrationCorrection, git),
    );
    git(["tag", "0.21.0"]);
    mkdirSync(join(root, "examples/archive"), { recursive: true });
    git(["mv", "examples/migration-0-20.ts", "examples/archive/"]);
    for (const path of [
      "examples/migration-0-21.ts",
      "examples/schema-input.ts",
    ])
      writeFileSync(join(root, path), "// Corrected embedded example\n");
    const archivedCorrection = commit();
    assert.doesNotThrow(() =>
      verifyDocumentationCorrection("0.21.0", archivedCorrection, git),
    );
    git(["tag", "0.22.0"]);
    git(["mv", "examples/migration-0-21.ts", "examples/archive/"]);
    writeFileSync(
      join(root, "examples/migration-0-22.ts"),
      "// Corrected embedded migration\n",
    );
    const nextArchivedCorrection = commit();
    assert.doesNotThrow(() =>
      verifyDocumentationCorrection("0.22.0", nextArchivedCorrection, git),
    );
    writeFileSync(
      join(root, "examples/release-check.mjs"),
      "// Changed release asset\n",
    );
    const assetChange = commit();
    assert.throws(
      () => verifyDocumentationCorrection("0.15.0", assetChange, git),
      /release-check/,
    );
    for (const path of [
      "src/http/Request.ts",
      "package.json",
      ".github/workflows/pages.yml",
      "examples/guides.mjs",
      "examples/not-embedded.ts",
      "examples/migration-0-23.ts",
      "examples/archive/migration-0-22.ts",
      "docs/../package.json",
    ]) {
      assert.throws(
        () => assertDocumentationPaths([path]),
        /Non-documentation change/,
      );
    }
    assert.throws(
      () => verifyDocumentationCorrection("0.15.0", "main", git),
      /complete commit SHA/,
    );
    assert.throws(() =>
      verifyDocumentationCorrection("1.0.0", correction, git),
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("Pages checks correction paths from main before checking out the correction", () => {
  const pages = workflowFile("pages.yml");
  const [resolveJob, buildJob] = pages.split("\n  build:\n");
  assert.match(resolveJob, /fetch-depth: 0/);
  assert.match(resolveJob, /run: node scripts\/documentation-scope\.mjs/);
  assert.doesNotMatch(buildJob, /path\.startsWith/);
  assert.match(buildJob, /ref: \$\{\{ needs\.resolve\.outputs\.ref \}\}/);
});
