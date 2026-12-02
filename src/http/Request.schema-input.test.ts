import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Effect,
  Exit,
  Option,
  Schema,
  type SchemaAST,
  SchemaIssue,
  SchemaTransformation,
} from "effect";
import { compile, schemaFailure, urlOf } from "../../test/request.js";
import { bodyText } from "../../test/support.js";
import * as Body from "./Body.js";
import * as Request from "./Request.js";
import * as UrlEncoding from "./UrlEncoding.js";

const strict: SchemaAST.ParseOptions = { onExcessProperty: "error" };
/** Effect's own default for excess keys, which a consumer chooses by name. */
const loose: SchemaAST.ParseOptions = { onExcessProperty: "ignore" };

/** What plain Effect writes for an application-form value, with the same options. */
const effectWrites = <S extends Schema.Top>(
  schema: S,
  input: unknown,
  options: SchemaAST.ParseOptions = strict,
) =>
  Effect.flatMap(
    Effect.mapError(
      schema.makeEffect(input as never, { parseOptions: options }),
      (issue) => new Schema.SchemaError(issue),
    ),
    (value) => Schema.encodeEffect(schema)(value, options),
  ) as Effect.Effect<unknown, unknown>;

/** The JSON body a schema sends for a value. */
const sent = <S extends Schema.Top>(schema: S, input: unknown) =>
  Effect.map(
    compile(
      Request.post("/x").pipe(Request.body(Body.jsonSchema(schema))) as never,
      { body: input } as never,
    ),
    ({ request }) => bodyText(request),
  ) as Effect.Effect<string, unknown>;

const Person = Schema.Struct({
  name: Schema.String,
  age: Schema.FiniteFromString,
});

