import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { HttpBody } from "effect/http";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues } from "../harness/lane.js";

const Page = Schema.Struct({ limit: Schema.FiniteFromString }).pipe(
  Schema.encodeKeys({ limit: "page_size" }),
);

it.live(
  "[EXT-78c] strict options apply by default and an explicit override matches Effect on the wire",
  () =>
    Effect.gen(function* () {
      const input = { limit: 5, stray: "unexpected" };
      const backend = yield* lane.backend("echo", undefined, {
        listener: "socket",
      });
      const operation = Operation.make(
        Request.post(`${backend.origin}/x`).pipe(
          Request.body(Body.jsonSchema(Page)),
        ),
        Response.status(404, Body.text),
      );
      for (const options of [{}, { errors: "all" }] as const) {
        const rejected = yield* operation
          .execute({ body: input })
          .pipe(
            Effect.provide(lane.fetchClient),
            Effect.provideService(Request.ParseOptions, options),
            Effect.flip,
          );
        expect(rejected).toBeInstanceOf(Schema.SchemaError);
        expect(rejected.message).toContain(
          'Expected no excess property\n  at ["stray"]',
        );
        expect(yield* backend.ledger).toEqual([]);
      }

      const ignore = { onExcessProperty: "ignore" } as const;
      const value = yield* Page.makeEffect(input as never, {
        parseOptions: ignore,
      });
      const encoded = yield* Schema.encodeEffect(Schema.toCodecJson(Page))(
        value,
        ignore,
      );
      const body = yield* HttpBody.json(encoded);
      expect(
        yield* operation
          .execute({ body: input })
          .pipe(
            Effect.provide(lane.fetchClient),
            Effect.provideService(Request.ParseOptions, ignore),
          ),
      ).toBe("Not Found");
      const ledger = yield* backend.ledger;
      expect(ledger).toHaveLength(1);
      expect(ledger[0]!.method).toBe("POST");
      expect(ledger[0]!.target).toBe("/x");
      expect(headerValues(ledger[0]!.lines, "content-type")).toEqual([
        "application/json",
      ]);
      expect(Array.from(ledger[0]!.body)).toEqual(Array.from(body.body));
      expect(new TextDecoder().decode(ledger[0]!.body)).toBe(
        '{"page_size":"5"}',
      );
    }),
);
