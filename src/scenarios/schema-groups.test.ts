/**
 * EXT-17: schema-backed groups against a service that acts on them, in both lanes. Under #418 a
 * group takes one schema or raw values, never both, so a raw value beside a schema is refused
 * before dispatch, and a value the caller gives goes through the schema whole.
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues } from "../harness/lane.js";

const token = "test-token-groups";

const start = () => lane.backend("business", { operations: { token } });

/** The service's answer to a good token and to a bad one. */
const listed = Response.status(200, Response.tag("Listed", Body.json)).pipe(
  Response.orElse(Response.status(401, Response.tag("Refused", Body.json))),
);

const DefaultCredential = Schema.Struct({
  Authorization: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed(`Bearer ${token}`)),
  ),
});

/** One schema states the credential for every request, as a default the caller may replace. */
const tasks = (origin: string) =>
  Request.get(`${origin}/v2/tasks`).pipe(Request.headers(DefaultCredential));

const Page = Schema.Struct({ page: Schema.FiniteFromString });
const DefaultPage = Schema.Struct({
  page: Schema.FiniteFromString.pipe(
    Schema.withConstructorDefault(Effect.succeed(2)),
  ),
});

const customers = Response.status(200, Body.json);

describe(`schema-backed groups at a real service (${lane.name})`, () => {
  it.live(
    "[EXT-17a] a shared Authorization constructor default reaches the service, and a caller's value replaces it",
    () =>
      Effect.gen(function* () {
        const backend = yield* start();
        const list = Operation.make(tasks(backend.origin), listed);
        const kept = yield* list
          .execute({ headers: {} })
          .pipe(Effect.provide(lane.fetchClient));
        expect(kept._tag).toBe("Listed");
        const replaced = yield* list
          .execute({ headers: { Authorization: "Bearer wrong" } })
          .pipe(Effect.provide(lane.fetchClient));
        expect(replaced._tag).toBe("Refused");
        const [first, second] = yield* backend.ledger;
        expect(headerValues(first!.lines, "authorization")).toEqual([
          `Bearer ${token}`,
        ]);
        expect(headerValues(second!.lines, "authorization")).toEqual([
          "Bearer wrong",
        ]);
      }),
  );

  it.live(
    "[EXT-17b] a raw header beside the header schema is refused before anything is sent, by its name and never its value",
    () =>
      Effect.gen(function* () {
        const backend = yield* start();
        const error = yield* Operation.make(
          tasks(backend.origin).pipe(Request.setHeader("X-Stray", "hidden")),
          listed,
        )
          .execute({ headers: {} })
          .pipe(Effect.provide(lane.fetchClient), Effect.flip);
        expect(error._tag).toBe("InvalidRequest");
        expect(error.message).toContain('"X-Stray"');
        expect(error.message).not.toContain("hidden");
        expect(yield* backend.ledger).toEqual([]);
      }),
  );

  it.live(
    "[EXT-17b] a query entry written in the constructor beside a query schema is refused before anything is sent",
    () =>
      Effect.gen(function* () {
        const backend = yield* start();
        const error = yield* Operation.make(
          Request.get(`${backend.origin}/v1/customers?fields=hidden`).pipe(
            Request.query(Page),
          ),
          customers,
        )
          .execute({ query: { page: 1 } })
          .pipe(Effect.provide(lane.fetchClient), Effect.flip);
        expect(error._tag).toBe("InvalidRequest");
        expect(error.message).toContain('"fields"');
        expect(error.message).not.toContain("hidden");
        expect(yield* backend.ledger).toEqual([]);
      }),
  );

  it.live(
    "[EXT-17c] a caller's value reaches the service in the form the schema writes, from either side of the schema",
    () =>
      Effect.gen(function* () {
        const backend = yield* start();
        const list = Operation.make(
          Request.get(`${backend.origin}/v1/customers`).pipe(
            Request.query(Page),
          ),
          customers,
        );
        yield* list
          .execute({ query: { page: 2 } })
          .pipe(Effect.provide(lane.fetchClient));
        yield* list
          .execute({ query: { page: "02" } })
          .pipe(Effect.provide(lane.fetchClient));
        const ledger = yield* backend.ledger;
        expect(ledger.map((entry) => entry.target)).toEqual([
          "/v1/customers?page=2",
          "/v1/customers?page=2",
        ]);
      }),
  );

  it.live(
    "[EXT-17c] a schema constructor default reaches the service in the encoded spelling",
    () =>
      Effect.gen(function* () {
        const backend = yield* start();
        yield* Operation.make(
          Request.get(`${backend.origin}/v1/customers`).pipe(
            Request.query(DefaultPage),
          ),
          customers,
        )
          .execute({ query: {} })
          .pipe(Effect.provide(lane.fetchClient));
        const [entry] = yield* backend.ledger;
        expect(entry!.target).toBe("/v1/customers?page=2");
      }),
  );
});