describe("one strict pass through the schema", () => {
  it.effect("sends what the schema writes for either form", () =>
    Effect.gen(function* () {
      expect(yield* sent(Person, { name: "Ada", age: 36 })).toBe(
        '{"name":"Ada","age":"36"}',
      );
      expect(yield* sent(Person, { name: "Ada", age: "36" })).toBe(
        '{"name":"Ada","age":"36"}',
      );
    }),
  );

  it.effect("refuses a key the schema does not state, in either form", () =>
    Effect.gen(function* () {
      for (const input of [
        { name: "Ada", age: 36, nmae: "x" },
        { name: "Ada", age: "36", nmae: "x" },
      ]) {
        const exit = yield* Effect.exit(sent(Person, input));
        expect(Exit.isFailure(exit)).toBe(true);
        const error = yield* Effect.flip(sent(Person, input));
        expect(error).toBeInstanceOf(Schema.SchemaError);
        expect(String((error as Schema.SchemaError).message)).toContain(
          '["nmae"]',
        );
      }
    }),
  );

  it.effect(
    "refuses a value the schema rejects, with each form's reason",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          sent(Person, { name: "Ada", age: "many" }),
        );
        expect(error).toBeInstanceOf(Schema.SchemaError);
        expect((error as Schema.SchemaError).message).toBe(
          'Expected number\n  at ["age"]\nExpected a finite number\n  at ["age"]',
        );
      }),
  );

  it.effect(
    "keeps the encoding failure of a value it built, without a wire reading",
    () =>
      Effect.gen(function* () {
        // Decoding upper-cases, so a wire reading of "abc" would encode; the built value does not.
        const Upper = Schema.String.pipe(
          Schema.decodeTo(
            Schema.String,
            SchemaTransformation.transformEffect({
              decode: (text: string) => Effect.succeed(text.toUpperCase()),
              encode: (text: string) =>
                text === text.toUpperCase()
                  ? Effect.succeed(text)
                  : Effect.fail(
                      new SchemaIssue.InvalidValue(
                        { message: "must be upper case" },
                        text,
                      ),
                    ),
            }),
          ),
        );
        const error = yield* Effect.flip(sent(Upper, "abc"));
        expect(error).toBeInstanceOf(Schema.SchemaError);
        expect((error as Schema.SchemaError).message).toBe(
          "must be upper case",
        );
        expect(yield* sent(Upper, "ABC")).toBe('"ABC"');
      }),
  );

  it.effect("does not mix the forms field by field", () =>
    Effect.gen(function* () {
      const Pair = Schema.Struct({
        a: Schema.FiniteFromString,
        b: Schema.FiniteFromString,
      });
      const error = yield* Effect.flip(sent(Pair, { a: 1, b: "2" }));
      expect(error).toBeInstanceOf(Schema.SchemaError);
    }),
  );

  it.effect(
    "keeps a union member's fields, or refuses, under the strict default",
    () =>
      Effect.gen(function* () {
        const Filter = Schema.Union([
          Schema.Struct({ owner: Schema.String }),
          Schema.Struct({ owner: Schema.String, limit: Schema.Number }),
        ]);
        expect(yield* sent(Filter, { owner: "a", limit: 5 })).toBe(
          '{"owner":"a","limit":5}',
        );
        const Either = Schema.Union([
          Schema.Struct({ a: Schema.String }),
          Schema.Struct({ b: Schema.String }),
        ]);
        const error = yield* Effect.flip(sent(Either, { a: "x", b: "y" }));
        expect(error).toBeInstanceOf(Schema.SchemaError);
      }),
  );

  it.effect(
    "reads a renamed field by its wire name and refuses both names",
    () =>
      Effect.gen(function* () {
        const Renamed = Schema.Struct({
          a: Schema.optionalKey(Schema.String),
        }).pipe(Schema.encodeKeys({ a: "A" }));
        expect(yield* sent(Renamed, { a: "x" })).toBe('{"A":"x"}');
        expect(yield* sent(Renamed, { A: "x" })).toBe('{"A":"x"}');
        const error = yield* Effect.flip(sent(Renamed, { a: "y", A: "x" }));
        expect(error).toBeInstanceOf(Schema.SchemaError);
      }),
  );

  it.effect("fills a constructor default, or keeps a given value", () =>
    Effect.gen(function* () {
      const Paged = Schema.Struct({
        limit: Schema.Number.pipe(
          Schema.withConstructorDefault(Effect.succeed(25)),
        ),
      });
      expect(yield* sent(Paged, {})).toBe('{"limit":25}');
      expect(yield* sent(Paged, { limit: 5 })).toBe('{"limit":5}');
    }),
  );

  it.effect("takes plain values for brands and classes", () =>
    Effect.gen(function* () {
      const Id = Schema.String.pipe(Schema.brand("Id"));
      expect(yield* sent(Schema.Struct({ id: Id }), { id: "a" })).toBe(
        '{"id":"a"}',
      );
      const Short = Schema.String.check(Schema.isMaxLength(2)).pipe(
        Schema.brand("Short"),
      );
      const error = yield* Effect.flip(
        sent(Schema.Struct({ id: Short }), { id: "abc" }),
      );
      expect(error).toBeInstanceOf(Schema.SchemaError);
      class Thing extends Schema.Class<Thing>("Thing")({
        id: Schema.FiniteFromString,
      }) {}
      for (const input of [new Thing({ id: 1 }), { id: 1 }, { id: "1" }])
        expect(yield* sent(Thing, input)).toBe('{"id":"1"}');
    }),
  );

  it.effect(
    "encodes a value already in the wire form again where both forms are text",
    () =>
      Effect.gen(function* () {
        // The one edge the rule states: "aGk=" fits the application form, so it is encoded.
        expect(yield* sent(Schema.StringFromBase64, "aGk=")).toBe('"YUdrPQ=="');
        expect(yield* sent(Schema.StringFromBase64, "hi")).toBe('"aGk="');
      }),
  );
});

