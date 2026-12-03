// EXT-44k: map validated form fields into an operation sent over HTTP.
import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues, type Recorded } from "../harness/lane.js";

const Filter = Schema.Struct({
  limit: Schema.optionalKey(Schema.FiniteFromString).pipe(
    Schema.withConstructorDefault(Effect.succeed(25)),
  ),
}).pipe(Schema.encodeKeys({ limit: "page_size" }));
const Filters = Schema.Array(Filter);
const response = Response.status(404, Body.text);
const start = () => lane.backend("echo", undefined, { listener: "socket" });
const wire = (entry: Recorded, target: string, json?: string) => {
  expect(entry.method).toBe(json === undefined ? "GET" : "POST");
  expect(entry.target).toBe(target);
  expect(headerValues(entry.lines, "accept")).toEqual(["text/plain"]);
  expect(headerValues(entry.lines, "content-type")).toEqual(
    json === undefined ? [] : ["application/json"],
  );
  expect(entry.body).toEqual(new TextEncoder().encode(json ?? ""));
};
it.live(
  "[EXT-44k] a form maps its text fields to one application-form JSON body",
  () =>
    Effect.gen(function* () {
      const backend = yield* start();
      const Form = Schema.Struct({
        limit: Schema.FiniteFromString,
        count: Schema.FiniteFromString,
      });
      const Shape = Schema.Struct({
        filters: Filters,
        count: Schema.FiniteFromString,
        shared: Schema.StringFromBase64,
        neighbor: Schema.Option(Schema.Struct({ keep: Schema.String })),
      });
      const operation = Operation.make(
        Request.post(`${backend.origin}/x`).pipe(
          Request.body(Body.jsonSchema(Shape)),
          Request.mapInput(({ limit, count }: typeof Form.Type) => ({
            body: {
              filters: [{ limit }],
              count,
              shared: "eA==",
              neighbor: Option.some({ keep: "ok" }),
            },
          })),
        ),
        response,
      );
      const submit = (form: typeof Form.Encoded) =>
        Effect.flatMap(
          Schema.decodeUnknownEffect(Form)(form),
          operation.execute,
        ).pipe(Effect.provide(lane.fetchClient));
      expect(yield* submit({ limit: "25", count: "03" })).toBe("Not Found");
      const invalid = yield* submit({ limit: "many", count: "03" }).pipe(
        Effect.flip,
      );
      expect(invalid).toBeInstanceOf(Schema.SchemaError);
      expect(invalid.message).toContain('["limit"]');
      const ledger = yield* backend.ledger;
      expect(ledger).toHaveLength(1);
      wire(
        ledger[0]!,
        "/x",
        '{"filters":[{"page_size":"25"}],"count":"3","shared":"ZUE9PQ==","neighbor":{"_tag":"Some","value":{"keep":"ok"}}}',
      );
    }),
);
