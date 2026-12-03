// EXT-35s: a pending encoder is evaluated as part of the dispatched request.
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues } from "../harness/lane.js";

it.live(
  "[EXT-35s] dispatch evaluates a pending encoder with the current body",
  () =>
    Effect.gen(function* () {
      const backend = yield* lane.backend("echo", undefined, {
        listener: "socket",
      });
      const body = { title: "draft" };
      const pending = Body.jsonSchema(
        Schema.Struct({ title: Schema.String }),
      ).encode(body);
      const operation = Operation.make(
        Request.post(`${backend.origin}/x`).pipe(
          Request.body(Body.encoder((_body: void) => pending)),
        ),
        Response.status(404, Body.text),
      );
      body.title = "current";
      expect(
        yield* operation
          .execute({ body: undefined })
          .pipe(Effect.provide(lane.fetchClient)),
      ).toBe("Not Found");
      const ledger = yield* backend.ledger;
      expect(ledger).toHaveLength(1);
      const entry = ledger[0]!;
      expect(entry.method).toBe("POST");
      expect(entry.target).toBe("/x");
      expect(headerValues(entry.lines, "content-type")).toEqual([
        "application/json",
      ]);
      expect(entry.body).toEqual(
        new TextEncoder().encode('{"title":"current"}'),
      );
    }),
);