describe("parse options", () => {
  it.effect("are Effect's, chosen by the consumer", () =>
    Effect.gen(function* () {
      const written = yield* sent(Person, {
        name: "Ada",
        age: 36,
        extra: true,
      }).pipe(Effect.provideService(Request.ParseOptions, loose));
      expect(written).toBe('{"name":"Ada","age":"36"}');
    }),
  );

  it.effect("stay strict when they do not name excess keys", () =>
    Effect.gen(function* () {
      const input = { name: "Ada", age: "many", extra: true };
      const error = yield* Effect.flip(
        sent(Person, input).pipe(
          Effect.provideService(Request.ParseOptions, { errors: "all" }),
        ),
      );
      expect(error).toBeInstanceOf(Schema.SchemaError);
      const message = (error as Schema.SchemaError).message;
      expect(message).toContain('["extra"]');
      expect(message).toContain('["age"]');
    }),
  );

  it.effect("reach a query, a header and a path value", () =>
    Effect.gen(function* () {
      const request = Request.get("").pipe(
        Request.path`/things/${Request.pathValue("id", Schema.FiniteFromString)}`,
        Request.query(Schema.Struct({ page: Schema.FiniteFromString })),
        Request.headers(Schema.Struct({ "x-tenant": Schema.String })),
      );
      const input = {
        path: { id: 1 },
        query: { page: 2, stray: 1 },
        headers: { "x-tenant": "a", stray: "b" },
      };
      const error = yield* Effect.flip(compile(request, input as never));
      expect(error).toBeInstanceOf(Schema.SchemaError);
      const compiled = yield* compile(request, input as never).pipe(
        Effect.provideService(Request.ParseOptions, loose),
      );
      expect(compiled.request.url).toBe("/things/1?page=2");
      expect(compiled.headerLines).toEqual([["x-tenant", "a"]]);
    }),
  );
});

