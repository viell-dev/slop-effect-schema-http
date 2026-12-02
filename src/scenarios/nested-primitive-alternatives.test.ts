/**
 * EXT-49: nested primitive alternatives beside a renamed struct with a constructor default, at the
 * root, in a list and under an ancestor, through a path renderer and a JSON body. Under #418 each
 * value goes through the schema whole, and Effect picks the union member: EXT-49a to EXT-49c and
 * EXT-49f pin the bytes and refusals that result, EXT-49i the group writer's refusal of a cast-only
 * Void or open group, EXT-49j the open `Unknown` and `Any` members, and EXT-49o a fieldless `oneOf`
 * with `Void`. Written from the scope of #170, the library's public schema-input guide, the echo
 * HTTP contract in README.md and observed HTTP behaviour. No library implementation, library source
 * tests, backend or conformance code was read.
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { type Backend, headerValues, type Recorded } from "../harness/lane.js";

const Filter = Schema.Struct({
  limit: Schema.optionalKey(Schema.FiniteFromString).pipe(
    Schema.withConstructorDefault(Effect.succeed(25)),
  ),
}).pipe(Schema.encodeKeys({ limit: "page_size" }));
const response = Response.status(404, Body.text);
const start = () => lane.backend("echo", undefined, { listener: "socket" });
type Binding = "path" | "JSON";
type WireSchema = Schema.Top &
  Schema.ConstraintCodec<unknown, unknown, never, never>;
// The path template writes the encoded value as JSON text. `JSON.stringify(undefined)` is not a
// string, so a root that encodes to undefined reaches the path as the text `undefined`; that is
// this consumer's template, not a library spelling.
const operation = <S extends WireSchema>(
  origin: string,
  schema: S,
  binding: Binding,
) => {
  const path = Operation.make(
    Request.get(`${origin}/x`).pipe(
      Request.path(
        schema,
        (value, encode) => `/${encode(JSON.stringify(value))}`,
      ),
    ),
    response,
  );
  const body = Operation.make(
    Request.post(`${origin}/x`).pipe(Request.body(Body.jsonSchema(schema))),
    response,
  );
  return (input: unknown) =>
    (binding === "path"
      ? path.execute({ path: input as Request.Input<S> })
      : body.execute({ body: input as Request.Input<S> })
    ).pipe(Effect.provide(lane.fetchClient));
};
type Outcome = { readonly error: unknown } | { readonly value: unknown };
const outcome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.match({
      onFailure: (error): Outcome => ({ error }),
      onSuccess: (value): Outcome => ({ value }),
    }),
  );
const wire = (entry: Recorded, binding: Binding, json: string) => {
  expect(entry.method).toBe(binding === "path" ? "GET" : "POST");
  expect(entry.target).toBe(
    binding === "path" ? `/x/${encodeURIComponent(json)}` : "/x",
  );
  expect(headerValues(entry.lines, "accept")).toEqual(["text/plain"]);
  expect(headerValues(entry.lines, "content-type")).toEqual(
    binding === "path" ? [] : ["application/json"],
  );
  expect(entry.body).toEqual(
    new TextEncoder().encode(binding === "path" ? "" : json),
  );
};

// A query parameter or header that holds the union as JSON text, the form in which a union with a
// Void member is representable in those groups.
type TextBinding = "query" | "header";
const textField = (
  origin: string,
  schema: WireSchema,
  binding: TextBinding,
) => {
  const field = Schema.Struct({ filter: Schema.fromJsonString(schema) });
  const query = Operation.make(
    Request.get(`${origin}/x`).pipe(Request.query(field)),
    response,
  );
  const headers = Operation.make(
    Request.get(`${origin}/x`).pipe(Request.headers(field)),
    response,
  );
  return (filter: unknown) => {
    const input = { filter } as Request.Input<typeof field>;
    return (
      binding === "query"
        ? query.execute({ query: input })
        : headers.execute({ headers: input })
    ).pipe(Effect.provide(lane.fetchClient));
  };
};
const textWire = (entry: Recorded, binding: TextBinding, json: string) => {
  expect(entry.method).toBe("GET");
  expect(entry.target).toBe(
    binding === "query" ? `/x?filter=${encodeURIComponent(json)}` : "/x",
  );
  expect(headerValues(entry.lines, "accept")).toEqual(["text/plain"]);
  expect(headerValues(entry.lines, "filter")).toEqual(
    binding === "query" ? [] : [json],
  );
  expect(entry.body.byteLength).toBe(0);
};

type Order = "alternative first" | "object first";
const orders = ["alternative first", "object first"] as const;
const pair = (alternative: WireSchema, object: WireSchema, order: Order) =>
  order === "alternative first"
    ? Schema.Union([alternative, object])
    : Schema.Union([object, alternative]);

type Level = {
  readonly name: string;
  readonly schema: (alternative: WireSchema, order: Order) => WireSchema;
  readonly input: (leaf: unknown) => unknown;
  readonly json: (leaf: string) => string;
};
const levels: ReadonlyArray<Level> = [
  {
    name: "root",
    schema: (alternative, order) => pair(alternative, Filter, order),
    input: (leaf) => leaf,
    json: (leaf) => leaf,
  },
  {
    name: "terminal element",
    schema: (alternative, order) =>
      Schema.Array(pair(alternative, Filter, order)),
    input: (leaf) => [leaf],
    json: (leaf) => `[${leaf}]`,
  },
  {
    name: "ancestor",
    schema: (alternative, order) =>
      Schema.Struct({
        cell: pair(alternative, Schema.Struct({ filter: Filter }), order),
      }),
    input: (leaf) => ({ cell: { filter: leaf } }),
    json: (leaf) => `{"cell":{"filter":${leaf}}}`,
  },
];

type Alternative = {
  readonly name: string;
  readonly schema: WireSchema;
  readonly scalars: ReadonlyArray<readonly [value: unknown, json: string]>;
};
// Effect builds each of the first five as an unencoded union of primitive members. The flat
// Literal is the reference the nested forms are promised to behave like.
const alternatives: ReadonlyArray<Alternative> = [
  {
    name: "Literals all/none",
    schema: Schema.Literals(["all", "none"]),
    scalars: [
      ["all", '"all"'],
      ["none", '"none"'],
    ],
  },
  {
    name: "NullOr String",
    schema: Schema.NullOr(Schema.String),
    scalars: [
      [null, "null"],
      ["x", '"x"'],
    ],
  },
  {
    name: "NullishOr Number",
    schema: Schema.NullishOr(Schema.Number),
    scalars: [
      [null, "null"],
      [7, "7"],
    ],
  },
  {
    name: "String or Number union",
    schema: Schema.Union([Schema.String, Schema.Number]),
    scalars: [
      ["x", '"x"'],
      [7, "7"],
    ],
  },
  {
    name: "doubly nested Literals and NullOr Boolean",
    schema: Schema.Union([
      Schema.Literals(["all"]),
      Schema.NullOr(Schema.Boolean),
    ]),
    scalars: [
      ["all", '"all"'],
      [null, "null"],
      [true, "true"],
    ],
  },
  {
    name: "flat Literal reference",
    schema: Schema.Literal("all"),
    scalars: [["all", '"all"']],
  },
];

const controls = [
  [{ page_size: "05" }, '{"page_size":"5"}'],
  [{ limit: 5 }, '{"page_size":"5"}'],
  [{}, '{"page_size":"25"}'],
] as const;
const invalid = ["many", null] as const;
const five = '{"page_size":"5"}';
const defaulted = '{"page_size":"25"}';
const encodedAlternatives = [
  [
    "nested Literals and FiniteFromString",
    Schema.Union([Schema.Literals(["all"]), Schema.FiniteFromString]),
  ],
  ["flat FiniteFromString", Schema.FiniteFromString],
] as const satisfies ReadonlyArray<readonly [string, WireSchema]>;
// Cast-only groups: these schemas do not type as query or header groups (EXT-49i).
type GroupKind = "query" | "headers";
const Sort = Schema.Struct({ sort: Schema.String });
const group = (origin: string, schema: unknown, kind: GroupKind) => {
  const query = Operation.make(
    Request.get(`${origin}/x`).pipe(Request.query(schema as typeof Sort)),
    response,
  );
  const headers = Operation.make(
    Request.get(`${origin}/x`).pipe(Request.headers(schema as typeof Sort)),
    response,
  );
  return (input: unknown) =>
    (kind === "query"
      ? query.execute({ query: input as Request.Input<typeof Sort> })
      : headers.execute({ headers: input as Request.Input<typeof Sort> })
    ).pipe(Effect.provide(lane.fetchClient));
};
const invalidRequestBeforeDispatch = (
  backend: Backend,
  execute: (input: unknown) => Effect.Effect<unknown, unknown>,
  inputs: ReadonlyArray<unknown>,
) =>
  Effect.gen(function* () {
    const outcomes: Outcome[] = [];
    for (const input of inputs)
      outcomes.push(yield* execute(input).pipe(outcome));
    expect({ outcomes, ledger: yield* backend.ledger }).toMatchObject({
      outcomes: inputs.map(() => ({ error: { _tag: "InvalidRequest" } })),
      ledger: [],
    });
    for (const actual of outcomes)
      expect(
        "error" in actual && actual.error instanceof Request.InvalidRequest,
      ).toBe(true);
  });

const openMembers = [
  ["Unknown", Schema.Unknown],
  ["Any", Schema.Any],
] as const satisfies ReadonlyArray<readonly [string, WireSchema]>;
// Open members keep the caller's value as given. Placed after the object, they still take what
// the object would strip or refuse.
const openCases = (order: Order) =>
  [
    [{ page_size: "05" }, '{"page_size":"05"}'],
    [{ page_size: "many" }, '{"page_size":"many"}'],
    [{ page_size: null }, '{"page_size":null}'],
    [{ limit: 5 }, order === "alternative first" ? '{"limit":5}' : five],
    [{}, order === "alternative first" ? "{}" : defaulted],
    [{ other: "x" }, '{"other":"x"}'],
  ] as const;

describe(`nested primitive alternatives (${lane.name})`, () => {
  for (const binding of ["path", "JSON"] as const) {
    for (const level of levels) {
      for (const alternative of alternatives) {
        for (const order of orders) {
          const schema = level.schema(alternative.schema, order);
          it.live(
            `[EXT-49a] ${binding} ${level.name} ${alternative.name} ${order} retains encoded decoded and omitted bytes`,
            () =>
              Effect.gen(function* () {
                const backend = yield* start();
                const execute = operation(backend.origin, schema, binding);
                for (const [leaf, json] of controls) {
                  const input = level.input({ ...leaf });
                  const before = structuredClone(input);
                  expect(yield* execute(input)).toBe("Not Found");
                  expect(input).toEqual(before);
                  const ledger = yield* backend.ledger;
                  wire(ledger[ledger.length - 1]!, binding, level.json(json));
                }
                expect(yield* backend.ledger).toHaveLength(3);
              }),
          );
          it.live(
            `[EXT-49b] ${binding} ${level.name} ${alternative.name} ${order} refuses invalid aliases before dispatch`,
            () =>
              Effect.gen(function* () {
                const backend = yield* start();
                const execute = operation(backend.origin, schema, binding);
                const outcomes: Outcome[] = [];
                for (const page_size of invalid) {
                  const input = level.input({ page_size });
                  const before = structuredClone(input);
                  outcomes.push(yield* execute(input).pipe(outcome));
                  expect(input).toEqual(before);
                }
                expect({
                  outcomes,
                  ledger: yield* backend.ledger,
                }).toMatchObject({
                  outcomes: [
                    { error: { _tag: "SchemaError" } },
                    { error: { _tag: "SchemaError" } },
                  ],
                  ledger: [],
                });
                for (const actual of outcomes)
                  expect(
                    "error" in actual && Schema.isSchemaError(actual.error),
                  ).toBe(true);
              }),
          );
        }
      }
    }

    for (const alternative of alternatives) {
      for (const order of orders) {
        it.live(
          `[EXT-49c] ${binding} ${alternative.name} ${order} scalars pass through beside filter objects`,
          () =>
            Effect.gen(function* () {
              const backend = yield* start();
              const array = operation(
                backend.origin,
                Schema.Array(pair(alternative.schema, Filter, order)),
                binding,
              );
              // Interleave every scalar with filter objects in one array. Each array keeps its
              // filters in one form: the items of a list share one form, so an encoded-only item
              // beside a decoded-only item fits neither and would hide the scalars.
              for (const filters of [
                [
                  [{ page_size: "05" }, '{"page_size":"5"}'],
                  [{ page_size: "12" }, '{"page_size":"12"}'],
                ],
                [
                  [{ limit: 5 }, '{"page_size":"5"}'],
                  [{}, '{"page_size":"25"}'],
                ],
              ] as const) {
                const items = alternative.scalars.flatMap(
                  (scalar, index): Array<readonly [unknown, string]> => {
                    const [filter, json] = filters[index % filters.length]!;
                    return [scalar, [{ ...filter }, json]];
                  },
                );
                const input = items.map(([value]) => value);
                const before = structuredClone(input);
                expect(yield* array(input)).toBe("Not Found");
                expect(input).toEqual(before);
                const ledger = yield* backend.ledger;
                wire(
                  ledger[ledger.length - 1]!,
                  binding,
                  `[${items.map(([, json]) => json).join(",")}]`,
                );
              }
              const root = operation(
                backend.origin,
                pair(alternative.schema, Filter, order),
                binding,
              );
              const ancestor = operation(
                backend.origin,
                Schema.Struct({
                  cell: pair(
                    alternative.schema,
                    Schema.Struct({ filter: Filter }),
                    order,
                  ),
                }),
                binding,
              );
              for (const [value, json] of alternative.scalars) {
                expect(yield* root(value)).toBe("Not Found");
                const afterRoot = yield* backend.ledger;
                wire(afterRoot[afterRoot.length - 1]!, binding, json);
                expect(yield* ancestor({ cell: value })).toBe("Not Found");
                const afterAncestor = yield* backend.ledger;
                wire(
                  afterAncestor[afterAncestor.length - 1]!,
                  binding,
                  `{"cell":${json}}`,
                );
              }
              expect(yield* backend.ledger).toHaveLength(
                2 + 2 * alternative.scalars.length,
              );
            }),
        );
      }
    }

    for (const level of levels) {
      for (const order of orders) {
        // https://github.com/viell-dev/slop-effect-schema-http/issues/170
        it.live(
          `[EXT-49f] ${binding} ${level.name} ${order} nested and flat FiniteFromString refuse invalid aliases and preserve valid bytes`,
          () =>
            Effect.gen(function* () {
              const backend = yield* start();
              for (const [, alternative] of encodedAlternatives) {
                const execute = operation(
                  backend.origin,
                  level.schema(alternative, order),
                  binding,
                );
                for (const page_size of invalid) {
                  const actual = yield* execute(
                    level.input({ page_size }),
                  ).pipe(outcome);
                  expect(
                    "error" in actual && Schema.isSchemaError(actual.error),
                  ).toBe(true);
                }
              }
              expect(yield* backend.ledger).toEqual([]);
              for (const [, alternative] of encodedAlternatives) {
                const execute = operation(
                  backend.origin,
                  level.schema(alternative, order),
                  binding,
                );
                for (const [leaf, json] of controls) {
                  expect(yield* execute(level.input({ ...leaf }))).toBe(
                    "Not Found",
                  );
                  const ledger = yield* backend.ledger;
                  wire(ledger[ledger.length - 1]!, binding, level.json(json));
                }
              }
              expect(yield* backend.ledger).toHaveLength(6);
            }),
        );
      }
    }
  }

  it("[EXT-49i] a union with a direct Void member is not a query or header group", () => {
    // Void encodes to undefined, which is neither a query nor a header group. The type refuses it,
    // so only a cast binds it; the EXT-49i case below shows the group writer refusing it.
    for (const order of orders) {
      const schema = pair(Schema.Void, Filter, order) as Schema.Union<
        readonly [typeof Schema.Void, typeof Filter]
      >;
      // @ts-expect-error A Void member's undefined is not a query group's input.
      expect(typeof Request.query(schema)).toBe("function");
      // @ts-expect-error A Void member's undefined is not a header group's input.
      expect(typeof Request.headers(schema)).toBe("function");
    }
  });

  for (const [name, member] of openMembers) {
    for (const order of orders) {
      it.live(
        `[EXT-49j] ${name} ${order} keeps its own reading at the root and in JSON text fields`,
        () =>
          Effect.gen(function* () {
            const backend = yield* start();
            const schema = pair(member, Filter, order);
            let sent = 0;
            for (const binding of ["path", "JSON"] as const) {
              const execute = operation(backend.origin, schema, binding);
              for (const [input, json] of openCases(order)) {
                const given = structuredClone(input);
                expect(yield* execute(given)).toBe("Not Found");
                expect(given).toEqual(input);
                const ledger = yield* backend.ledger;
                expect(ledger).toHaveLength(++sent);
                wire(ledger[sent - 1]!, binding, json);
              }
            }
            for (const binding of ["query", "header"] as const) {
              const execute = textField(backend.origin, schema, binding);
              for (const [input, json] of openCases(order)) {
                expect(yield* execute(structuredClone(input))).toBe(
                  "Not Found",
                );
                const ledger = yield* backend.ledger;
                expect(ledger).toHaveLength(++sent);
                textWire(ledger[sent - 1]!, binding, json);
              }
            }
            expect(sent).toBe(24);
          }),
      );
    }
  }

  for (const binding of ["path", "JSON"] as const) {
    for (const [order, schema] of [
      ["object first", Schema.Union([Filter, Schema.Void], { mode: "oneOf" })],
      ["Void first", Schema.Union([Schema.Void, Filter], { mode: "oneOf" })],
    ] as const) {
      // https://github.com/viell-dev/slop-effect-schema-http/issues/276
      it.live(
        `[EXT-49o] a fieldless oneOf that both members read is refused before dispatch (${binding}, ${order})`,
        () =>
          Effect.gen(function* () {
            const backend = yield* start();
            const input = {};
            expect(Schema.decodeUnknownExit(schema)(input)._tag).toBe(
              "Failure",
            );
            const actual = yield* operation(
              backend.origin,
              schema,
              binding,
            )(input).pipe(outcome);
            expect(input).toEqual({});
            expect(yield* backend.ledger).toEqual([]);
            expect(
              "error" in actual && Schema.isSchemaError(actual.error),
            ).toBe(true);
            expect(String((actual as { error: unknown }).error)).toContain(
              "Expected exactly one member to match",
            );
          }),
      );
    }
  }

  for (const kind of ["query", "headers"] as const) {
    // https://github.com/viell-dev/slop-effect-schema-http/issues/236
    it.live(
      `[EXT-49i] ${kind} cast-only Void and open groups fail as InvalidRequest before dispatch and keep valid fields`,
      () =>
        Effect.gen(function* () {
          const refusing = yield* start();
          const VoidSort = Schema.Union([Schema.Void, Sort]);
          for (const [schema, inputs] of [
            [Schema.Void, [{}]],
            [pair(Schema.Void, Filter, "alternative first"), [{}]],
            [VoidSort, [{}, { sort: "a" }]],
            [
              pair(Schema.Void, Filter, "alternative first"),
              [{ page_size: "05" }],
            ],
            ...(kind === "headers"
              ? ([
                  [Schema.Any, [{ "x-count": 5 }, { "x-count": null }]],
                  [Schema.Unknown, [{ "x-count": 5 }]],
                ] as const)
              : []),
          ] as const)
            yield* invalidRequestBeforeDispatch(
              refusing,
              group(refusing.origin, schema, kind),
              inputs,
            );
          const backend = yield* start();
          const sent: ReadonlyArray<
            readonly [unknown, unknown, string, string]
          > = [
            [pair(Schema.Void, Filter, "object first"), {}, "page_size", "25"],
            [Schema.Union([Sort, Schema.Void]), { sort: "a" }, "sort", "a"],
            ...(kind === "headers"
              ? ([[Schema.Any, { "x-count": "5" }, "x-count", "5"]] as const)
              : []),
          ];
          for (const [schema, input, name, value] of sent) {
            expect(yield* group(backend.origin, schema, kind)(input)).toBe(
              "Not Found",
            );
            const ledger = yield* backend.ledger;
            const entry = ledger[ledger.length - 1]!;
            expect(entry.method).toBe("GET");
            expect(entry.target).toBe(
              kind === "query" ? `/x?${name}=${value}` : "/x",
            );
            expect(headerValues(entry.lines, name)).toEqual(
              kind === "query" ? [] : [value],
            );
            expect(entry.body.byteLength).toBe(0);
          }
          expect(yield* backend.ledger).toHaveLength(sent.length);
        }),
    );
  }
});
