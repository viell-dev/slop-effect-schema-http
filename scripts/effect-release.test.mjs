import assert from "node:assert/strict";
import { test } from "node:test";
import {
  effectReleases,
  issueBody,
  lockedEffect,
  plan,
} from "./effect-release.mjs";

const { Response } = globalThis;
const repository = "example/library";
const current = {
  main: "4.2.0",
  "hostile-servers-test": "4.2.0",
  "warded-test": "4.2.0",
};
const issue = (number, title, body) => ({
  number,
  title,
  body,
  state: "open",
  user: { login: "github-actions[bot]", type: "Bot" },
});
/** Every branch locking `version`. */
const all = (version) =>
  Object.fromEntries(Object.keys(current).map((branch) => [branch, version]));
const check = ({
  latest = "4.2.0",
  versions = [latest],
  locked = current,
  issues = [],
} = {}) => plan({ repository, latest, versions, locked, issues });

test("a branch locking an older Effect opens an issue naming it", () => {
  const locked = { ...current, "warded-test": "4.1.7" };
  const body = issueBody(repository, "4.2.0", [["warded-test", "4.1.7"]]);
  assert.deepEqual(check({ locked }), [
    { action: "create", title: "Adopt Effect 4.2.0", body },
  ]);
  assert.match(body, /^- `warded-test`: 4\.1\.7$/m);
});

test("adoption picks the highest supported version numerically", () => {
  const [action] = check({
    latest: "4.9.0",
    versions: ["4.10.0", "4.9.0", "4.11.0-rc.1"],
    locked: all("4.9.0"),
  });
  assert.equal(action.title, "Adopt Effect 4.10.0");
  assert.deepEqual(check({ latest: "4.9.0", locked: all("4.10.0") }), []);
});

test("an open issue is kept as it is, updated for a newer release, or closed", () => {
  const locked = { ...current, main: "4.1.7" };
  const body = issueBody(repository, "4.2.0", [["main", "4.1.7"]]);
  const issues = [
    issue(5, "Unrelated", ""),
    issue(9, "Adopt Effect 4.2.0", body),
  ];
  assert.deepEqual(check({ locked, issues }), []);
  const stale = [
    issue(9, "Adopt Effect 4.2.0", body.replace("4.1.7", "4.1.6")),
  ];
  assert.equal(check({ locked, issues: stale })[0].action, "update");
  assert.deepEqual(check({ latest: "4.2.1", locked, issues }), [
    {
      action: "update",
      number: 9,
      title: "Adopt Effect 4.2.1",
      body: issueBody(repository, "4.2.1", Object.entries(locked)),
    },
  ]);
  assert.deepEqual(check({ issues }), [
    { action: "close", numbers: [9], version: "4.2.0" },
  ]);
  assert.deepEqual(check(), []);
});

test("titles and markers cannot make a human issue eligible for edits", () => {
  const locked = { ...current, main: "4.1.7" };
  const botBody = issueBody(repository, "4.2.0", [["main", "4.1.6"]]);
  const issues = [
    {
      ...issue(1, "Adopt Effect 4.2.0", botBody),
      user: { login: "maintainer", type: "User" },
    },
    issue(2, "Adopt Effect 4.2.0", "Unmarked issue"),
  ];
  assert.equal(check({ locked, issues })[0].action, "create");
  assert.deepEqual(check({ issues }), []);
});

test("an unsupported latest does not prevent closing an adopted supported release", () => {
  const adoption = issue(
    9,
    "Adopt Effect 4.2.1",
    issueBody(repository, "4.2.1", [["main", "4.2.0"]]),
  );
  const options = {
    latest: "5.0.0",
    versions: ["4.2.1", "5.0.0"],
    locked: all("4.2.1"),
  };
  const [close, assessment] = check({ ...options, issues: [adoption] });
  assert.deepEqual(close, { action: "close", numbers: [9], version: "4.2.1" });
  assert.equal(assessment.title, "Assess compatibility with Effect 5");
  const open = issue(10, assessment.title, assessment.body);
  assert.deepEqual(check({ ...options, issues: [adoption, open] }), [close]);
});

test("a supported backport triggers adoption while npm latest is outside the range", () => {
  const actions = check({
    latest: "5.0.0",
    versions: ["4.2.2", "5.0.0", "4.2.1", "4.2.3-beta.1"],
    locked: all("4.2.1"),
  });
  assert.deepEqual(
    actions.map(({ title }) => title),
    ["Adopt Effect 4.2.2", "Assess compatibility with Effect 5"],
  );
  assert.match(
    actions[0].body,
    /newest stable release in the declared peer range/,
  );
});

test("a compatibility assessment follows the major line until a decision is recorded", () => {
  const [assessment] = check({ latest: "5.0.0", versions: ["4.2.0", "5.0.0"] });
  assert.equal(assessment.action, "create");
  assert.equal(assessment.title, "Assess compatibility with Effect 5");
  const open = issue(10, assessment.title, assessment.body);
  const completed = { ...open, state: "closed" };
  const patched = { latest: "5.0.1", versions: ["4.2.0", "5.0.1"] };
  const [update] = check({ ...patched, issues: [open] });
  assert.equal(update.action, "update");
  assert.equal(update.number, open.number);
  assert.equal(update.title, open.title);
  assert.match(update.body, /Effect 5\.0\.1 is npm's `latest`/);
  assert.deepEqual(check({ ...patched, issues: [completed] }), []);
  assert.equal(
    check({ latest: "6.0.0", issues: [completed] })[0].title,
    "Assess compatibility with Effect 6",
  );
});

test("a prerelease on latest triggers neither adoption nor a compatibility assessment", () => {
  const [backport] = check({
    latest: "5.0.0-rc.1",
    versions: ["4.2.1", "4.3.0-beta.1", "5.0.0-rc.1"],
  });
  assert.equal(backport.title, "Adopt Effect 4.2.1");
  assert.deepEqual(
    check({ latest: "5.0.0-rc.1", versions: ["4.2.0", "5.0.0-rc.1"] }),
    [],
  );
});

test("a lockfile without Effect is an error, not an up-to-date branch", () => {
  assert.equal(
    lockedEffect({ packages: { "node_modules/effect": { version: "4.2.0" } } }),
    "4.2.0",
  );
  assert.throws(
    () => lockedEffect({ packages: {} }, "main"),
    /main's package-lock\.json locks no effect package/,
  );
});

const answer = (status, json) => async (url, options) => {
  assert.equal(url, "https://registry.npmjs.org/effect");
  assert.equal(options.headers.Accept, "application/vnd.npm.install-v1+json");
  return Response.json(json, { status });
};

test("Effect versions and latest come from the abbreviated packument", async () => {
  const metadata = {
    "dist-tags": { latest: "5.0.0" },
    versions: { "4.2.0": {}, "5.0.0": {} },
  };
  assert.deepEqual(await effectReleases(answer(200, metadata)), {
    latest: "5.0.0",
    versions: ["4.2.0", "5.0.0"],
  });
  await assert.rejects(effectReleases(answer(503, {})), /npm answered 503/);
  await assert.rejects(
    effectReleases(answer(200, { ...metadata, versions: {} })),
    /lacks a valid latest release/,
  );
});