describe("never worse than plain Effect", () => {
  class Item extends Schema.Class<Item>("Item")({
    id: Schema.FiniteFromString,
    tags: Schema.Array(Schema.String),
  }) {}
  const corpus: ReadonlyArray<readonly [string, Schema.Top, unknown]> = [
    ["struct", Person, { name: "Ada", age: 36 }],
    [
      "optional fields",
      Schema.Struct({
        a: Schema.optionalKey(Schema.String),
        b: Schema.optional(Schema.Number),
      }),
      { a: "x" },
    ],
    [
      "union",
      Schema.Union([
        Schema.Struct({ owner: Schema.String }),
        Schema.Struct({ owner: Schema.String, limit: Schema.Number }),
      ]),
      { owner: "a", limit: 5 },
    ],
    [
      "tagged union",
      Schema.Union([
        Schema.TaggedStruct("A", { a: Schema.String }),
        Schema.TaggedStruct("B", { b: Schema.Number }),
      ]),
      { _tag: "B", b: 1 },
    ],
    [
      "rename",
      Schema.Struct({ pageSize: Schema.Number }).pipe(
        Schema.encodeKeys({ pageSize: "page_size" }),
      ),
      { pageSize: 10 },
    ],
    [
      "constructor default",
      Schema.Struct({
        limit: Schema.Number.pipe(
          Schema.withConstructorDefault(Effect.succeed(25)),
        ),
      }),
      {},
    ],
    ["class", Item, { id: 1, tags: ["a"] }],
    [
      "nested list",
      Schema.Struct({ items: Schema.Array(Item) }),
      { items: [{ id: 1, tags: [] }] },
    ],
    [
      "record",
      Schema.Record(Schema.String, Schema.FiniteFromString),
      { a: 1, b: 2 },
    ],
    [
      "option codec",
      Schema.Struct({ note: Schema.OptionFromNullOr(Schema.String) }),
      { note: Option.some("x") },
    ],
    [
      "optional option",
      Schema.Struct({ note: Schema.OptionFromOptional(Schema.String) }),
      { note: Option.none() },
    ],
    [
      "date",
      Schema.Struct({ at: Schema.Date }),
      { at: new Date("2026-12-02T00:00:00.000Z") },
    ],
  ];

  for (const [name, schema, input] of corpus)
    for (const options of [strict, loose])
      it.effect(
        `${name}, ${options === strict ? "strict" : "ignoring excess keys"}`,
        () =>
          Effect.gen(function* () {
            const json = Schema.toCodecJson(schema);
            const expected = yield* Effect.flatMap(
              Effect.mapError(
                schema.makeEffect(input as never, { parseOptions: options }),
                (issue) => new Schema.SchemaError(issue),
              ),
              (value) => Schema.encodeEffect(json)(value as never, options),
            ) as Effect.Effect<unknown, unknown>;
            const body = yield* sent(schema, input).pipe(
              Effect.provideService(Request.ParseOptions, options),
            );
            expect(JSON.parse(body)).toEqual(expected);
          }),
      );

  const queries: ReadonlyArray<readonly [string, Schema.Top, unknown]> = [
    [
      "query struct",
      Schema.Struct({ page: Schema.FiniteFromString }),
      { page: 2 },
    ],
    [
      "query renamed",
      Schema.Struct({ pageSize: Schema.FiniteFromString }).pipe(
        Schema.encodeKeys({ pageSize: "page_size" }),
      ),
      { pageSize: 5 },
    ],
    [
      "query union",
      Schema.Union([
        Schema.Struct({ q: Schema.String }),
        Schema.Struct({ q: Schema.String, limit: Schema.FiniteFromString }),
      ]),
      { q: "a", limit: 5 },
    ],
  ];
  for (const [name, schema, input] of queries)
    it.effect(name, () =>
      Effect.gen(function* () {
        const written = yield* effectWrites(schema, input);
        const url = yield* urlOf(
          Request.get("/x").pipe(Request.query(schema as never)) as never,
          { query: input } as never,
        ) as Effect.Effect<string, unknown>;
        const expected = UrlEncoding.defaults.query(
          UrlEncoding.queryEntries(written as never),
        );
        expect(url).toBe(`/x?${expected}`);
      }),
    );
  const headerCases: ReadonlyArray<readonly [string, Schema.Top, unknown]> = [
    [
      "header struct",
      Schema.Struct({ "x-page": Schema.FiniteFromString }),
      { "x-page": 2 },
    ],
    [
      "header renamed",
      Schema.Struct({ tenant: Schema.String }).pipe(
        Schema.encodeKeys({ tenant: "X-Tenant" }),
      ),
      { tenant: "a" },
    ],
    [
      "header optional",
      Schema.Struct({
        a: Schema.optionalKey(Schema.String),
        b: Schema.String,
      }),
      { b: "x" },
    ],
  ];
  for (const [name, schema, input] of headerCases)
    it.effect(name, () =>
      Effect.gen(function* () {
        const written = yield* effectWrites(schema, input);
        const compiled = yield* compile(
          Request.get("/x").pipe(Request.headers(schema as never)) as never,
          { headers: input } as never,
        ) as Effect.Effect<Request.Compiled, unknown>;
        expect(compiled.headerLines).toEqual(
          Object.entries(written as Record<string, string>),
        );
      }),
    );

  const pathCases: ReadonlyArray<readonly [string, Schema.Top, unknown]> = [
    ["path number", Schema.FiniteFromString, 7],
    ["path text with reserved characters", Schema.String, "a b/c?d#e"],
    ["path brand", Schema.String.pipe(Schema.brand("Id")), "x%y"],
  ];
  const escapes: ReadonlyArray<readonly [string, (text: string) => string]> = [
    ["the default escape", UrlEncoding.defaults.path],
    [
      "a configured escape",
      (text) =>
        encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, (escape) =>
          escape.toLowerCase(),
        ),
    ],
  ];
  for (const [name, schema, input] of pathCases)
    for (const [escaping, escape] of escapes)
      it.effect(`${name}, after ${escaping}`, () =>
        Effect.gen(function* () {
          const written = (yield* effectWrites(
            Schema.Struct({ id: schema }),
            { id: input },
          )) as { readonly id: string };
          const url = yield* urlOf(
            Request.get("").pipe(
              Request.path`/x/${Request.pathValue("id", schema as never)}`,
            ) as never,
            { path: { id: input } } as never,
          ).pipe(
            Effect.provideService(UrlEncoding.UrlEncoding, {
              ...UrlEncoding.defaults,
              path: escape,
            }),
          ) as Effect.Effect<string, unknown>;
          expect(url).toBe(`/x/${escape(String(written.id))}`);
        }),
      );
});

