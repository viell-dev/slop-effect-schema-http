import { it } from "@effect/vitest";
import { Effect } from "effect";
import { lane } from "#lane";
import { outcome, wireCases } from "../clients/post-release-wire.js";
import { assertWireCase } from "./post-release-wire-assertions.js";

// Keep the catalogue IDs visible to the catalogue's source check.
const groups = {
  "52a": "[EXT-52a]",
  "53a": "[EXT-53a]",
  "53b": "[EXT-53b]",
  "53c": "[EXT-53c]",
  "53e": "[EXT-53e]",
} as const;

for (const id of Object.keys(groups) as Array<keyof typeof groups>) {
  for (const row of wireCases[id]) {
    it.live(`${groups[id]} ${row.name}`, () =>
      Effect.gen(function* () {
        const backend = yield* lane.backend("echo", undefined, {
          listener: "socket",
        });
        const result = yield* outcome(row.send, backend.origin).pipe(
          Effect.provide(lane.fetchClient),
        );
        assertWireCase(row.expected, result, yield* backend.ledger);
      }),
    );
  }
}
