/**
 * EXT-32: how schema-backed query and header groups are prepared under #418, over real sockets in
 * both lanes. An omitted group goes through its schema as `{}`, a group takes one schema or raw
 * values but never both, and a group's value goes through its schema whole. The business service's
 * documented customer list reads page/per_page/name and always answers JSON. Seeded customers
 * supply the response controls.
 * Service documentation: services/business.md
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema, SchemaTransformation } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues, type Recorded } from "../harness/lane.js";

const customers = [
  { id: 1001, name: "Wire Works", tier: "STANDARD" },
  { id: 1002, name: "Cedar Trading", tier: "GOLD" },
  { id: 1003, name: "Other Imports", tier: "SILVER" },
];
const start = () =>
  lane.backend(
    "business",
    { envelopes: { customers } },
    { listener: "socket" },
  );
const at = (origin: string) => Request.get(`${origin}/v1/customers`);
const response = Response.status(
  200,
  Body.jsonSchema(
    Schema.Struct({
      customers: Schema.Array(
        Schema.Struct({ id: Schema.Number, name: Schema.String }),
      ),
    }),
  ),
);

const sent = <I, E>(
  build: (origin: string) => Request.Request<I, E>,
  input: I,
) =>
  Effect.gen(function* () {
    const backend = yield* start();
    const value = yield* Operation.make(build(backend.origin), response)
      .execute(input)
      .pipe(Effect.provide(lane.fetchClient));
    return { value, ledger: yield* backend.ledger };
  });

type Checked = Request.Request<
  never,
  Schema.SchemaError | Request.InvalidRequest
>;
const refused = (build: (origin: string) => Checked, input: unknown) =>
  Effect.gen(function* () {
    const backend = yield* start();
    const error = yield* Operation.make(build(backend.origin), response)
      .execute(input as never)
      .pipe(Effect.provide(lane.fetchClient), Effect.flip);
    return { error, ledger: yield* backend.ledger };
  });

/** Every successful call sends one complete GET with no body and one JSON Accept line. */
const expectWire = (ledger: ReadonlyArray<Recorded>, target: string) => {
  expect(ledger).toHaveLength(1);
  const entry = ledger[0]!;
  expect(entry.method).toBe("GET");
  expect(entry.target).toBe(target);
  expect(headerValues(entry.lines, "accept")).toEqual(["application/json"]);
  expect(entry.body.byteLength).toBe(0);
};
const names = (value: {
  readonly customers: ReadonlyArray<{ readonly name: string }>;
}) => value.customers.map(({ name }) => name);

const OptionalQuery = Schema.Struct({
  page: Schema.optionalKey(Schema.FiniteFromString),
  per_page: Schema.optionalKey(Schema.FiniteFromString),
});
const OptionalHeaders = Schema.Struct({
  Accept: Schema.optionalKey(Schema.String),
});
const ConstructorQuery = Schema.Struct({
  per_page: Schema.optionalKey(Schema.String).pipe(
    Schema.withConstructorDefault(Effect.succeed("1")),
  ),
});
const ConstructorHeaders = Schema.Struct({
  Accept: Schema.optionalKey(Schema.String).pipe(
    Schema.withConstructorDefault(Effect.succeed("application/json")),
  ),
});

const optionalAt = (origin: string) =>
  at(origin).pipe(
    Request.query(OptionalQuery),
    Request.headers(OptionalHeaders),
  );
const defaultsAt = (origin: string) =>
  at(origin).pipe(
    Request.query(
      Schema.Struct({
        ...OptionalQuery.fields,
        per_page: Schema.FiniteFromString.pipe(
          Schema.withConstructorDefault(Effect.succeed(1)),
        ),
      }),
    ),
    Request.headers(ConstructorHeaders),
  );