describe("a container goes to Effect as it is", () => {
  const Rows = Schema.Array(
    Schema.Struct({ limit: Schema.optionalKey(Schema.String) }),
  );
  const containers: ReadonlyArray<readonly [string, () => unknown]> = [
    [
      "an array with a symbol key",
      () => Object.assign([{ limit: "a" }], { [Symbol("audit")]: 1 }),
    ],
    [
      "an array with its own iterator",
      () =>
        Object.defineProperty([{ limit: "a" }], Symbol.iterator, {
          value: function* () {
            yield { limit: "substituted" };
          },
        }),
    ],
    [
      "a sparse array",
      () => {
        const cells: Array<unknown> = [];
        cells[1] = { limit: "b" };
        return cells;
      },
    ],
    [
      "an array with a hidden cell",
      () =>
        Object.defineProperty([{ limit: "a" }, { limit: "b" }], "0", {
          enumerable: false,
        }),
    ],
    [
      "an array with an inherited cell",
      () => {
        const cells: Array<unknown> = [undefined, { limit: "b" }];
        delete cells[0];
        Object.setPrototypeOf(
          cells,
          Object.create(Array.prototype, { 0: { value: { limit: "a" } } }),
        );
        return cells;
      },
    ],
    ["an array behind a proxy", () => new Proxy([{ limit: "a" }], {})],
    [
      "an array whose cell getter throws",
      () =>
        Object.defineProperty([{}], "0", {
          get() {
            throw new Error("boom");
          },
        }),
    ],
    ["an item with an undefined key", () => [{ limit: "a", extra: undefined }]],
  ];

  /** What a run gives: the JSON text it sends, or the message of what stopped it. */
  const settle = (
    effect: Effect.Effect<unknown, unknown>,
    text: (value: unknown) => string,
  ) =>
    Effect.map(Effect.exit(effect), (exit) =>
      Exit.isSuccess(exit)
        ? { sent: text(exit.value) }
        : { stopped: String(Cause.squash(exit.cause)) },
    );

  for (const [name, make] of containers)
    for (const options of [strict, loose])
      it.effect(
        `${name}, ${options === strict ? "strict" : "ignoring excess keys"}`,
        () =>
          Effect.gen(function* () {
            const expected = yield* settle(
              Effect.flatMap(
                Effect.mapError(
                  Rows.makeEffect(make() as never, { parseOptions: options }),
                  (issue) => new Schema.SchemaError(issue),
                ),
                (value) =>
                  Schema.encodeEffect(Schema.toCodecJson(Rows))(value, options),
              ),
              (value) => JSON.stringify(value),
            );
            const actual = yield* settle(
              sent(Rows, make()).pipe(
                Effect.provideService(Request.ParseOptions, options),
              ),
              String,
            );
            expect(actual).toEqual(expected);
          }),
      );
});

describe("schema failures", () => {
  it.effect("name the field before anything is sent", () =>
    Effect.gen(function* () {
      const request = Request.get("/x").pipe(
        Request.query(Schema.Struct({ page: Schema.FiniteFromString })),
      );
      expect(
        yield* schemaFailure(request, { query: { page: "x" as never } }),
      ).toBe(
        'Expected number\n  at ["page"]\nExpected a finite number\n  at ["page"]',
      );
    }),
  );
});
