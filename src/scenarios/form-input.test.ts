// EXT-44k: map validated form fields into an operation sent over HTTP.
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues } from "../harness/lane.js";

it.live(
  "[EXT-44k] a form maps its text fields to one application-form JSON body",
  () =>
    Effect.gen(function* () {
      const backend = yield* lane.backend("echo", undefined, {
        listener: "socket",
      });
      const Form = Schema.Struct({
        limit: Schema.FiniteFromString,
        count: Schema.FiniteFromString,
      });
      const Shape = Schema.Struct({
        pageSize: Schema.Number,
        count: Schema.Number,
      });
      const operation = Operation.make(
        Request.post(`${backend.origin}/x`).pipe(
          Request.body(Body.jsonSchema(Shape)),
          Request.mapInput(({ limit, count }: typeof Form.Type) => ({
            body: { pageSize: limit, count },
          })),
        ),
        Response.status(404, Body.text),
      );
      const submit = (form: typeof Form.Encoded) =>
        Effect.flatMap(
          Schema.decodeUnknownEffect(Form)(form),
          operation.execute,
        ).pipe(Effect.provide(lane.fetchClient));
      const invalid = yield* submit({ limit: "many", count: "03" }).pipe(
        Effect.flip,
      );
      expect(invalid).toBeInstanceOf(Schema.SchemaError);
      expect(invalid.message).toContain('["limit"]');
      expect(yield* backend.ledger).toEqual([]);

      expect(yield* submit({ limit: "25", count: "03" })).toBe("Not Found");
      const ledger = yield* backend.ledger;
      expect(ledger).toHaveLength(1);
      const entry = ledger[0]!;
      expect(entry.method).toBe("POST");
      expect(entry.target).toBe("/x");
      expect(headerValues(entry.lines, "accept")).toEqual(["text/plain"]);
      expect(headerValues(entry.lines, "content-type")).toEqual([
        "application/json",
      ]);
      expect(entry.body).toEqual(
        new TextEncoder().encode('{"pageSize":25,"count":3}'),
      );
    }),
);
