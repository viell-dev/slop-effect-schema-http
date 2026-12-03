import assert from "node:assert/strict";
import { test } from "node:test";
import {
  issueBody,
  latestEffect,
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
const issue = (number, title, body = "") => ({ number, title, body });
/** Every branch locking `version`. */
const all = (version) =>
  Object.fromEntries(Object.keys(current).map((branch) => [branch, version]));
/** A registry that answers `json` with `status` for npm's latest Effect. */
const answer = (status, json) => async (url) => {
  assert.equal(url, "https://registry.npmjs.org/effect/latest");
  return new Response(JSON.stringify(json), { status });
};

test("a branch locking an older Effect opens an issue naming it", () => {
  const locked = { ...current, "warded-test": "4.1.7" };
  assert.deepEqual(plan({ repository, latest: "4.2.0", locked, open: [] }), {
    action: "create",
    title: "Adopt Effect 4.2.0",
    body: issueBody(repository, "4.2.0", [["warded-test", "4.1.7"]]),
  });
  assert.match(
    issueBody(repository, "4.2.0", [["warded-test", "4.1.7"]]),
    /^- `warded-test`: 4\.1\.7$/m,
  );
});

test("versions compare numerically, not as text", () => {
  assert.equal(
    plan({ repository, latest: "4.10.0", locked: all("4.9.0"), open: [] })
      .action,
    "create",
  );
  // A branch ahead of npm's latest, as after a release is withdrawn, is not behind it.
  assert.deepEqual(
    plan({ repository, latest: "4.9.0", locked: all("4.10.0"), open: [] }),
    { action: "none" },
  );
});

test("an open issue is kept as it is, updated for a newer release, or closed", () => {
  const locked = { ...current, main: "4.1.7" };
  const body = issueBody(repository, "4.2.0", [["main", "4.1.7"]]);
  const open = [issue(5, "Unrelated"), issue(9, "Adopt Effect 4.2.0", body)];
  assert.deepEqual(plan({ repository, latest: "4.2.0", locked, open }), {
    action: "none",
  });
  // Another branch caught up, so the list of branches changes.
  const stale = [issue(9, "Adopt Effect 4.2.0", "an older list")];
  assert.equal(
    plan({ repository, latest: "4.2.0", locked, open: stale }).action,
    "update",
  );
  assert.deepEqual(plan({ repository, latest: "4.2.1", locked, open }), {
    action: "update",
    number: 9,
    title: "Adopt Effect 4.2.1",
    body: issueBody(repository, "4.2.1", Object.entries(locked)),
  });
  assert.deepEqual(
    plan({ repository, latest: "4.2.0", locked: current, open }),
    { action: "close", numbers: [9] },
  );
  assert.deepEqual(
    plan({ repository, latest: "4.2.0", locked: current, open: [] }),
    { action: "none" },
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

test("npm's latest is read from the registry, and a failure is reported", async () => {
  assert.equal(await latestEffect(answer(200, { version: "4.2.0" })), "4.2.0");
  await assert.rejects(
    latestEffect(answer(503, {})),
    /npm answered 503 for effect@latest/,
  );
  await assert.rejects(latestEffect(answer(200, {})), /has no version/);
});
