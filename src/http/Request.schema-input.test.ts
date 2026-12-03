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
import { bodyText, empty, synthetic } from "../../test/support.js";
import * as Body from "./Body.js";
import * as Operation from "./Operation.js";
import * as Request from "./Request.js";
import * as Response from "./Response.js";
import * as UrlEncoding from "./UrlEncoding.js";

const strict: SchemaAST.ParseOptions = { onExcessProperty: "error" };
/** Effect's own default for excess keys, which a consumer chooses by name. */
const loose: SchemaAST.ParseOptions = { onExcessProperty: "ignore" };

const optionsName = (options: SchemaAST.ParseOptions) =>
  options === strict ? "strict" : "ignoring excess keys";

/**
 * The form of a parity case's value, which decides the plain Effect calls it is compared with.
 *
 * - `"application"`: the value built by the constructor, then encoded, and the value encoded as it
 *   is with `Schema.encodeUnknownEffect`. Both apply, and the second does not share the library's
 *   pipeline.
 * - `"built"`: an application value that plain encoding refuses because building it changes it,
 *   such as a constructor default filling a field or a class built from a plain object. Only the
 *   first applies.
 * - `"wire"`: a value the constructor refuses, decoded, then encoded.
 */
type Form = "application" | "built" | "wire";

/** A parity case: its name, the schema, the value and the value's form. */
type Case = readonly [
  name: string,
  schema: Schema.Top,
  input: unknown,
  form: Form,
];

/**
 * What plain Effect writes for a case's value, by every call its form names, with the same options
 * and the given codec for encoding. Each case is checked to have the form it claims, so a value
 * the constructor takes cannot pass as the wire form.
 */