describe(`schema-backed group preparation (${lane.name})`, () => {
  it.live(
    "[EXT-32a] omitted groups reach the customer list and explicitly undefined groups fail",
    () =>
      Effect.gen(function* () {
        const { value, ledger } = yield* sent(optionalAt, {});
        expect(names(value)).toEqual(["Wire Works", "Cedar Trading"]);
        expectWire(ledger, "/v1/customers");
        for (const input of [{ query: undefined }, { headers: undefined }]) {
          const { error, ledger } = yield* refused(optionalAt, input);
          expect(error).toBeInstanceOf(Schema.SchemaError);
          expect(error.message).toContain("Expected object");
          expect(ledger).toEqual([]);
        }
      }),
  );

  it.live(
    "[EXT-32a] omitted optional groups take constructor defaults and accept explicit overrides",
    () =>
      Effect.gen(function* () {
        const omitted = yield* sent(defaultsAt, {});
        expect(names(omitted.value)).toEqual(["Wire Works"]);
        expectWire(omitted.ledger, "/v1/customers?per_page=1");
        const explicit = yield* sent(defaultsAt, {
          query: { per_page: 3 },
          headers: { Accept: "application/json" },
        });
        expect(names(explicit.value)).toEqual(
          customers.map(({ name }) => name),
        );
        expectWire(explicit.ledger, "/v1/customers?per_page=3");
      }),
  );

  it.live(
    "[EXT-32a] omission still validates refinements and explicit null before dispatch",
    () =>
      Effect.gen(function* () {
        const refined = yield* refused(
          (origin) =>
            at(origin).pipe(
              Request.query(
                OptionalQuery.check(
                  Schema.makeFilter((value) => value.page !== undefined),
                ),
              ),
            ),
          {},
        );
        expect(refined.error).toBeInstanceOf(Schema.SchemaError);
        expect(refined.ledger).toEqual([]);
        const explicit = yield* refused(
          (origin) => at(origin).pipe(Request.headers(OptionalHeaders)),
          { headers: null },
        );
        expect(explicit.error).toBeInstanceOf(Schema.SchemaError);
        expect(explicit.ledger).toEqual([]);
      }),
  );

  it.live(
    "[EXT-32b] query and header schemas refuse raw values in either declaration order",
    () =>
      Effect.gen(function* () {
        const secret = "hidden-edit";
        const declarations: ReadonlyArray<
          readonly [string, (origin: string, before: boolean) => Checked]
        > = [
          [
            "per_page",
            (origin, before) => {
              const bind = Request.query(ConstructorQuery);
              const raw = Request.setQuery("per_page", secret);
              return before ? bind(raw(at(origin))) : raw(bind(at(origin)));
            },
          ],
          [
            "per_page",
            (origin, before) => {
              const bind = Request.query(ConstructorQuery);
              const raw = Request.appendQuery("per_page", secret);
              return before ? bind(raw(at(origin))) : raw(bind(at(origin)));
            },
          ],
          [
            "aCCEPT",
            (origin, before) => {
              const bind = Request.headers(ConstructorHeaders);
              const raw = Request.setHeader("aCCEPT", secret);
              return before ? bind(raw(at(origin))) : raw(bind(at(origin)));
            },
          ],
        ];
        for (const [field, build] of declarations) {
          for (const before of [true, false]) {
            const { error, ledger } = yield* refused(
              (origin) => build(origin, before),
              {},
            );
            expect(error).toBeInstanceOf(Request.InvalidRequest);
            expect(error.message).toContain("cannot also hold raw values");
            expect(error.message).toContain(JSON.stringify(field));
            expect(JSON.stringify(error)).not.toContain(secret);
            expect(ledger).toEqual([]);
          }
        }
      }),
  );

  it.live(
    "[EXT-32b] a second query schema on one group is refused before dispatch, and unbind lets a variant bind another",
    () =>
      Effect.gen(function* () {
        const stacked = yield* refused(
          (origin) =>
            at(origin).pipe(
              Request.query(OptionalQuery),
              Request.query(ConstructorQuery),
            ),
          {},
        );
        expect(stacked.error).toBeInstanceOf(Request.InvalidRequest);
        expect(stacked.error.message).toContain(
          "The query group has 2 schemas, and one schema states a group",
        );
        expect(stacked.ledger).toEqual([]);
        const replaced = yield* sent(
          (origin) =>
            at(origin).pipe(
              Request.query(OptionalQuery),
              Request.unbind("query"),
              Request.query(ConstructorQuery),
            ),
          {},
        );
        expect(names(replaced.value)).toEqual(["Wire Works"]);
        expectWire(replaced.ledger, "/v1/customers?per_page=1");
      }),
  );

  it.live(
    "[EXT-32b] a second header schema on one group is refused before dispatch, and unbind lets a variant bind another",
    () =>
      Effect.gen(function* () {
        const Trace = Schema.Struct({ "X-Trace": Schema.String });
        const input = { headers: { "X-Trace": "trace-1" } };
        const stacked = yield* refused(
          (origin) =>
            at(origin).pipe(
              Request.headers(OptionalHeaders),
              Request.headers(Trace),
            ),
          input,
        );
        expect(stacked.error).toBeInstanceOf(Request.InvalidRequest);
        expect(stacked.error.message).toContain(
          "The headers group has 2 schemas, and one schema states a group",
        );
        expect(stacked.ledger).toEqual([]);
        const replaced = yield* sent(
          (origin) =>
            at(origin).pipe(
              Request.headers(OptionalHeaders),
              Request.unbind("headers"),
              Request.headers(Trace),
            ),
          input,
        );
        expect(names(replaced.value)).toEqual(["Wire Works", "Cedar Trading"]);
        expectWire(replaced.ledger, "/v1/customers");
        expect(headerValues(replaced.ledger[0]!.lines, "x-trace")).toEqual([
          "trace-1",
        ]);
      }),
  );

  it.live(
    "[EXT-32b] raw removals leave constructor-generated query and header fields on the wire",
    () =>
      Effect.gen(function* () {
        for (const remove of [
          Request.removeQuery("per_page"),
          Request.removeQuery("per_page", "1"),
        ]) {
          const { value, ledger } = yield* sent(
            (origin) =>
              at(origin).pipe(
                Request.query(ConstructorQuery),
                Request.headers(ConstructorHeaders),
                remove,
                Request.removeHeader("ACCEPT"),
              ),
            {},
          );
          expect(names(value)).toEqual(["Wire Works"]);
          expectWire(ledger, "/v1/customers?per_page=1");
        }
      }),
  );

  it.live(
    "[EXT-32b] a whole wire-form query leaves out a constructor-only default",
    () =>
      Effect.gen(function* () {
        const WithPage = Schema.Struct({
          ...ConstructorQuery.fields,
          page: Schema.FiniteFromString,
        });
        const { value, ledger } = yield* sent(
          (origin) => at(origin).pipe(Request.query(WithPage)),
          { query: { page: "1" } },
        );
        expect(names(value)).toEqual(["Wire Works", "Cedar Trading"]);
        expectWire(ledger, "/v1/customers?page=1");
      }),
  );

  it.live(
    "[EXT-32d] a transformed literal inside a tag union keeps its wider member's query field",
    () =>
      Effect.gen(function* () {
        const Converted = Schema.Literal("wire").pipe(
          Schema.decodeTo(
            Schema.Literal("decoded"),
            SchemaTransformation.transform({
              decode: () => "decoded" as const,
              encode: () => "wire" as const,
            }),
          ),
        );
        const Tagged = Schema.Union([
          Schema.Struct({ kind: Schema.Literal("wire") }).pipe(
            Schema.encodeKeys({ kind: "name" }),
          ),
          Schema.Struct({
            kind: Schema.Union([Converted, Schema.Literal("other")]),
            per_page: Schema.String,
          }).pipe(Schema.encodeKeys({ kind: "name" })),
        ]);
        const { value, ledger } = yield* sent(
          (origin) => at(origin).pipe(Request.query(Tagged)),
          { query: { name: "wire", per_page: "1" } },
        );
        expect(names(value)).toEqual(["Wire Works"]);
        expectWire(ledger, "/v1/customers?name=wire&per_page=1");
      }),
  );
});
