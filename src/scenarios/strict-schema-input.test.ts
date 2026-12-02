import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { HttpBody } from "effect/http";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues } from "../harness/lane.js";

const strict = { onExcessProperty: "error" } as const;

const Page = Schema.Struct({
  limit: Schema.FiniteFromString.pipe(
    Schema.withConstructorDefault(Effect.succeed(25)),
  ),
}).pipe(Schema.encodeKeys({ limit: "page_size" }));

// Effect's excess-property check skips non-enumerable own properties, by design since
// https://github.com/Effect-TS/effect/pull/8423, so the constructor never sees this alias and its
// default fills the field. The request sends what Effect writes.
it.live(
  "[EXT-78a] a non-enumerable wire alias is left to the constructor default, as Effect reads it",
  () =>
    Effect.gen(function* () {
      const backend = yield* lane.backend("echo", undefined, {
        listener: "socket",
      });
      const input = Object.defineProperty({}, "page_size", { value: "many" });
      const raw = yield* Page.makeEffect(input, { parseOptions: strict });
      expect(raw).toEqual({ limit: 25 });
      const decoded = yield* Effect.flip(
        Schema.decodeUnknownEffect(Page)(input, strict),
      );
      expect(decoded.message).toContain(
        'Expected a finite number\n  at ["limit"]',
      );
      const wire = yield* Schema.encodeEffect(Page)(raw, strict);
      expect(wire).toEqual({ page_size: "25" });

      const operation = Operation.make(
        Request.post(`${backend.origin}/x`).pipe(
          Request.body(Body.jsonSchema(Page)),
        ),
        Response.status(404, Body.text),
      );
      expect(
        yield* operation
          .execute({ body: input })
          .pipe(Effect.provide(lane.fetchClient)),
      ).toBe("Not Found");
      const ledger = yield* backend.ledger;
      expect(ledger).toHaveLength(1);
      expect(ledger[0]!.method).toBe("POST");
      expect(ledger[0]!.target).toBe("/x");
      expect(headerValues(ledger[0]!.lines, "content-type")).toEqual([
        "application/json",
      ]);
      expect(ledger[0]!.body).toEqual(
        new TextEncoder().encode('{"page_size":"25"}'),
      );

      const failure = yield* operation
        .execute({ body: { page_size: "many" } })
        .pipe(Effect.provide(lane.fetchClient), Effect.flip);
      expect(failure).toBeInstanceOf(Schema.SchemaError);
      expect(failure.message).toContain(
        'Expected no excess property\n  at ["page_size"]',
      );
      expect(failure.message).toContain(decoded.message);
      expect(yield* backend.ledger).toEqual(ledger);
    }),
);

// Reported upstream as https://github.com/Effect-TS/effect/issues/11348.
it.live(
  "[EXT-78b] currently an Effect class can construct an instance that strict encoding rejects",
  () =>
    Effect.gen(function* () {
      class Ticket extends Schema.Class<Ticket>("Ticket")({
        title: Schema.String,
      }) {
        readonly reads = 1;
      }
      const input = { title: "draft" };
      const constructed = yield* Ticket.makeEffect(input, {
        parseOptions: strict,
      });
      expect(constructed.reads).toBe(1);
      const encode = Schema.encodeEffect(Schema.toCodecJson(Ticket));
      const direct = yield* Effect.flip(encode(constructed, strict));
      expect(direct.message).toContain(
        'Expected no excess property\n  at ["reads"]',
      );

      const backend = yield* lane.backend("echo", undefined, {
        listener: "socket",
      });
      const operation = Operation.make(
        Request.post(`${backend.origin}/x`).pipe(
          Request.body(Body.jsonSchema(Ticket)),
        ),
        Response.status(404, Body.text),
      );
      const rejected = yield* operation
        .execute({ body: input })
        .pipe(Effect.provide(lane.fetchClient), Effect.flip);
      expect(rejected).toBeInstanceOf(Schema.SchemaError);
      expect(rejected.message).toBe(direct.message);
      expect(yield* backend.ledger).toEqual([]);
    }),
);

it.live(
  "[EXT-78c] strict options apply by default and an explicit override matches Effect on the wire",
  () =>
    Effect.gen(function* () {
      const input = { page_size: "05", stray: "unexpected" };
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

      // Under "ignore" both keys are excess in the application form, so the constructor discards
      // the caller's page_size and fills the default: the request sends 25, not 5 (#313, #381).
      // That reading is why the library's default is strict.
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
        '{"page_size":"25"}',
      );
    }),
);

// Reported upstream as https://github.com/Effect-TS/effect/issues/11343.
it.live(
  "[EXT-78d] currently Effect reports a wire alias validation error at the decoded key",
  () =>
    Effect.gen(function* () {
      const input = { page_size: "many" };
      const direct = yield* Effect.flip(
        Schema.decodeUnknownEffect(Page)(input, strict),
      );
      expect(direct.message).toBe('Expected a finite number\n  at ["limit"]');
      const backend = yield* lane.backend("echo", undefined, {
        listener: "socket",
      });
      const operation = Operation.make(
        Request.get(`${backend.origin}/x`).pipe(Request.query(Page)),
        Response.status(404, Body.text),
      );
      const rejected = yield* operation
        .execute({ query: input })
        .pipe(Effect.provide(lane.fetchClient), Effect.flip);
      expect(rejected).toBeInstanceOf(Schema.SchemaError);
      expect(rejected.message).toBe(
        `Expected no excess property\n  at ["page_size"]\n${direct.message}`,
      );
      expect(yield* backend.ledger).toEqual([]);
    }),
);
