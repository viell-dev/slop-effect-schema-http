/**
 * EXT-34: whole-schema queries, using the business service's public
 * customer-list contract and Fetch over real sockets in Node and Chromium.
 * Service documentation: services/business.md
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues, type Recorded } from "../harness/lane.js";

const customers = [
  { id: 1001, name: "Wire Works", tier: "STANDARD" },
  { id: 1002, name: "01", tier: "GOLD" },
  { id: 1003, name: "1", tier: "SILVER" },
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
      customers: Schema.Array(Schema.Struct({ name: Schema.String })),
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
    return {
      names: value.customers.map(({ name }) => name),
      ledger: yield* backend.ledger,
    };
  });
const expectWire = (ledger: ReadonlyArray<Recorded>, target: string) => {
  expect(ledger).toHaveLength(1);
  expect(ledger[0]!.method).toBe("GET");
  expect(ledger[0]!.target).toBe(target);
  expect(headerValues(ledger[0]!.lines, "accept")).toEqual([
    "application/json",
  ]);
  expect(ledger[0]!.body.byteLength).toBe(0);
};

const Paging = {
  page: Schema.FiniteFromString,
  per_page: Schema.FiniteFromString,
};
const LiteralName = Schema.Struct({
  per_page: Paging.per_page,
  name: Schema.String,
  page: Paging.page,
});
const NumericName = Schema.Struct({
  per_page: Paging.per_page,
  name: Schema.FiniteFromString,
  page: Paging.page,
});

describe(`whole customer-list queries (${lane.name})`, () => {
  it.live(
    "[EXT-34g] an application-form string wins over wire-form numeric text",
    () =>
      Effect.gen(function* () {
        const Choice = Schema.Union([NumericName, LiteralName]);
        const input = { query: { page: 1, per_page: 2, name: "01" } };
        const literal = yield* sent(
          (origin) => at(origin).pipe(Request.query(Choice)),
          input,
        );
        expect(literal.names).toEqual(["01"]);
        expectWire(literal.ledger, "/v1/customers?per_page=2&name=01&page=1");

        const numeric = yield* sent(
          (origin) => at(origin).pipe(Request.query(NumericName)),
          { query: { page: "1", per_page: "2", name: "01" } },
        );
        expect(numeric.names).toEqual(["01", "1"]);
        expectWire(numeric.ledger, "/v1/customers?per_page=2&name=1&page=1");
      }),
  );

  it.live(
    "[EXT-34h] a composed query runs a field check once on make and once on encode",
    () =>
      Effect.gen(function* () {
        const trace: string[] = [];
        const Name = Schema.String.check(
          Schema.makeFilter((value) => {
            trace.push(value);
            return true;
          }),
        );
        const Choice = Schema.Union([
          Schema.Struct({ ...LiteralName.fields, name: Name }),
          Schema.Struct({ page: Paging.page }),
        ]);
        const result = yield* sent(
          (origin) => at(origin).pipe(Request.query(Choice)),
          { query: { page: 1, per_page: 2, name: "Wire" } },
        );
        expect(result.names).toEqual(["Wire Works"]);
        expectWire(result.ledger, "/v1/customers?per_page=2&name=Wire&page=1");
        expect(trace).toEqual(["Wire", "Wire"]);
      }),
  );
});