const effectWrites = (
  [, schema, input, form]: Case,
  options: SchemaAST.ParseOptions = strict,
  codec: Schema.Top = schema,
) =>
  Effect.gen(function* () {
    // The cases need no services, which `Schema.Top` cannot say.
    const contract = schema as Schema.Codec<unknown, unknown>;
    const writer = codec as Schema.Codec<unknown, unknown>;
    const encode = (value: unknown) =>
      Schema.encodeEffect(writer)(value, options);
    const constructed = Effect.mapError(
      contract.makeEffect(input, { parseOptions: options }),
      (issue) => new Schema.SchemaError(issue),
    );
    const plain = Schema.encodeUnknownEffect(writer)(input, options);
    switch (form) {
      case "application":
        return [yield* Effect.flatMap(constructed, encode), yield* plain];
      case "built":
        expect(Exit.isFailure(yield* Effect.exit(plain))).toBe(true);
        return [yield* Effect.flatMap(constructed, encode)];
      case "wire":
        expect(Exit.isFailure(yield* Effect.exit(constructed))).toBe(true);
        return [
          yield* Effect.flatMap(
            Schema.decodeUnknownEffect(contract)(input, options),
            encode,
          ),
        ];
    }
  });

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

  it.effect("refuses a value the schema rejects, with each form's reason", () =>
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

  // #439: Effect's struct constructor takes each field's constructed type, so its typed input keeps
  // a brand. A plain object with a branded field fits neither typed form once another field's two
  // forms differ, in Request.Input as in `makeEffect`, though it is accepted at run time.
  it.effect(
    "types a branded field beside a converted one as Effect's constructor does",
    () =>
      Effect.gen(function* () {
        const Id = Schema.String.pipe(Schema.brand("Id"));
        const Member = Schema.Struct({ id: Id, age: Schema.FiniteFromString });
        const create = Request.post("/people").pipe(
          Request.body(Body.jsonSchema(Member)),
        );
        const plain = { id: "alice", age: 20 };
        const typeCheck = () => {
          // @ts-expect-error: the plain id lacks the brand, and the number is not the wire form
          void compile(create, { body: plain });
          // @ts-expect-error: plain Effect refuses the same object
          void Member.makeEffect(plain);
          void compile(create, { body: { id: "alice", age: "20" } });
          void compile(create, { body: { id: Id.make("alice"), age: 20 } });
        };
        void typeCheck;
        const written = '{"id":"alice","age":"20"}';
        expect(yield* sent(Member, plain)).toBe(written);
        expect(
          yield* Effect.map(
            Member.makeEffect(plain as never, { parseOptions: strict }),
            (value) => JSON.stringify(Schema.encodeSync(Member)(value)),
          ),
        ).toBe(written);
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

  it.effect("reach every schema when provided around an operation", () =>
    Effect.gen(function* () {
      const server = synthetic(() => empty(204));
      const operation = Operation.make(
        Request.post("https://api.test").pipe(
          Request.path`/things/${Request.pathValue("id", Schema.FiniteFromString)}`,
          Request.query(Schema.Struct({ page: Schema.FiniteFromString })),
          Request.headers(Schema.Struct({ "x-tenant": Schema.String })),
          Request.body(Body.jsonSchema(Person)),
        ),
        Response.status(204, Body.empty),
      );
      const input = {
        path: { id: 1 },
        query: { page: 2, stray: 1 },
        headers: { "x-tenant": "a", stray: "b" },
        body: { name: "Ada", age: 36, stray: true },
      };
      const error = yield* Effect.flip(
        operation.execute(input as never).pipe(Effect.provide(server.layer)),
      );
      expect(error).toBeInstanceOf(Schema.SchemaError);
      expect(server.exchanges).toHaveLength(0);
      yield* operation
        .execute(input as never)
        .pipe(
          Effect.provideService(Request.ParseOptions, loose),
          Effect.provide(server.layer),
        );
      expect(server.exchanges).toHaveLength(1);
      const [exchange] = server.exchanges;
      expect(exchange?.url).toBe("https://api.test/things/1?page=2");
      expect(exchange?.headerLines).toEqual([
        ["x-tenant", "a"],
        ["content-type", "application/json"],
        ["content-length", "25"],
      ]);
      expect(exchange && bodyText(exchange.request)).toBe(
        '{"name":"Ada","age":"36"}',
      );
    }),
  );
});

describe("never worse than plain Effect", () => {
  class Item extends Schema.Class<Item>("Item")({
    id: Schema.FiniteFromString,
    tags: Schema.Array(Schema.String),
  }) {}
  const Renamed = Schema.Struct({ pageSize: Schema.Number }).pipe(
    Schema.encodeKeys({ pageSize: "page_size" }),
  );
  const Counts = Schema.Record(Schema.String, Schema.FiniteFromString);
  const Note = Schema.Struct({ note: Schema.OptionFromNullOr(Schema.String) });
  const corpus: ReadonlyArray<Case> = [
    ["struct", Person, { name: "Ada", age: 36 }, "application"],
    ["struct, wire form", Person, { name: "Ada", age: "36" }, "wire"],
    [
      "optional fields",
      Schema.Struct({
        a: Schema.optionalKey(Schema.String),
        b: Schema.optional(Schema.Number),
      }),
      { a: "x" },
      "application",
    ],
    [
      "union",
      Schema.Union([
        Schema.Struct({ owner: Schema.String }),
        Schema.Struct({ owner: Schema.String, limit: Schema.Number }),
      ]),
      { owner: "a", limit: 5 },
      "application",
    ],
    [
      "tagged union",
      Schema.Union([
        Schema.TaggedStruct("A", { a: Schema.String }),
        Schema.TaggedStruct("B", { b: Schema.Number }),
      ]),
      { _tag: "B", b: 1 },
      "application",
    ],
    ["rename", Renamed, { pageSize: 10 }, "application"],
    ["rename, wire form", Renamed, { page_size: 10 }, "wire"],
    [
      "constructor default",
      Schema.Struct({
        limit: Schema.Number.pipe(
          Schema.withConstructorDefault(Effect.succeed(25)),
        ),
      }),
      {},
      "built",
    ],
    ["class", Item, { id: 1, tags: ["a"] }, "built"],
    ["class, wire form", Item, { id: "1", tags: ["a"] }, "wire"],
    [
      "nested list",
      Schema.Struct({ items: Schema.Array(Item) }),
      { items: [{ id: 1, tags: [] }] },
      "built",
    ],
    ["record", Counts, { a: 1, b: 2 }, "application"],
    ["record, wire form", Counts, { a: "1", b: "02" }, "wire"],
    ["option codec", Note, { note: Option.some("x") }, "application"],
    ["option codec, wire form", Note, { note: "x" }, "wire"],
    [
      "optional option",
      Schema.Struct({ note: Schema.OptionFromOptional(Schema.String) }),
      { note: Option.none() },
      "application",
    ],
    [
      "date",
      Schema.Struct({ at: Schema.Date }),
      { at: new Date("2026-12-02T00:00:00.000Z") },
      "application",
    ],
  ];

  for (const testCase of corpus)
    for (const options of [strict, loose]) {
      const [name, schema, input] = testCase;
      it.effect(`${name}, ${optionsName(options)}`, () =>
        Effect.gen(function* () {
          const written = yield* effectWrites(
            testCase,
            options,
            Schema.toCodecJson(schema),
          );
          const body = yield* sent(schema, input).pipe(
            Effect.provideService(Request.ParseOptions, options),
          );
          for (const expected of written)
            expect(JSON.parse(body)).toEqual(expected);
        }),
      );
    }

  const PageQuery = Schema.Struct({ page: Schema.FiniteFromString });
  const RenamedQuery = Schema.Struct({
    pageSize: Schema.FiniteFromString,
  }).pipe(Schema.encodeKeys({ pageSize: "page_size" }));
  // Ignoring excess keys, the first member's constructor would take a wire `limit`, so the
  // wire case uses members that no wire value can construct.
  const Pages = Schema.Union([
    PageQuery,
    Schema.Struct({ cursor: Schema.String }),
  ]);
  const queries: ReadonlyArray<Case> = [
    ["query struct", PageQuery, { page: 2 }, "application"],
    ["query struct, wire form", PageQuery, { page: "02" }, "wire"],
    ["query renamed", RenamedQuery, { pageSize: 5 }, "application"],
    ["query renamed, wire form", RenamedQuery, { page_size: "05" }, "wire"],
    [
      "query union",
      Schema.Union([
        Schema.Struct({ q: Schema.String }),
        Schema.Struct({ q: Schema.String, limit: Schema.FiniteFromString }),
      ]),
      { q: "a", limit: 5 },
      "application",
    ],
    ["query union, wire form", Pages, { page: "02" }, "wire"],
  ];
  for (const testCase of queries)
    for (const options of [strict, loose]) {
      const [name, schema, input] = testCase;
      it.effect(`${name}, ${optionsName(options)}`, () =>
        Effect.gen(function* () {
          const written = yield* effectWrites(testCase, options);
          const url = yield* (
            urlOf(
              Request.get("/x").pipe(Request.query(schema as never)) as never,
              { query: input } as never,
            ) as Effect.Effect<string, unknown>
          ).pipe(Effect.provideService(Request.ParseOptions, options));
          for (const expected of written)
            expect(url).toBe(
              `/x?${UrlEncoding.defaults.query(
                UrlEncoding.queryEntries(expected as never),
              )}`,
            );
        }),
      );
    }

  const PageHeader = Schema.Struct({ "x-page": Schema.FiniteFromString });
  const RenamedHeader = Schema.Struct({ tenant: Schema.String }).pipe(
    Schema.encodeKeys({ tenant: "X-Tenant" }),
  );
  const headerCases: ReadonlyArray<Case> = [
    ["header struct", PageHeader, { "x-page": 2 }, "application"],
    ["header struct, wire form", PageHeader, { "x-page": "02" }, "wire"],
    ["header renamed", RenamedHeader, { tenant: "a" }, "application"],
    ["header renamed, wire form", RenamedHeader, { "X-Tenant": "a" }, "wire"],
    [
      "header optional",
      Schema.Struct({
        a: Schema.optionalKey(Schema.String),
        b: Schema.String,
      }),
      { b: "x" },
      "application",
    ],
  ];
  for (const testCase of headerCases)
    for (const options of [strict, loose]) {
      const [name, schema, input] = testCase;
      it.effect(`${name}, ${optionsName(options)}`, () =>
        Effect.gen(function* () {
          const written = yield* effectWrites(testCase, options);
          const compiled = yield* (
            compile(
              Request.get("/x").pipe(Request.headers(schema as never)) as never,
              { headers: input } as never,
            ) as Effect.Effect<Request.Compiled, unknown>
          ).pipe(Effect.provideService(Request.ParseOptions, options));
          for (const expected of written)
            expect(compiled.headerLines).toEqual(
              Object.entries(expected as Record<string, string>),
            );
        }),
      );
    }

  const pathCases: ReadonlyArray<Case> = [
    ["path number", Schema.FiniteFromString, 7, "application"],
    ["path number, wire form", Schema.FiniteFromString, "07", "wire"],
    [
      "path text with reserved characters",
      Schema.String,
      "a b/c?d#e",
      "application",
    ],
    [
      "path brand",
      Schema.String.pipe(Schema.brand("Id")),
      "x%y",
      "application",
    ],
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
  for (const [name, schema, input, form] of pathCases)
    for (const [escaping, escape] of escapes)
      for (const options of [strict, loose])
        it.effect(`${name}, after ${escaping}, ${optionsName(options)}`, () =>
          Effect.gen(function* () {
            // A path value goes through a struct of its one field.
            const written = yield* effectWrites(
              [name, Schema.Struct({ id: schema }), { id: input }, form],
              options,
            );
            const url = yield* (
              urlOf(
                Request.get("").pipe(
                  Request.path`/x/${Request.pathValue("id", schema as never)}`,
                ) as never,
                { path: { id: input } } as never,
              ) as Effect.Effect<string, unknown>
            ).pipe(
              Effect.provideService(UrlEncoding.UrlEncoding, {
                ...UrlEncoding.defaults,
                path: escape,
              }),
              Effect.provideService(Request.ParseOptions, options),
            );
            for (const expected of written)
              expect(url).toBe(
                `/x/${escape(String((expected as { readonly id: unknown }).id))}`,
              );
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

// The call's input and its `path` hold values as a struct holds its fields, so a value is found
// where Effect finds a struct's field, own or inherited.
describe("a value is found where Effect finds a struct's field", () => {
  /** What plain Effect writes for a value of `contract`, under the strict default. */
  const plainWrites = <S extends Schema.Codec<unknown, unknown>>(
    contract: S,
    value: unknown,
  ) =>
    Effect.flatMap(
      Effect.mapError(
        contract.makeEffect(value, { parseOptions: strict }),
        (issue) => new Schema.SchemaError(issue),
      ),
      (made) => Schema.encodeEffect(contract)(made, strict),
    );

  const inherited: ReadonlyArray<readonly [string, () => object]> = [
    ["an inherited field", () => Object.create({ id: 7 })],
    [
      "an inherited getter that is not enumerable",
      () =>
        Object.create(
          Object.defineProperty({}, "id", { get: () => 7, enumerable: false }),
        ),
    ],
  ];
  for (const [name, make] of inherited)
    it.effect(`reads a path value from ${name}`, () =>
      Effect.gen(function* () {
        const written = yield* plainWrites(
          Schema.Struct({ id: Schema.FiniteFromString }) as Schema.Codec<
            unknown,
            unknown
          >,
          make(),
        );
        expect(written).toEqual({ id: "7" });
        const url = yield* urlOf(
          Request.get("").pipe(
            Request.path`/x/${Request.pathValue("id", Schema.FiniteFromString)}`,
          ),
          { path: make() } as never,
        );
        expect(url).toBe("/x/7");
      }),
    );

  const withDefault = Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed("default")),
  );
  const template = (name: string, schema: Schema.Top) =>
    Request.get("").pipe(
      Request.path`/x/${Request.pathValue(name, schema as never)}`,
    ) as Request.Request<unknown, unknown, never>;

  it.effect("keeps a path getter's defect, as Effect does", () =>
    Effect.gen(function* () {
      const sentinel = new Error("getter");
      const path = () => ({
        get id(): number {
          throw sentinel;
        },
      });
      const plain = yield* Effect.exit(
        plainWrites(
          Schema.Struct({ id: Schema.FiniteFromString }) as Schema.Codec<
            unknown,
            unknown
          >,
          path(),
        ),
      );
      const actual = yield* Effect.exit(
        urlOf(template("id", Schema.FiniteFromString), { path: path() }),
      );
      for (const exit of [plain, actual]) {
        expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(sentinel);
      }
    }),
  );

  // A path Effect does not read as an object is refused as Effect refuses it, not read as empty.
  for (const [name, path] of [
    ["an array with the field", Object.assign([], { id: "7" })],
    ["null", null],
    ["text", "7"],
  ] as const)
    it.effect(`refuses ${name} as a path, as Effect does`, () =>
      Effect.gen(function* () {
        const contract = Schema.Struct({ id: withDefault });
        const plain = yield* Effect.flip(
          Schema.decodeUnknownEffect(contract)(path, strict),
        );
        const error = yield* Effect.flip(
          urlOf(template("id", withDefault), { path }),
        );
        expect(error).toBeInstanceOf(Schema.SchemaError);
        expect((error as Schema.SchemaError).message).toContain(plain.message);
      }),
    );

  it.effect(
    "stops at the first value that fails, before reading the next",
    () =>
      Effect.gen(function* () {
        const sentinel = new Error("later getter");
        let reads = 0;
        const path = () => ({
          a: "bad",
          get b(): string {
            reads += 1;
            throw sentinel;
          },
        });
        const plain = yield* Effect.exit(
          Schema.decodeUnknownEffect(
            Schema.Struct({ a: Schema.FiniteFromString, b: Schema.String }),
          )(path(), strict),
        );
        expect(Exit.isFailure(plain) && Cause.hasDies(plain.cause)).toBe(false);
        expect(reads).toBe(0);
        const error = yield* Effect.flip(
          urlOf(
            Request.get("").pipe(
              Request.path`/${Request.pathValue("a", Schema.FiniteFromString)}/${Request.pathValue("b")}`,
            ) as Request.Request<unknown, unknown, never>,
            { path: path() },
          ),
        );
        expect(error).toBeInstanceOf(Schema.SchemaError);
        expect(String(error)).toContain('["a"]');
        expect(reads).toBe(0);
      }),
  );

  it.effect("reads a getter once for a name the template repeats", () =>
    Effect.gen(function* () {
      let reads = 0;
      const url = yield* urlOf(
        Request.get("").pipe(
          Request.path`/x/${Request.pathValue("id", Schema.FiniteFromString)}/${Request.pathValue("id", Schema.FiniteFromString)}`,
        ) as Request.Request<unknown, unknown, never>,
        {
          path: {
            get id() {
              reads += 1;
              return reads;
            },
          },
        },
      );
      expect(url).toBe("/x/1/1");
      expect(reads).toBe(1);
    }),
  );

  // Effect 4.0.7 finds a field named after an Object.prototype member through the prototype, and
  // later versions need it to be the object's own. Either way the value's schema sees what plain
  // Effect sees in the path, not what an ordinary object would inherit.
  it.effect("reads a name on Object.prototype as Effect reads the path", () =>
    Effect.gen(function* () {
      const path = Object.create(null) as object;
      const written = (yield* plainWrites(
        Schema.Struct({ toString: withDefault }) as Schema.Codec<
          unknown,
          unknown
        >,
        path,
      )) as { readonly toString: string };
      const url = yield* urlOf(template("toString", withDefault), { path });
      expect(url).toBe(`/x/${written.toString}`);
    }),
  );
  it.effect("reads a query group the input inherits", () =>
    Effect.gen(function* () {
      const Filter = Schema.Struct({ k: withDefault });
      const input = Object.create({ query: { k: "provided" } });
      expect(
        yield* plainWrites(
          Schema.Struct({ query: Filter }) as Schema.Codec<unknown, unknown>,
          input,
        ),
      ).toEqual({ query: { k: "provided" } });
      const url = yield* urlOf(
        Request.get("/x").pipe(Request.query(Filter)),
        input,
      );
      expect(url).toBe("/x?k=provided");
    }),
  );

  // The call's input is the library's container, so a callable one holds its groups too.
  it.effect("reads a group from a callable input", () =>
    Effect.gen(function* () {
      const url = yield* urlOf(
        Request.get("/x").pipe(
          Request.query(Schema.Struct({ k: withDefault })),
        ),
        Object.assign(() => undefined, { query: { k: "provided" } }) as never,
      );
      expect(url).toBe("/x?k=provided");
    }),
  );

  it.effect("reads a header group the input inherits", () =>
    Effect.gen(function* () {
      const Tenant = Schema.Struct({ "x-tenant": withDefault });
      const input = Object.create({ headers: { "x-tenant": "provided" } });
      expect(
        yield* plainWrites(
          Schema.Struct({ headers: Tenant }) as Schema.Codec<unknown, unknown>,
          input,
        ),
      ).toEqual({ headers: { "x-tenant": "provided" } });
      const compiled = yield* compile(
        Request.get("/x").pipe(Request.headers(Tenant)),
        input,
      );
      expect(compiled.headerLines).toEqual([["x-tenant", "provided"]]);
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
