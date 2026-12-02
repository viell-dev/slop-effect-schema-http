/**
 * Consumer-authored from the public accepted array/tuple subset and neutral echo contract:
 * https://github.com/viell-dev/slop-effect-schema-http/issues/170#issuecomment-6734230849
 * These are physical-wire checks of bounded constructor behavior, not general array recovery.
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues, type Recorded } from "../harness/lane.js";

const Filter = Schema.Struct({
  limit: Schema.optionalKey(Schema.FiniteFromString).pipe(
    Schema.withConstructorDefault(Effect.succeed(25)),
  ),
}).pipe(Schema.encodeKeys({ limit: "page_size" }));
const Cursor = Schema.Struct({ cursor: Schema.String });
const Filters = Schema.Array(Filter);
const companion = (leaf: unknown) =>
  typeof leaf === "object" &&
  leaf !== null &&
  "page_size" in leaf &&
  !("limit" in leaf)
    ? { page_size: "02" }
    : { limit: 2 };
const response = Response.status(404, Body.text);
const start = () => lane.backend("echo", undefined, { listener: "socket" });
const result = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.match({
      onFailure: (error) => ({ error }),
      onSuccess: (value) => ({ value }),
    }),
  );
const wire = (entry: Recorded, target: string, json?: string) => {
  expect(entry.method).toBe(json === undefined ? "GET" : "POST");
  expect(entry.target).toBe(target);
  expect(headerValues(entry.lines, "accept")).toEqual(["text/plain"]);
  expect(headerValues(entry.lines, "content-type")).toEqual(
    json === undefined ? [] : ["application/json"],
  );
  expect(entry.body).toEqual(new TextEncoder().encode(json ?? ""));
};
const pathFor = (json: string) => `/x/${encodeURIComponent(json)}`;
const profiles = [
  "ordinary",
  "null prototype",
  "frozen",
  "hidden position",
  "hidden alias",
] as const;
type Profile = (typeof profiles)[number];
// Fixtures contain only fresh own-data objects. This changes descriptors without invoking an
// iterator or serializing a caller to make a copy; cyclic extras have a separate check below.
const profile = (value: unknown, shape: Profile): void => {
  if (typeof value !== "object" || value === null) return;
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if ("value" in descriptor) profile(descriptor.value, shape);
    if (
      (shape === "hidden position" &&
        Array.isArray(value) &&
        key !== "length") ||
      (shape === "hidden alias" && key === "page_size")
    )
      Object.defineProperty(value, key, { enumerable: false });
  }
  if (shape === "null prototype") Object.setPrototypeOf(value, null);
  if (shape === "frozen") Object.freeze(value);
};

const fixtures = [
  {
    name: "root",
    schema: Filters,
    input: (leaf: unknown) => [leaf],
    json: (leaf: string) => `[${leaf}]`,
  },
  {
    name: "last array index",
    schema: Filters,
    input: (leaf: unknown) => [companion(leaf), leaf],
    json: (leaf: string) => `[{"page_size":"2"},${leaf}]`,
  },
  {
    name: "double array",
    schema: Schema.Array(Filters),
    input: (leaf: unknown) => [[leaf]],
    json: (leaf: string) => `[[${leaf}]]`,
  },
  {
    name: "wrapped array",
    schema: Schema.Struct({
      batches: Schema.Array(Schema.Struct({ filter: Filter })),
    }),
    input: (leaf: unknown) => ({ batches: [{ filter: leaf }] }),
    json: (leaf: string) => `{"batches":[{"filter":${leaf}}]}`,
  },
  {
    name: "object union",
    schema: Schema.Union([Schema.Struct({ filters: Filters }), Cursor]),
    input: (leaf: unknown) => ({ filters: [leaf] }),
    json: (leaf: string) => `{"filters":[${leaf}]}`,
  },
  {
    name: "reversed object union",
    schema: Schema.Union([Cursor, Schema.Struct({ filters: Filters })]),
    input: (leaf: unknown) => ({ filters: [leaf] }),
    json: (leaf: string) => `{"filters":[${leaf}]}`,
  },
  {
    name: "terminal element union",
    schema: Schema.Array(Schema.Union([Filter, Cursor])),
    input: (leaf: unknown) => [leaf],
    json: (leaf: string) => `[${leaf}]`,
  },
  {
    name: "fixed middle tuple",
    schema: Schema.Tuple([Schema.String, Filter, Schema.Boolean]),
    input: (leaf: unknown) => ["start/end", leaf, true],
    json: (leaf: string) => `["start/end",${leaf},true]`,
  },
  {
    name: "prefix before rest",
    schema: Schema.TupleWithRest(Schema.Tuple([Filter]), [Schema.String]),
    input: (leaf: unknown) => [leaf, "a/b", "tail"],
    json: (leaf: string) => `[${leaf},"a/b","tail"]`,
  },
  {
    name: "homogeneous rest",
    schema: Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Filter]),
    input: (leaf: unknown) => ["a/b", companion(leaf), leaf],
    json: (leaf: string) => `["a/b",{"page_size":"2"},${leaf}]`,
  },
  {
    name: "post-rest with empty rest",
    schema: Schema.TupleWithRest(Schema.Tuple([Schema.String]), [
      Schema.Boolean,
      Filter,
    ]),
    input: (leaf: unknown) => ["a/b", leaf],
    json: (leaf: string) => `["a/b",${leaf}]`,
  },
  {
    name: "post-rest with two rest positions",
    schema: Schema.TupleWithRest(Schema.Tuple([Schema.String]), [
      Schema.Boolean,
      Filter,
    ]),
    input: (leaf: unknown) => ["a/b", false, true, leaf],
    json: (leaf: string) => `["a/b",false,true,${leaf}]`,
  },
  {
    name: "optional tuple position",
    schema: Schema.Tuple([Schema.String, Schema.optionalKey(Filter)]),
    input: (leaf: unknown) => ["a/b", leaf],
    json: (leaf: string) => `["a/b",${leaf}]`,
  },
] as const;
const leafControls = [
  [{ page_size: "05" }, '{"page_size":"5"}'],
  [{ limit: 5 }, '{"page_size":"5"}'],
  [{}, '{"page_size":"25"}'],
] as const;

const inputTypes = () => {
  const encoded: Request.Input<typeof Filters> = [{ page_size: "05" }];
  const decoded: Request.Input<typeof Filters> = [{ limit: 5 }];
  const badName: Request.Input<typeof Filters> = [
    // @ts-expect-error Array members retain their declared input names.
    { page_count: "05" },
  ];
  const badValue: Request.Input<typeof Filters> = [
    // @ts-expect-error An encoded finite-number field still requires text.
    { page_size: true },
  ];
  return { encoded, decoded, badName, badValue };
};
void inputTypes;

describe(`array constructor defaults (${lane.name})`, () => {
  for (const fixture of fixtures) {
    const { schema } = fixture;
    it.live(
      `[EXT-44a] ${fixture.name} controls preserve encoded decoded and default bytes`,
      () =>
        Effect.gen(function* () {
          const backend = yield* start();
          const path = Operation.make(
            Request.get(`${backend.origin}/x`).pipe(
              Request.path(
                schema,
                (value, encode) => `/${encode(JSON.stringify(value))}`,
              ),
            ),
            response,
          );
          const body = Operation.make(
            Request.post(`${backend.origin}/x`).pipe(
              Request.body(Body.jsonSchema(schema)),
            ),
            response,
          );
          for (const [leaf, expectedLeaf] of leafControls) {
            // The table combines different public schemas; each builder supplies that schema's
            // whole shape. Runtime-negative cases below use this same explicit boundary cast.
            const input = fixture.input({ ...leaf }) as Request.Input<
              typeof schema
            >;
            expect(
              yield* path
                .execute({ path: input })
                .pipe(Effect.provide(lane.fetchClient)),
            ).toBe("Not Found");
            expect(
              yield* body
                .execute({ body: input })
                .pipe(Effect.provide(lane.fetchClient)),
            ).toBe("Not Found");
            const ledger = yield* backend.ledger;
            const expected = fixture.json(expectedLeaf);
            wire(ledger[ledger.length - 2]!, pathFor(expected));
            wire(ledger[ledger.length - 1]!, "/x", expected);
          }
          const dual = fixture.input({
            limit: 5,
            page_size: "many",
          }) as Request.Input<typeof schema>;
          for (const execute of [
            path.execute({ path: dual }),
            body.execute({ body: dual }),
          ]) {
            expect(
              yield* execute.pipe(Effect.provide(lane.fetchClient), result),
            ).toMatchObject({
              error: { _tag: "SchemaError" },
            });
          }
          expect(yield* backend.ledger).toHaveLength(6);
        }),
    );
    const visibleAliases = profiles.filter((shape) => shape !== "hidden alias");
    for (const binding of ["path", "JSON"] as const) {
      it.live(
        `[EXT-44b] ${fixture.name} ${binding} refuses invalid stable aliases without dispatch`,
        () =>
          Effect.gen(function* () {
            const backend = yield* start();
            const path = Operation.make(
              Request.get(`${backend.origin}/x`).pipe(
                Request.path(
                  schema,
                  (value, encode) => `/${encode(JSON.stringify(value))}`,
                ),
              ),
              response,
            );
            const body = Operation.make(
              Request.post(`${backend.origin}/x`).pipe(
                Request.body(Body.jsonSchema(schema)),
              ),
              response,
            );
            // A successful complete encoded call in this exact operation precedes the refusal.
            const good = fixture.input({ page_size: "05" }) as Request.Input<
              typeof schema
            >;
            expect(
              yield* (
                binding === "path"
                  ? path.execute({ path: good })
                  : body.execute({ body: good })
              ).pipe(Effect.provide(lane.fetchClient)),
            ).toBe("Not Found");
            const before = yield* backend.ledger;
            expect(before).toHaveLength(1);
            const expected = fixture.json('{"page_size":"5"}');
            wire(
              before[0]!,
              binding === "path" ? pathFor(expected) : "/x",
              binding === "path" ? undefined : expected,
            );
            const outcomes = [];
            for (const shape of visibleAliases)
              for (const invalid of ["many", null]) {
                const input = fixture.input({ page_size: invalid });
                profile(input, shape);
                const supplied = input as Request.Input<typeof schema>;
                outcomes.push({
                  shape,
                  invalid,
                  outcome: yield* (
                    binding === "path"
                      ? path.execute({ path: supplied })
                      : body.execute({ body: supplied })
                  ).pipe(Effect.provide(lane.fetchClient), result),
                });
              }
            expect({
              outcomes,
              extraRequests: (yield* backend.ledger).length - before.length,
              received: (yield* backend.ledger)
                .slice(before.length)
                .map((entry) => ({
                  method: entry.method,
                  target: entry.target,
                  headers: entry.lines,
                  body: new TextDecoder().decode(entry.body),
                })),
            }).toMatchObject({
              outcomes: visibleAliases.flatMap((shape) =>
                ["many", null].map((invalid) => ({
                  shape,
                  invalid,
                  outcome: { error: { _tag: "SchemaError" } },
                })),
              ),
              extraRequests: 0,
              received: [],
            });
          }),
      );
    }
  }

  it.live(
    "[EXT-44d] omitted optional positions and whole encoded omission retain distinct meanings",
    () =>
      Effect.gen(function* () {
        const backend = yield* start();
        const tuple = Schema.Tuple([Schema.String, Schema.optionalKey(Filter)]);
        const tupleOperation = Operation.make(
          Request.post(`${backend.origin}/x`).pipe(
            Request.body(Body.jsonSchema(tuple)),
          ),
          response,
        );
        const arrayOperation = Operation.make(
          Request.post(`${backend.origin}/x`).pipe(
            Request.body(Body.jsonSchema(Filters)),
          ),
          response,
        );
        for (const input of [["a/b"], ["a/b", {}]] as const)
          expect(
            yield* tupleOperation
              .execute({ body: input })
              .pipe(Effect.provide(lane.fetchClient)),
          ).toBe("Not Found");
        // The encoded companion forces ordinary whole decoding; that decoder does not construct
        // a default for the omitted second limit. This is an existing route, not a new guarantee.
        expect(
          yield* arrayOperation
            .execute({ body: [{ page_size: "02" }, {}] })
            .pipe(Effect.provide(lane.fetchClient)),
        ).toBe("Not Found");
        const ledger = yield* backend.ledger;
        expect(ledger).toHaveLength(3);
        wire(ledger[0]!, "/x", '["a/b"]');
        wire(ledger[1]!, "/x", '["a/b",{"page_size":"25"}]');
        wire(ledger[2]!, "/x", '[{"page_size":"2"},{}]');
      }),
  );

  for (const binding of ["path", "JSON"] as const) {
    it.live(
      `[EXT-44o] ${binding} typed whole-array input with both names refuses regardless of its neighbors`,
      () =>
        Effect.gen(function* () {
          const backend = yield* start();
          const path = Operation.make(
            Request.get(`${backend.origin}/x`).pipe(
              Request.path(
                Filters,
                (value, encode) => `/${encode(JSON.stringify(value))}`,
              ),
            ),
            response,
          );
          const body = Operation.make(
            Request.post(`${backend.origin}/x`).pipe(
              Request.body(Body.jsonSchema(Filters)),
            ),
            response,
          );
          const examples = [
            {
              input: [{ page_size: "01" }, { page_size: "25" }],
              json: '[{"page_size":"1"},{"page_size":"25"}]',
            },
            {
              input: [{ limit: 1 }, { limit: 25 }],
              json: '[{"page_size":"1"},{"page_size":"25"}]',
            },
          ];
          for (const { input, json } of examples) {
            expect(
              yield* (
                binding === "path"
                  ? path.execute({ path: input })
                  : body.execute({ body: input })
              ).pipe(Effect.provide(lane.fetchClient)),
            ).toBe("Not Found");
            const ledger = yield* backend.ledger;
            wire(
              ledger[ledger.length - 1]!,
              binding === "path" ? pathFor(json) : "/x",
              binding === "path" ? undefined : json,
            );
          }
          // These nonliteral public inputs still type-check without a cast.
          for (const input of [
            [{ limit: 1, page_size: "02" }],
            [{ limit: 1, page_size: "02" }, { limit: 25 }],
            [{ limit: 1, page_size: "02" }, {}],
            [{ limit: 1, page_size: "02" }, { page_size: "25" }],
          ]) {
            const execute =
              binding === "path"
                ? path.execute({ path: input })
                : body.execute({ body: input });
            expect(
              yield* execute.pipe(Effect.provide(lane.fetchClient), result),
            ).toMatchObject({
              error: { _tag: "SchemaError" },
            });
          }
          expect(yield* backend.ledger).toHaveLength(2);
        }),
    );
  }
});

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
