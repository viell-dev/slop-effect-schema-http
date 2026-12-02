import { expect, it } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { lane } from "#lane";
import {
  Body,
  Operation,
  Policy,
  Request,
  Response,
} from "viell-effect-schema-http";
import { headerValues } from "../harness/lane.js";

for (const group of ["query", "headers"] as const) {
  it.live(
    `[EXT-36c] an annotated ${group} union prepares its value once for two real attempts`,
    () =>
      Effect.gen(function* () {
        const backend = yield* lane.backend("echo", undefined, {
          listener: "socket",
        });
        const trace: string[] = [];
        const Checked = Schema.String.check(
          Schema.makeFilter((value) => {
            trace.push(value);
            return true;
          }),
        );
        const input = { a: "x /+", c: "z", b: "y" };
        const choice = Schema.Union([
          Schema.Struct({ a: Schema.String, c: Checked, b: Schema.String }),
          Schema.Struct({ b: Schema.String }),
        ]).annotate({ title: "Customer filters" });
        const request = Request.get(`${backend.origin}/x`);
        const bound =
          group === "query"
            ? request.pipe(
                Request.query(choice),
                Request.mapInput(() => ({ query: input })),
              )
            : request.pipe(
                Request.headers(choice),
                Request.mapInput(() => ({ headers: input })),
              );
        const result = yield* Operation.make(
          bound,
          Response.status(404, Body.text),
          { policy: Policy.make(Schedule.recurs(1), { while: () => true }) },
        )
          .execute(undefined)
          .pipe(Effect.provide(lane.fetchClient));
        expect(result).toBe("Not Found");
        const ledger = yield* backend.ledger;
        expect(ledger).toHaveLength(2);
        for (const entry of ledger) {
          expect(entry.method).toBe("GET");
          expect(entry.target).toBe(
            group === "query" ? "/x?a=x%20%2F%2B&c=z&b=y" : "/x",
          );
          expect(entry.body.byteLength).toBe(0);
          expect(headerValues(entry.lines, "accept")).toEqual(["text/plain"]);
          if (group === "headers") {
            expect(headerValues(entry.lines, "a")).toEqual(["x /+"]);
            expect(headerValues(entry.lines, "b")).toEqual(["y"]);
            expect(headerValues(entry.lines, "c")).toEqual(["z"]);
          }
        }
        expect(trace).toEqual(["z", "z"]);
      }),
  );
}
