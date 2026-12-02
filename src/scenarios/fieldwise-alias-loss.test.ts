/**
 * EXT-41: whole application and wire forms for a renamed struct with a constructor default, first
 * scoped under #170. Under #418 a value is read whole in one form: complete forms send the same
 * bytes in query, headers, path and JSON, and a value that mixes the two forms is refused before
 * dispatch. Consumer-authored from the public reports and the README's neutral echo contract.
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { lane } from "#lane";
import { expectOutcomes } from "./outcomes.js";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues, type Recorded } from "../harness/lane.js";

const common = {
  count: Schema.FiniteFromString,
  offset: Schema.FiniteFromString,
};
const Filters = Schema.Struct({
  limit: Schema.optionalKey(Schema.FiniteFromString).pipe(
    Schema.withConstructorDefault(Effect.succeed(25)),
  ),
  ...common,
}).pipe(Schema.encodeKeys({ limit: "page_size" }));
const Cursor = Schema.Struct({ cursor: Schema.String });
const Choice = Schema.Union([Filters, Cursor]);
const shapes = [
  ["direct", Filters],
  ["root-union", Choice],
] as const;
const controls = [
  { page_size: "05", count: "07", offset: "09" },
  { limit: 5, count: 7, offset: 9 },
  { count: 7, offset: 9 },
] as const;
const response = Response.status(404, Body.text);
const start = () => lane.backend("echo", undefined, { listener: "socket" });
const outcome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.match({
      onFailure: (error) => ({ kind: "failure" as const, error }),
      onSuccess: (value) => ({ kind: "success" as const, value }),
    }),
  );

// Both complete forms compile, while a field-by-field mix does not.
const inputChecks = () => {
  const decoded: Request.Input<typeof Filters> = {
    limit: 5,
    count: 7,
    offset: 9,
  };
  const encoded: Request.Input<typeof Choice> = {
    page_size: "05",
    count: "07",
    offset: "09",
  };
  // @ts-expect-error The group must be wholly application form or wholly wire form.
  const mixed: Request.Input<typeof Filters> = {
    page_size: "05",
    count: "07",
    offset: 9,
  };
  // @ts-expect-error The required common fields remain required despite the limit default.
  const missing: Request.Input<typeof Filters> = {
    page_size: "05",
    count: "07",
  };
  return { decoded, encoded, mixed, missing };
};
void inputChecks;

const wire = (entry: Recorded) => ({
  method: entry.method,
  target: entry.target,
  page: headerValues(entry.lines, "page_size"),
  count: headerValues(entry.lines, "count"),
  offset: headerValues(entry.lines, "offset"),
  cursor: headerValues(entry.lines, "cursor"),
  body: Array.from(entry.body),
});
const expectQuery = (entry: Recorded, target: string) => {
  expect(wire(entry)).toEqual({
    method: "GET",
    target,
    page: [],
    count: [],
    offset: [],
    cursor: [],
    body: [],
  });
  expect(headerValues(entry.lines, "limit")).toEqual([]);
};
const expectHeaders = (entry: Recorded, page: string, cursor?: string) => {
  expect(wire(entry)).toEqual({
    method: "GET",
    target: "/x",
    page: [page],
    count: ["7"],
    offset: ["9"],
    cursor: cursor === undefined ? [] : [cursor],
    body: [],
  });
  expect(headerValues(entry.lines, "limit")).toEqual([]);
};

describe(`whole-form input with encoded aliases (${lane.name})`, () => {
  for (const [shape, schema] of shapes) {
    it.live(
      `[EXT-41c] control: a ${shape} query keeps complete sides and constructor defaults`,
      () =>
        Effect.gen(function* () {
          const backend = yield* start();
          const operation = Operation.make(
            Request.get(`${backend.origin}/x`).pipe(Request.query(schema)),
            response,
          );
          for (const input of controls) {
            const value = yield* operation
              .execute({ query: input })
              .pipe(Effect.provide(lane.fetchClient));
            expect(value).toBe("Not Found");
          }
          const ledger = yield* backend.ledger;
          expect(ledger).toHaveLength(3);
          for (let i = 0; i < ledger.length; i++) {
            expectQuery(
              ledger[i]!,
              `/x?page_size=${i < 2 ? "5" : "25"}&count=7&offset=9`,
            );
          }
        }),
    );

    it.live(
      `[EXT-41d] control: ${shape} headers keep complete sides and constructor defaults`,
      () =>
        Effect.gen(function* () {
          const backend = yield* start();
          const operation = Operation.make(
            Request.get(`${backend.origin}/x`).pipe(Request.headers(schema)),
            response,
          );
          for (const input of controls) {
            const value = yield* operation
              .execute({ headers: input })
              .pipe(Effect.provide(lane.fetchClient));
            expect(value).toBe("Not Found");
          }
          const ledger = yield* backend.ledger;
          expect(ledger).toHaveLength(3);
          for (let i = 0; i < ledger.length; i++) {
            expectHeaders(ledger[i]!, i < 2 ? "5" : "25");
          }
        }),
    );
  }

  for (const [shape, schema] of shapes) {
    it.live(
      `[EXT-41m] a ${shape} path refuses mixed fields from the two schema forms`,
      () =>
        Effect.gen(function* () {
          const backend = yield* start();
          const request = Request.get(`${backend.origin}/x`).pipe(
            Request.path(schema, (value, encode) =>
              "cursor" in value
                ? `/cursor/${encode(value.cursor)}`
                : `/page/${encode(value.page_size ?? "none")}/${encode(value.count)}/${encode(value.offset)}`,
            ),
          );
          const result = yield* Operation.make(request, response)
            .execute({
              // @ts-expect-error Mixed application and wire forms are a runtime-negative control.
              path: { page_size: "05", count: "07", offset: 9 },
            })
            .pipe(Effect.provide(lane.fetchClient), outcome);
          expectOutcomes({
            result,
            wire: (yield* backend.ledger).map(wire),
          }).toMatchObject({
            result: { kind: "failure", error: { _tag: "SchemaError" } },
            wire: [],
          });
        }),
    );

    it.live(
      `[EXT-41n] a ${shape} JSON body refuses mixed fields from the two schema forms`,
      () =>
        Effect.gen(function* () {
          const backend = yield* start();
          const request = Request.post(`${backend.origin}/x`).pipe(
            Request.body(Body.jsonSchema(schema)),
          );
          const result = yield* Operation.make(request, response)
            .execute({
              // @ts-expect-error Mixed application and wire forms are a runtime-negative control.
              body: { page_size: "05", count: "07", offset: 9 },
            })
            .pipe(Effect.provide(lane.fetchClient), outcome);
          expectOutcomes({
            result,
            wire: (yield* backend.ledger).map(wire),
          }).toMatchObject({
            result: { kind: "failure", error: { _tag: "SchemaError" } },
            wire: [],
          });
        }),
    );

    it.live(
      `[EXT-41o] control: a ${shape} path retains complete encoded and decoded values`,
      () =>
        Effect.gen(function* () {
          const backend = yield* start();
          const request = Request.get(`${backend.origin}/x`).pipe(
            Request.path(schema, (value, encode) =>
              "cursor" in value
                ? `/cursor/${encode(value.cursor)}`
                : `/page/${encode(value.page_size ?? "none")}/${encode(value.count)}/${encode(value.offset)}`,
            ),
          );
          const operation = Operation.make(request, response);
          for (const input of [
            { page_size: "05", count: "07", offset: "09" },
            { limit: 5, count: 7, offset: 9 },
          ] as const) {
            const value = yield* operation
              .execute({ path: input })
              .pipe(Effect.provide(lane.fetchClient));
            expect(value).toBe("Not Found");
          }
          const ledger = yield* backend.ledger;
          expect(ledger).toHaveLength(2);
          for (const entry of ledger) expectQuery(entry, "/x/page/5/7/9");
        }),
    );

    it.live(
      `[EXT-41p] control: a ${shape} JSON body retains complete encoded and decoded values`,
      () =>
        Effect.gen(function* () {
          const backend = yield* start();
          const request = Request.post(`${backend.origin}/x`).pipe(
            Request.body(Body.jsonSchema(schema)),
          );
          const operation = Operation.make(request, response);
          for (const input of [
            { page_size: "05", count: "07", offset: "09" },
            { limit: 5, count: 7, offset: 9 },
          ] as const) {
            const value = yield* operation
              .execute({ body: input })
              .pipe(Effect.provide(lane.fetchClient));
            expect(value).toBe("Not Found");
          }
          const ledger = yield* backend.ledger;
          expect(ledger).toHaveLength(2);
          for (const entry of ledger) {
            expect(entry.method).toBe("POST");
            expect(entry.target).toBe("/x");
            expect(headerValues(entry.lines, "content-type")).toEqual([
              "application/json",
            ]);
            expect(entry.body).toEqual(
              new TextEncoder().encode(
                '{"page_size":"5","count":"7","offset":"9"}',
              ),
            );
            for (const name of [
              "limit",
              "page_size",
              "count",
              "offset",
              "cursor",
            ]) {
              expect(headerValues(entry.lines, name)).toEqual([]);
            }
          }
        }),
    );
  }
});
