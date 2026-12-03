/**
 * EXT-32b: composing, removing and rebinding groups on requests to the customer list.
 * Service documentation: services/business.md
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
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

describe(`schema-backed group composition (${lane.name})`, () => {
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
});
