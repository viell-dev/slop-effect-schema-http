/**
 * EXT-33: direct structs that generate omitted fields, checked through the customer list's public
 * contract and real HTTP in both lanes. Iterable output is consumed as entries, not own fields.
 * Service documentation: services/business.md
 */
import { expect, it } from "@effect/vitest";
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

const empty = function* (): Generator<readonly [string, string]> {};

it.live(
  "[EXT-33f] an iterable query sends only its yielded entries to the customer list",
  () =>
    Effect.gen(function* () {
      const Iterator = Schema.declare(
        (value): value is typeof empty => typeof value === "function",
      );
      const Query = Schema.Struct({
        per_page: Schema.optionalKey(Schema.String).pipe(
          Schema.withConstructorDefault(Effect.succeed("1")),
        ),
        [Symbol.iterator]: Iterator.pipe(
          Schema.withConstructorDefault(Effect.succeed(empty)),
        ),
      });
      const { value, ledger } = yield* sent(
        (origin) =>
          at(origin).pipe(
            Request.query(Query),
            Request.removeQuery("per_page"),
            Request.setHeader("Accept", "application/json"),
          ),
        {},
      );
      expect(names(value)).toEqual(["Wire Works", "Cedar Trading"]);
      expectWire(ledger, "/v1/customers");
    }),
);
