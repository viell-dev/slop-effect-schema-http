import { runInNewContext } from "node:vm";
import { describe, expect, expectTypeOf, it, vi } from "@effect/vitest";
import {
  Cause,
  Chunk,
  DateTime,
  Effect,
  Exit,
  Option,
  Redacted,
  Schema,
} from "effect";
import { HttpBody, HttpClientError, UrlParams } from "effect/http";
import {
  empty as emptyReply,
  probeBody,
  response,
} from "../../test/support.js";
import * as Body from "./Body.js";
import * as Request from "./Request.js";

const bytesOf = (body: HttpBody.HttpBody): Uint8Array => {
  if (body._tag !== "Uint8Array") throw new Error(`body is ${body._tag}`);
  return body.body;
};

const textOf = (body: HttpBody.HttpBody): string =>
  new TextDecoder().decode(bytesOf(body));

const contentTypeOf = (body: HttpBody.HttpBody): string | undefined =>
  "contentType" in body ? body.contentType : undefined;

const reply = (body: BodyInit | null, contentType?: string) =>
  response(
    new globalThis.Response(body, {
      status: 200,
      ...(contentType === undefined
        ? {}
        : { headers: { "content-type": contentType } }),
    }),
  );

const decodeErrorReason = (exit: Exit.Exit<unknown, unknown>) => {
  if (!Exit.isFailure(exit)) throw new Error("expected a failure");
  const error = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  if (error === undefined || error._tag !== "Fail")
    throw new Error("expected a typed failure");
  if (!HttpClientError.isHttpClientError(error.error))
    throw new Error("expected an HttpClientError");
  return error.error.reason;
};

const jsonRefusal = (
  write: Effect.Effect<
    HttpBody.HttpBody,
    HttpBody.HttpBodyError | Schema.SchemaError
  >,
  message: string,
) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(write);
    expect(error).toBeInstanceOf(HttpBody.HttpBodyError);
    expect(error).toHaveProperty("reason._tag", "JsonError");
    expect(error).toHaveProperty(
      "cause.message",
      expect.stringContaining(message),
    );
    expect(error.message).toContain(message);
  });

/** What a run gives: the text written, or the kind of failure that stopped it. */
const outcome = (exit: Exit.Exit<HttpBody.HttpBody, unknown>) => {
  if (Exit.isSuccess(exit)) return { sent: textOf(exit.value) };
  const error = Cause.squash(exit.cause);
  if (HttpBody.isHttpBodyError(error))
    return error.reason._tag === "SchemaError"
      ? { schema: String(error.reason.issue) }
      : { json: error.reason._tag };
  if (Schema.isSchemaError(error)) return { schema: String(error.issue) };
  return { defect: String(error) };
};

/**
 * Check that `Body.jsonSchema` writes what Effect's own `HttpBody.jsonSchema` writes for an
 * application value, with the strict options the library uses by default.
 */
const writesAsEffect = (schema: Schema.Top, value: unknown) =>
  Effect.gen(function* () {
    const expected = yield* Effect.exit(
      HttpBody.jsonSchema(schema as never, { onExcessProperty: "error" })(
        value as never,
      ) as Effect.Effect<HttpBody.HttpBody, unknown>,
    );
    const actual = yield* Effect.exit(
      Body.jsonSchema(schema).encode(value as never) as Effect.Effect<
        HttpBody.HttpBody,
        unknown
      >,
    );
    expect(outcome(actual)).toEqual(outcome(expected));
  });

describe("writer protection for open schemas", () => {
  const open = Schema.Struct({});
  const composed = Body.json.pipe(Body.encodeSchema(open));
  const multipart = Body.formData.pipe(
    Body.encodeSchema(Schema.fromFormData(open)),
  );
  const symbol = Symbol("extra");
  const sparse = [1, 2, 3];
  delete sparse[1];
  const cases = [
    [NaN, '$["v"] must be a finite number'],
    [Infinity, '$["v"] must be a finite number'],
    [-Infinity, '$["v"] must be a finite number'],
    [[1, undefined], '$["v"][1] cannot encode undefined'],
    [sparse, '$["v"][1] cannot encode undefined'],
    [[Symbol("v")], '$["v"][0] cannot encode a symbol'],
    [[() => 1], '$["v"][0] cannot encode a function'],
    [Symbol("v"), '$["v"] cannot encode a symbol'],
    [() => 1, '$["v"] cannot encode a function'],
    [1n, '$["v"] cannot encode a bigint'],
    [Object(1n), '$["v"] cannot encode a bigint'],
    [Object(NaN), '$["v"] must be a finite number'],
  ] as const;

  // https://github.com/viell-dev/slop-effect-schema-http/issues/256
  it.effect("refuses lossy positions in composed open JSON", () =>
    Effect.gen(function* () {
      for (const [v, message] of cases)
        yield* jsonRefusal(composed.encode({ v }), message);
    }),
  );

  it.effect("leaves Body.jsonSchema's open positions to Effect's writer", () =>
    Effect.gen(function* () {
      for (const [v] of cases) yield* writesAsEffect(open, { v });
      // JSON.stringify writes NaN as null; the limits page lists it.
      expect(
        textOf(yield* Body.jsonSchema(open).encode({ v: NaN, extra: "kept" })),
      ).toBe('{"v":null,"extra":"kept"}');
      // JSON.stringify writes no text for these, so the body is empty, as the limits page says.
      for (const v of [() => 1, Symbol("v")]) {
        yield* writesAsEffect(Schema.Any, v);
        const body = yield* Body.jsonSchema(Schema.Any).encode(v);
        expect(body).toMatchObject({
          _tag: "Uint8Array",
          contentType: "application/json",
          body: { length: 0 },
        });
      }
    }),
  );

  // https://github.com/Effect-TS/effect/issues/11349
  it.effect("ends a cyclic value under a form link as Effect's link does", () =>
    Effect.gen(function* () {
      const cycle: { next?: unknown } = {};
      cycle.next = cycle;
      const links = [
        [multipart, Schema.fromFormData(open)],
        [
          Body.urlEncoded.pipe(
            Body.encodeSchema(Schema.fromURLSearchParams(open)),
          ),
          Schema.fromURLSearchParams(open),
        ],
      ] as const;
      for (const [encoder, schema] of links) {
        const expected = yield* Effect.exit(
          Effect.map(
            Schema.encodeUnknownEffect(schema)(cycle, {
              onExcessProperty: "error",
            }),
            () => HttpBody.empty,
          ),
        );
        const actual = yield* Effect.exit(
          encoder.encode(cycle as never) as Effect.Effect<
            HttpBody.HttpBody,
            unknown
          >,
        );
        // Effect's link dies here; compare how the run ended as well as what ended it.
        expect(Exit.isFailure(expected)).toBe(true);
        expect(Exit.isFailure(actual)).toBe(true);
        if (Exit.isFailure(expected) && Exit.isFailure(actual))
          expect([
            Cause.hasDies(actual.cause),
            Cause.hasFails(actual.cause),
          ]).toEqual([
            Cause.hasDies(expected.cause),
            Cause.hasFails(expected.cause),
          ]);
        expect(outcome(actual)).toEqual(outcome(expected));
      }
    }),
  );

  it.effect("refuses a symbol field in composed open JSON", () =>
    Effect.gen(function* () {
      yield* jsonRefusal(
        composed.encode({ a: 1, [symbol]: "kept" }),
        "$[Symbol(extra)] cannot encode a symbol field name",
      );
    }),
  );

  it.effect("leaves Body.jsonSchema's symbol fields to Effect", () =>
    Effect.gen(function* () {
      const input = { a: 1, [symbol]: "kept" };
      for (const schema of [
        open,
        Schema.Unknown,
        Schema.Record(Schema.String, Schema.Unknown),
        Schema.ObjectKeyword,
        Schema.suspend(() => Schema.Record(Schema.String, Schema.Unknown)),
      ])
        yield* writesAsEffect(schema, input);
      yield* writesAsEffect(Schema.ObjectKeyword, { a: { [symbol]: "kept" } });
      yield* writesAsEffect(
        Schema.Struct({ p: Schema.Array(Schema.ObjectKeyword) }),
        { p: [{ a: "1", [symbol]: "kept" }] },
      );
      yield* writesAsEffect(
        Schema.Union([
          Schema.Struct({ p: Schema.Struct({ v: Schema.Finite }) }),
          Schema.Struct({ p: open }),
        ]),
        { p: { v: NaN, extra: "keep" } },
      );
    }),
  );

  it.effect(
    "validates the value JSON would write without reading an array position or getter twice",
    () =>
      Effect.gen(function* () {
        const hidden = Object.defineProperty([1], "0", {
          value: NaN,
          enumerable: false,
        });
        const inherited = [1];
        delete inherited[0];
        Object.setPrototypeOf(inherited, { 0: NaN });
        const custom = Object.defineProperty({}, "toJSON", {
          value: () => ({ v: NaN }),
        });
        for (const array of [hidden, inherited])
          yield* jsonRefusal(
            Body.json.encode(array),
            "$[0] must be a finite number",
          );
        yield* jsonRefusal(
          Body.json.encode(custom),
          '$["v"] must be a finite number',
        );

        for (const first of [NaN, 1]) {
          let reads = 0;
          const read = () => (++reads === 1 ? first : first === 1 ? NaN : 1);
          const changing = {
            get v() {
              return read();
            },
          };
          if (first === 1)
            expect(textOf(yield* Body.json.encode(changing))).toBe('{"v":1}');
          else
            yield* jsonRefusal(
              Body.json.encode(changing),
              '$["v"] must be a finite number',
            );
          expect(reads).toBe(1);
        }

        let calls = 0;
        const keep = {
          v: NaN,
          [symbol]: "original",
          toJSON() {
            calls++;
            return { v: 42 };
          },
        };
        expect(
          textOf(
            yield* Body.json.encode({
              keep,
              absent: undefined,
              [symbol]: undefined,
            }),
          ),
        ).toBe('{"keep":{"v":42}}');
        expect(calls).toBe(1);
      }),
  );

  it.effect(
    "preserves a typed failure for cycles and accepts shared values",
    () =>
      Effect.gen(function* () {
        const shared = { v: 1 };
        expect(textOf(yield* Body.json.encode([shared, shared]))).toBe(
          '[{"v":1},{"v":1}]',
        );
        const cycle: { next?: unknown } = {};
        cycle.next = cycle;
        yield* jsonRefusal(
          Body.json.encode(cycle),
          '$["next"] contains a circular reference',
        );
      }),
  );

  it.effect("keeps JSON writer exceptions from caller code as defects", () =>
    Effect.gen(function* () {
      const defect = new TypeError("caller code");
      const revoked = Proxy.revocable({}, {});
      revoked.revoke();
      for (const value of [
        {
          toJSON() {
            throw defect;
          },
        },
        {
          get v() {
            throw defect;
          },
        },
        new Proxy(
          {},
          {
            ownKeys() {
              throw defect;
            },
          },
        ),
      ]) {
        expect(yield* Effect.exit(Body.json.encode(value))).toEqual(
          Exit.die(defect),
        );
      }
      expect(yield* Effect.exit(Body.json.encode(revoked.proxy))).toMatchObject(
        {
          cause: { reasons: [{ _tag: "Die", defect: expect.any(TypeError) }] },
        },
      );
    }),
  );

  // https://github.com/viell-dev/slop-effect-schema-http/issues/418
  it.effect(
    "writes what Effect's form link writes for values a form skips",
    () =>
      Effect.gen(function* () {
        const link = Schema.fromFormData(open);
        for (const input of [
          { v: NaN, extra: "keep" },
          { v: null },
          { v: new Date(0) },
          { v: ["keep", { inner: 1 }] },
          { v: ["keep", undefined] },
          { [symbol]: "v" },
        ]) {
          const written = yield* Effect.flatMap(
            Effect.mapError(
              link.makeEffect(input as never, {
                parseOptions: { onExcessProperty: "error" },
              }),
              (issue) => new Schema.SchemaError(issue),
            ),
            (value) =>
              Schema.encodeEffect(link)(value, { onExcessProperty: "error" }),
          );
          const body = yield* multipart.encode(input);
          expect(
            body._tag === "FormData" && Array.from(body.formData.entries()),
          ).toEqual(Array.from(written.entries()));
        }
      }),
  );

  it.effect(
    "writes existing multipart bracket paths, repeated values and files",
    () =>
      Effect.gen(function* () {
        const file = new File(["content"], "sample.txt");
        const body = yield* multipart.encode({
          person: { name: "Ada", absent: undefined },
          tags: ["first", "second"],
          mixed: ["text", { name: "other" }],
          file,
        });
        expect(
          body._tag === "FormData" && Array.from(body.formData.entries()),
        ).toEqual([
          ["person[name]", "Ada"],
          ["tags", "first"],
          ["tags", "second"],
          ["mixed[0]", "text"],
          ["mixed[1][name]", "other"],
          ["file", file],
        ]);
      }),
  );

  it.effect(
    "reads a form schema through a lazy link and lets caller exceptions die",
    () =>
      Effect.gen(function* () {
        const defect = new TypeError("caller getter");
        let contract: Schema.fromFormData<typeof open> | undefined = undefined;
        const suspended = Schema.suspend(() => {
          if (!contract) throw new Error("encoder construction must stay lazy");
          return contract;
        });
        const lazy = Body.formData.pipe(Body.encodeSchema(suspended));
        contract = Schema.fromFormData(open);
        const body = yield* lazy.encode({ k: "v" });
        expect(
          body._tag === "FormData" && Array.from(body.formData.entries()),
        ).toEqual([["k", "v"]]);
        const result = yield* Effect.exit(
          lazy.encode({
            nested: {
              get bad() {
                throw defect;
              },
            },
          }),
        );
        expect(result).toEqual(Exit.die(defect));
      }),
  );

  it.effect("writes a URL-encoded form a schema supplies", () =>
    Effect.gen(function* () {
      const Form = Schema.Struct({
        user: Schema.String,
        age: Schema.FiniteFromString,
        tags: Schema.Array(Schema.String),
        note: Schema.optionalKey(Schema.String),
        filter: Schema.Struct({ a: Schema.String }),
      });
      const form = Body.urlEncoded.pipe(Body.encodeSchema(Form));
      expectTypeOf(form.encode)
        .parameter(0)
        .toEqualTypeOf<Request.Input<typeof Form>>();
      expect(
        textOf(
          yield* form.encode({
            user: "a b",
            age: 5,
            tags: ["x", "y"],
            filter: { a: "1" },
          }),
        ),
      ).toBe("user=a+b&age=5&tags=x&tags=y&filter%5Ba%5D=1");
      // The record, pairs and URLSearchParams forms type-check directly as well.
      for (const value of [
        { k: "v", n: 1, list: ["a", 1n, true] },
        [["k", "v"]] as const,
        new URLSearchParams("k=v"),
        UrlParams.make([["k", "v"]]),
      ])
        expect(textOf(yield* Body.urlEncoded.encode(value))).toMatch(/^k=v/);
    }),
  );

  it.effect(
    "writes schema-backed URL-encoded fields and checks prepared ones",
    () =>
      Effect.gen(function* () {
        const fromSearchParams = Body.encoder((params: URLSearchParams) =>
          Effect.sync(() => HttpBody.urlParams(params)),
        ).pipe(Body.encodeSchema(Schema.fromURLSearchParams(open)));
        expect(textOf(yield* fromSearchParams.encode({ k: ["a", "b"] }))).toBe(
          "k=a&k=b",
        );

        const record = Body.urlEncoded.pipe(
          Body.encodeSchema(Schema.RecordFromUrlParams),
        );
        expect(textOf(yield* record.encode({ k: ["a", "b"] }))).toBe("k=a&k=b");
        const bad = yield* Effect.flip(
          Body.urlEncoded.encode(UrlParams.make([["k", { x: 1 } as never]])),
        );
        expect(bad.message).toContain('["k"]');
        expect(
          textOf(
            yield* Body.urlEncoded.encode(
              UrlParams.make([["k", Redacted.make("a+b")]]),
            ),
          ),
        ).toBe("k=a%2Bb");
      }),
  );
});

const bodyError = <A>(write: Effect.Effect<A, unknown>, message: string) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(write);
    expect(error).toBeInstanceOf(HttpBody.HttpBodyError);
    expect(error).toHaveProperty("message", message);
  });

const deepArray = (count: number) => {
  const root: unknown[] = [];
  let tail = root;
  for (let index = 0; index < count; index++) {
    const child: unknown[] = [];
    tail.push(child);
    tail = child;
  }
  return root;
};

const deepObject = (count: number) => {
  const root: Record<string, unknown> = {};
  let tail = root;
  for (let index = 0; index < count; index++) {
    const child: Record<string, unknown> = {};
    tail["n"] = child;
    tail = child;
  }
  return root;
};

const jsonText = (value: unknown) =>
  textOf(Effect.runSync(Body.json.encode(value)));

/** A built-in whose standard tag a tag property hides. */
const tagged = <A extends object>(value: A): A =>
  Object.defineProperty(value, Symbol.toStringTag, {
    value: "Object",
    configurable: true,
  });

/** The JSON writer as it loads without Node's brand helpers, as in a browser. */
const portableWriter = async () => {
  const builtin = Object.getOwnPropertyDescriptor(process, "getBuiltinModule")!;
  try {
    Object.defineProperty(process, "getBuiltinModule", {
      ...builtin,
      value: undefined,
    });
    vi.resetModules();
    return await import("./internal/json-body.js");
  } finally {
    Object.defineProperty(process, "getBuiltinModule", builtin);
    vi.resetModules();
  }
};

const taggedBuiltins = () =>
  [
    ["Map", tagged(new Map([["k", "v"]]))],
    ["Set", tagged(new Set(["v"]))],
    ["WeakMap", tagged(new WeakMap())],
    ["WeakSet", tagged(new WeakSet())],
    ["ArrayBuffer", tagged(new ArrayBuffer(1))],
    ["RegExp", tagged(/x/)],
    ["Error", tagged(new Error("hidden"))],
    ["Promise", tagged(Promise.resolve(1))],
    ["Array Iterator", tagged([1].values())],
    ["Map Iterator", tagged(new Map().keys())],
    ["Generator", tagged((function* () {})())],
  ] as const;

// https://github.com/viell-dev/slop-effect-schema-http/issues/256
describe("a writer refuses what its representation cannot carry", () => {
  const symbol = Symbol("extra");
  it.effect("refuses JSON objects whose content is not in their fields", () =>
    Effect.gen(function* () {
      for (const [kind, value] of [
        ["Map", new Map([["k", "v"]])],
        ["Set", new Set(["v"])],
        ["WeakMap", new WeakMap()],
        ["WeakSet", new WeakSet()],
        ["ArrayBuffer", new ArrayBuffer(1)],
        ["Uint8Array", new Uint8Array([65])],
        ["Float64Array", new Float64Array([1])],
        ["DataView", new DataView(new ArrayBuffer(1))],
        ["RegExp", /x/],
        ["Error", new Error("hidden")],
        ["URLSearchParams", new URLSearchParams("k=v")],
        ["FormData", new FormData()],
        ["Headers", new Headers({ k: "v" })],
        ["Blob", new Blob(["bytes"])],
        ["File", new File(["bytes"], "sample.txt")],
        ["Promise", Promise.resolve(1)],
        ["a boxed symbol", Object(Symbol("s")) as object],
      ] as const) {
        const message = `JSON body at $["v"] cannot encode ${kind}`;
        yield* jsonRefusal(Body.json.encode({ v: value }), message);
        yield* jsonRefusal(
          Body.json.encode({ v: { toJSON: () => value } }),
          message,
        );
      }
      const reparented = Object.setPrototypeOf(new Map([["k", 1]]), null);
      yield* jsonRefusal(
        Body.json.encode([reparented]),
        "$[0] cannot encode Map",
      );
      const map = Body.json.pipe(
        Body.encodeSchema(Schema.ReadonlyMap(Schema.String, Schema.Number)),
      );
      yield* jsonRefusal(
        map.encode(new Map([["k", 1]])),
        "$ cannot encode Map",
      );
    }),
  );

  it.effect(
    "writes objects whose content is their fields or their toJSON",
    () =>
      Effect.gen(function* () {
        class Point {
          constructor(
            readonly x: number,
            readonly y: number,
          ) {}
        }
        class Person extends Schema.Class<Person>("Person")({
          name: Schema.String,
        }) {}
        const omitted = { toJSON: () => undefined };
        const value = {
          plain: { a: 1 },
          empty: {},
          bare: Object.assign(Object.create(null) as object, { a: 1 }),
          point: new Point(1, 2),
          person: new Person({ name: "Ada" }),
          option: Option.some(1),
          chunk: Chunk.make("value"),
          stamp: DateTime.makeUnsafe("2026-01-01"),
          invalid: new Date(NaN),
          boxes: [Object(1), Object("s"), Object(false)],
          omitted,
        };
        const text = textOf(yield* Body.json.encode(value));
        expect(text).toBe(JSON.stringify(value));
        expect(JSON.parse(text)).toMatchObject({ invalid: null });
        yield* jsonRefusal(
          Body.json.encode([omitted]),
          "$[0] cannot encode undefined in an array",
        );
      }),
  );

  it("calls an inherited toJSON once per value, as native JSON does", () => {
    let calls = 0;
    // oxlint-disable-next-line no-extend-native -- Exercise an inherited toJSON, then remove it below.
    Object.defineProperty(Object.prototype, "toJSON", {
      value(this: unknown) {
        calls++;
        return this;
      },
      configurable: true,
      writable: true,
    });
    try {
      const value = { a: [1, { b: 2 }] };
      const text = textOf(Effect.runSync(Body.json.encode(value)));
      const written = calls;
      calls = 0;
      expect(text).toBe(JSON.stringify(value));
      expect(written).toBe(calls);
    } finally {
      delete (Object.prototype as { toJSON?: unknown }).toJSON;
    }
  });

  it("copies fields that an assignment would not create", () => {
    const parsed: unknown = JSON.parse('{"__proto__":1,"toString":2,"a":[3]}');
    expect(jsonText(parsed)).toBe('{"__proto__":1,"toString":2,"a":[3]}');
    let sets = 0;
    const setter = {
      set() {
        sets++;
      },
      configurable: true,
    };
    // oxlint-disable-next-line no-extend-native -- Exercise inherited setters, then remove them below.
    Object.defineProperty(Object.prototype, "polluted", setter);
    try {
      expect(jsonText({ polluted: 1 })).toBe('{"polluted":1}');
      expect(sets).toBe(0);
    } finally {
      delete (Object.prototype as { polluted?: unknown }).polluted;
    }
    const hole: unknown[] = [];
    hole[1] = "b";
    // oxlint-disable-next-line no-extend-native -- Exercise an inherited position, then remove it below.
    Object.defineProperty(Array.prototype, "0", {
      value: "inherited",
      writable: true,
      configurable: true,
    });
    try {
      expect(jsonText({ hole })).toBe(JSON.stringify({ hole }));
    } finally {
      delete (Array.prototype as { 0?: unknown })[0];
      // Deleting a position leaves the prototype's length behind.
      // oxlint-disable-next-line no-extend-native -- Restore the prototype after this isolated test.
      Array.prototype.length = 0;
    }
  });

  it.effect(
    "refuses built-ins a tag property disguises, and a reparented BigInt box with fields",
    () =>
      Effect.gen(function* () {
        for (const [kind, value] of taggedBuiltins())
          yield* jsonRefusal(
            Body.json.encode({ v: value }),
            `$["v"] cannot encode ${kind}`,
          );
        const box = Object.assign(
          Object.setPrototypeOf(Object(1n), Object.prototype),
          { a: 1 },
        );
        yield* jsonRefusal(
          Body.json.encode({ v: box }),
          '$["v"] cannot encode a bigint',
        );
        // Node tests the brand, so an object that only inherits from Error.prototype is written,
        // with or without fields of its own.
        expect(
          textOf(
            yield* Body.json.encode({
              bare: Object.create(Error.prototype) as object,
              fields: Object.assign(Object.create(Error.prototype) as object, {
                a: 1,
              }),
            }),
          ),
        ).toBe('{"bare":{},"fields":{"a":1}}');
      }),
  );

  it.effect(
    "refuses a deep value in linear time",
    () =>
      Effect.gen(function* () {
        // A quadratic path took about 15 s at 256,000 levels; a linear one takes about 1 s.
        const depth = 200_000;
        let list: unknown = Infinity;
        let record: unknown = Infinity;
        let nestedForm: unknown = null;
        for (let index = 0; index < depth; index++) {
          list = [list];
          record = { n: record };
          nestedForm = { n: nestedForm };
        }
        for (const [write, prefix] of [
          [Body.json.encode(list), "JSON body at $[0][0]"],
          [Body.json.encode(record), 'JSON body at $["n"]["n"]'],
          [
            Body.urlEncoded.encode(nestedForm as never),
            'URL-encoded body at $["n"]["n"]',
          ],
        ] as const) {
          const start = performance.now();
          const error = yield* Effect.flip(write);
          expect(performance.now() - start).toBeLessThan(6_000);
          expect(error.message.startsWith(prefix)).toBe(true);
        }
      }),
    60_000,
  );

  it.effect("refuses extra fields on arrays and boxes", () =>
    Effect.gen(function* () {
      const converted = Object.assign(Object(1), {
        [Symbol.toPrimitive]: () => 5,
      });
      expect(textOf(yield* Body.json.encode({ v: converted }))).toBe('{"v":5}');
      yield* jsonRefusal(
        Body.json.encode({ v: Object.assign([1], { extra: "kept" }) }),
        '$["v"]["extra"] cannot encode an extra array field',
      );
      yield* jsonRefusal(
        Body.json.encode({ v: Object.assign([1], { [symbol]: "kept" }) }),
        '$["v"][Symbol(extra)] cannot encode an extra array field',
      );
      yield* jsonRefusal(
        Body.json.encode({ v: Object.assign(Object(1), { extra: "kept" }) }),
        '$["v"]["extra"] cannot encode a field of a boxed number',
      );
      const accessor = Object.defineProperty([1], "extra", {
        get: () => {
          throw new Error("an accessor outside the positions is not read");
        },
        enumerable: true,
      });
      yield* jsonRefusal(
        Body.json.encode(accessor),
        '$["extra"] cannot encode an extra array field',
      );
      const absent = Object.assign([1], { extra: undefined });
      expect(textOf(yield* Body.json.encode(absent))).toBe("[1]");
    }),
  );

  it.effect("adds no depth limit of its own and types the engine's", () =>
    Effect.gen(function* () {
      // Engines differ: recent ones write plain data at any depth, older ones run out of stack.
      // Effect's HttpBody.json, 0.18.0's writer, is the reference, in this same pipeline.
      // 4,000 levels fit Node 24's native limit, so a limit of the writer's own fails there too.
      for (const depth of [4_000, 2 ** 16])
        for (const nest of [deepArray, deepObject]) {
          const reference = yield* Effect.exit(HttpBody.json(nest(depth)));
          const exit = yield* Effect.exit(Body.json.encode(nest(depth)));
          if (Exit.isSuccess(reference)) {
            expect(Exit.isSuccess(exit) && textOf(exit.value)).toBe(
              textOf(reference.value),
            );
            continue;
          }
          expect(reference.cause.reasons[0]).toHaveProperty(
            "error.cause",
            expect.any(RangeError),
          );
          // Where the reference runs out of stack, the writer fails with a typed error, not a defect.
          const reason = Exit.isFailure(exit)
            ? exit.cause.reasons[0]
            : undefined;
          expect(reason?._tag).toBe("Fail");
          const failure = reason?._tag === "Fail" ? reason.error : undefined;
          expect(failure).toBeInstanceOf(HttpBody.HttpBodyError);
          expect(failure).toHaveProperty("reason._tag", "JsonError");
          expect(failure).toHaveProperty("cause", expect.any(RangeError));
          expect(failure).toHaveProperty(
            "message",
            expect.stringContaining("JSON body could not be written"),
          );
        }
      for (const box of [
        Object.setPrototypeOf(Object(5), null),
        Object.setPrototypeOf(Object("s"), null),
      ])
        yield* jsonRefusal(Body.json.encode(box), "$ cannot convert a boxed");
    }),
  );

  it.effect("refuses what text, bytes and empty bodies cannot write", () =>
    Effect.gen(function* () {
      for (const [write, message] of [
        [
          Body.text.encode({ a: "1" } as never),
          "Text body at $ must be a string",
        ],
        [
          Body.bytes.encode(["a", "b"] as never),
          "Bytes body at $ must be a Uint8Array",
        ],
        [
          Body.bytes.encode(new Uint16Array([1]) as never),
          "Bytes body at $ must be a Uint8Array",
        ],
        [
          Body.empty.encode("kept" as never),
          "Empty body at $ must have no value",
        ],
        [
          Body.text.pipe(Body.encodeSchema(Schema.Any)).encode({ a: 1 }),
          "Text body at $ must be a string",
        ],
      ] as const)
        yield* bodyError(write, message);
      const bytes = runInNewContext("new Uint8Array([65])") as Uint8Array;
      expect(textOf(yield* Body.bytes.encode(bytes))).toBe("A");
      expect(textOf(yield* Body.bytes.encode(Buffer.from("B")))).toBe("B");
      expect((yield* Body.empty.encode(undefined))._tag).toBe("Empty");
    }),
  );

  it.effect(
    "sends a form from another implementation and refuses a non-form",
    () =>
      Effect.gen(function* () {
        class OtherFormData {
          readonly #entries: Array<[string, string]> = [["k", "v"]];
          append(name: string, value: string) {
            this.#entries.push([name, value]);
          }
          entries() {
            return this.#entries[Symbol.iterator]();
          }
          get [Symbol.toStringTag]() {
            return "FormData";
          }
        }
        const other = new OtherFormData() as unknown as FormData;
        const body = yield* Body.formData.encode(other);
        expect(body._tag === "FormData" && body.formData).toBe(other);
        for (const value of [{ k: "v" }, new URLSearchParams("k=v"), "k=v"])
          yield* bodyError(
            Body.formData.encode(value as never),
            "Multipart body at $ must be FormData",
          );
      }),
  );

  it.effect("reports URL-encoded pair refusals with their path", () =>
    Effect.gen(function* () {
      for (const [params, message] of [
        [
          UrlParams.make([["k", { x: 1 } as never]]),
          '$["k"] must be text, a number, a bigint or a boolean',
        ],
        [
          UrlParams.make(
            Object.assign([["k", "v"]], { extra: "keep" }) as never,
          ),
          '$["extra"] cannot encode an extra array field',
        ],
        [
          UrlParams.make([
            Object.assign(["k", "v"], { extra: "keep" }),
          ] as never),
          '$[0]["extra"] cannot encode an extra array field',
        ],
      ] as const)
        yield* bodyError(
          Body.urlEncoded.encode(params as never),
          `URL-encoded body at ${message}`,
        );
    }),
  );

  it("checks values in the portable JSON path without Node brand helpers", async () => {
    const portable = await portableWriter();
    const write = (value: unknown) =>
      Effect.runSync(Effect.exit(portable.encode(value)));
    const written = (value: unknown) => {
      const exit = write(value);
      if (!Exit.isSuccess(exit)) throw new Error("expected a body");
      return textOf(exit.value);
    };
    const refused = (value: unknown) => {
      const exit = write(value);
      const reason = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
      return reason?._tag === "Fail" ? reason.error.message : "written";
    };
    expect(
      written(runInNewContext("({ k: new Number(4), other: { x: 1 } })")),
    ).toBe('{"k":4,"other":{"x":1}}');
    expect(written({ empty: {}, bare: Object.create(null) as object })).toBe(
      '{"empty":{},"bare":{}}',
    );
    for (const [expression, message] of [
      [
        "Object.setPrototypeOf(Object(2n), Object.prototype)",
        "cannot encode a bigint",
      ],
      ["Object.setPrototypeOf(Object(2n), null)", "cannot encode a bigint"],
      [
        'Object.setPrototypeOf(Object(Symbol("x")), null)',
        "cannot encode a boxed symbol",
      ],
      ["Object.setPrototypeOf(new Map([[1, 2]]), null)", "cannot encode Map"],
      [
        "Object.defineProperty(new Number(NaN), Symbol.toStringTag, { value: 'Plain' })",
        "must be a finite number",
      ],
      ["new Number(NaN)", "must be a finite number"],
      ['new Map([["k", "v"]])', "cannot encode Map"],
    ] as const)
      expect(refused({ v: runInNewContext(expression) })).toContain(message);
    expect(refused({ v: new Blob(["bytes"]) })).toContain("cannot encode Blob");
    for (const [kind, value] of taggedBuiltins())
      expect(refused({ v: value })).toContain(`cannot encode ${kind}`);
    // Without a brand test, a fieldless object is judged by its prototype; one with fields is not.
    expect(refused({ v: Object.create(Error.prototype) as object })).toContain(
      "cannot encode Error",
    );
    expect(
      written({
        v: Object.assign(Object.create(Error.prototype) as object, { a: 1 }),
      }),
    ).toBe('{"v":{"a":1}}');
  });
});

describe("Body.json", () => {
  it.effect("encodes JSON with its content type", () =>
    Effect.gen(function* () {
      const body = yield* Body.json.encode({ name: "Ada", tags: ["x"] });
      expect(contentTypeOf(body)).toBe("application/json");
      expect(JSON.parse(textOf(body))).toEqual({ name: "Ada", tags: ["x"] });
    }),
  );

  it.effect("fails encoding a value JSON cannot represent", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Body.json.encode({ id: 1n }));
      expect(error).toBeInstanceOf(HttpBody.HttpBodyError);
    }),
  );

  it.effect(
    "encodes undefined as an empty JSON body and refuses a function or symbol",
    () =>
      Effect.gen(function* () {
        const body = yield* Body.json.encode(undefined);
        expect(contentTypeOf(body)).toBe("application/json");
        expect(bytesOf(body).length).toBe(0);
        for (const value of [() => 1, Symbol("x")]) {
          const error = yield* Effect.flip(Body.json.encode(value));
          expect(error).toHaveProperty(
            "cause.message",
            expect.stringContaining("JSON body at $"),
          );
        }
      }),
  );

  it.effect("decodes any JSON value, including null", () =>
    Effect.gen(function* () {
      expect(yield* Body.json.decode(reply('{"a":[1,true,null]}'))).toEqual({
        a: [1, true, null],
      });
      expect(yield* Body.json.decode(reply("null"))).toBeNull();
      expect(yield* Body.json.decode(reply("42"))).toBe(42);
    }),
  );

  it.effect("ignores the response content type", () =>
    Effect.gen(function* () {
      expect(
        yield* Body.json.decode(reply('{"ok":true}', "text/html")),
      ).toEqual({ ok: true });
    }),
  );

  it.effect("rejects an empty body as a decode error rather than null", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Body.json.decode(reply("", "application/json")),
      );
      expect(decodeErrorReason(exit)._tag).toBe("DecodeError");
    }),
  );

  it.effect("rejects malformed JSON as a decode error", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Body.json.decode(reply(")]}',\n{}", "application/json")),
      );
      const reason = decodeErrorReason(exit);
      expect(reason._tag).toBe("DecodeError");
      expect(reason).toMatchObject({ cause: expect.any(SyntaxError) });
    }),
  );

  it("advertises application/json", () => {
    expect(Body.json.mediaType).toBe("application/json");
  });
});

describe("Body.text", () => {
  it.effect("encodes UTF-8 text/plain", () =>
    Effect.gen(function* () {
      const body = yield* Body.text.encode("Grüße ✓");
      expect(contentTypeOf(body)).toBe("text/plain");
      expect(Array.from(bytesOf(body))).toEqual(
        Array.from(new TextEncoder().encode("Grüße ✓")),
      );
    }),
  );

  it.effect("decodes UTF-8 text", () =>
    Effect.gen(function* () {
      expect(yield* Body.text.decode(reply("Grüße ✓"))).toBe("Grüße ✓");
      expect(yield* Body.text.decode(reply(null))).toBe("");
    }),
  );

  // https://github.com/viell-dev/slop-effect-schema-http/issues/27
  it.effect(
    "uses lenient UTF-8 decoding even when Content-Type names another charset",
    () =>
      Effect.gen(function* () {
        const input = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0xe4, 0xff]);
        expect(
          yield* Body.text.decode(
            reply(input, "text/plain; charset=iso-8859-1"),
          ),
        ).toBe("A\ufffd\ufffd");
        expect(Array.from(yield* Body.bytes.decode(reply(input)))).toEqual(
          Array.from(input),
        );
      }),
  );

  it("advertises text/plain", () => {
    expect(Body.text.mediaType).toBe("text/plain");
  });
});

describe("Body.bytes", () => {
  it.effect("encodes the exact bytes as application/octet-stream", () =>
    Effect.gen(function* () {
      const input = new Uint8Array([0xef, 0xbb, 0xbf, 0x00, 0xff]);
      const body = yield* Body.bytes.encode(input);
      expect(contentTypeOf(body)).toBe("application/octet-stream");
      expect(Array.from(bytesOf(body))).toEqual(Array.from(input));
    }),
  );

  it.effect("decodes the exact bytes, keeping a BOM and invalid UTF-8", () =>
    Effect.gen(function* () {
      const input = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0xe4, 0xff]);
      const decoded = yield* Body.bytes.decode(reply(input, "text/csv"));
      expect(decoded).toBeInstanceOf(Uint8Array);
      expect(Array.from(decoded)).toEqual(Array.from(input));
    }),
  );

  it("advertises application/octet-stream", () => {
    expect(Body.bytes.mediaType).toBe("application/octet-stream");
  });
});

describe("Body.formData", () => {
  // https://github.com/viell-dev/slop-effect-schema-http/issues/256
  it.effect(
    "keeps a prepared form through a schema, and refuses a non-form",
    () =>
      Effect.gen(function* () {
        const fields = Body.formData.pipe(
          Body.encodeSchema(
            Schema.fromFormData(Schema.Struct({ k: Schema.String })),
          ),
        );
        const prepared = new FormData();
        prepared.append("k", "v");
        const body = yield* fields.encode(prepared);
        expect(
          body._tag === "FormData" && Array.from(body.formData.entries()),
        ).toEqual([["k", "v"]]);
        // An open struct takes the form object itself as its application form, which holds no
        // own fields, so the prepared entries are not written. Plain Effect does the same.
        const open = Body.formData.pipe(
          Body.encodeSchema(Schema.fromFormData(Schema.Struct({}))),
        );
        const reencoded = yield* open.encode(prepared);
        expect(
          reencoded._tag === "FormData" &&
            Array.from(reencoded.formData.entries()),
        ).toEqual([]);
        const failure = yield* Effect.flip(
          Body.formData.pipe(Body.encodeSchema(Schema.Any)).encode({ k: "v" }),
        );
        expect(failure).toBeInstanceOf(HttpBody.HttpBodyError);
        expect(failure.message).toBe("Multipart body at $ must be FormData");
      }),
  );

  it.effect(
    "encodes FormData and leaves its Content-Type to the transport",
    () =>
      Effect.gen(function* () {
        const form = new FormData();
        form.append("label", "report");
        const body = yield* Body.formData.encode(form);
        expect(body._tag).toBe("FormData");
        expect(contentTypeOf(body)).toBeUndefined();
      }),
  );

  it.effect("decodes a multipart response", () =>
    Effect.gen(function* () {
      const form = new FormData();
      form.append("meta", '{"id":1}');
      form.append("file", new Blob([new Uint8Array([1, 2, 3])]), "data.bin");
      const decoded = yield* Body.formData.decode(
        response(new globalThis.Response(form)),
      );
      expect(decoded.get("meta")).toBe('{"id":1}');
      const file = decoded.get("file");
      expect(file).toBeInstanceOf(Blob);
      expect(
        Array.from(
          new Uint8Array(
            yield* Effect.promise(() => (file as Blob).arrayBuffer()),
          ),
        ),
      ).toEqual([1, 2, 3]);
    }),
  );
});

describe("Body.urlEncoded", () => {
  it.effect("encodes ordered parameters as form-urlencoded", () =>
    Effect.gen(function* () {
      const body = yield* Body.urlEncoded.encode(
        UrlParams.fromInput([
          ["grant_type", "password"],
          ["scope", "a b"],
          ["scope", "c"],
        ]),
      );
      expect(contentTypeOf(body)).toBe("application/x-www-form-urlencoded");
      expect(textOf(body)).toBe("grant_type=password&scope=a+b&scope=c");
    }),
  );

  it.effect(
    "decodes a form-urlencoded response with every value as a string",
    () =>
      Effect.gen(function* () {
        const params = yield* Body.urlEncoded.decode(
          reply("access_token=t&expires_in=3600&scope=a&scope=b"),
        );
        expect(params.params).toEqual([
          ["access_token", "t"],
          ["expires_in", "3600"],
          ["scope", "a"],
          ["scope", "b"],
        ]);
      }),
  );
});

/** The message of `Body.urlEncoded`'s refusal of a value only JavaScript can pass. */
const urlEncodedRefusal = (value: unknown) =>
  Effect.map(
    Effect.flip(Body.urlEncoded.encode(value as never)),
    (error) => error.message,
  );

// https://github.com/viell-dev/slop-effect-schema-http/issues/256
describe("Body.urlEncoded from untyped callers", () => {
  it.effect("writes what UrlParams.fromInput reads, as 0.18.0 did", () =>
    Effect.gen(function* () {
      for (const [value, text] of [
        [{ k: "v" }, "k=v"],
        [
          {
            k: "a b",
            n: 1,
            on: true,
            big: 10n,
            list: ["x", "y"],
            absent: undefined,
          },
          "k=a+b&n=1&on=true&big=10&list=x&list=y",
        ],
        [{ a: { b: "1", c: { d: "2" } } }, "a%5Bb%5D=1&a%5Bc%5D%5Bd%5D=2"],
        [
          { token: Redacted.make("secret"), none: [], nothing: {} },
          "token=secret",
        ],
        [new URLSearchParams("k=v&k=w&e=a+b"), "k=v&k=w&e=a+b"],
        [
          [
            ["k", "v"],
            ["k", "w"],
          ],
          "k=v&k=w",
        ],
        [{ m: new Map([["k", "v"]]) }, "m%5Bk%5D=v"],
        [UrlParams.make([["n", 1 as never]]), "n=1"],
      ] as const)
        expect(textOf(yield* Body.urlEncoded.encode(value as never))).toBe(
          text,
        );
    }),
  );

  it.effect(
    "refuses what that reading would drop or write as something else",
    () =>
      Effect.gen(function* () {
        const scalar =
          "must be text, a number, a bigint, a boolean, or a record of them";
        for (const [value, message] of [
          [{ k: "v", d: new Date(0) }, '$["d"] cannot encode Date'],
          [{ k: null }, `$["k"] ${scalar}`],
          [{ k: Symbol("s") }, `$["k"] ${scalar}`],
          [{ k: Redacted.make({ a: 1 }) }, `$["k"] ${scalar}`],
          [
            { k: [["a"]] },
            '$["k"][0] cannot encode a list or an object inside a list',
          ],
          [
            { k: ["a", undefined] },
            '$["k"][1] cannot encode undefined in a list',
          ],
          [
            { k: Object.assign(["a"], { extra: "keep" }) },
            '$["k"]["extra"] cannot encode an extra array field',
          ],
          [
            { k: "v", [Symbol("s")]: "x" },
            "$[Symbol(s)] must have a string field name",
          ],
          [[["k", "v", "x"]], "$[0] must be a pair"],
          [[[1, "v"]], "$[0][0] must have a string name"],
          [
            UrlParams.make([["k", { a: 1 } as never]]),
            '$["k"] must be text, a number, a bigint or a boolean',
          ],
          ["k=v", "$ must be UrlParams, a record or field pairs"],
          [
            { k: ["a", null] },
            '$["k"][1] must be text, a number, a bigint or a boolean',
          ],
          [
            Object.assign([["k", "v"]], { extra: "keep" }),
            '$["extra"] cannot encode an extra array field',
          ],
          [
            Object.assign([["k", "v"]], { [Symbol.for("extra")]: "keep" }),
            "$[Symbol(extra)] cannot encode an extra array field",
          ],
        ] as const)
          expect(yield* urlEncodedRefusal(value)).toBe(
            `URL-encoded body at ${message}`,
          );
      }),
  );
});

describe("Body.empty", () => {
  it.effect("encodes no body", () =>
    Effect.gen(function* () {
      expect((yield* Body.empty.encode())._tag).toBe("Empty");
    }),
  );

  it.effect("accepts a response without a body", () =>
    Effect.gen(function* () {
      yield* Body.empty.decode(response(emptyReply(204)));
      yield* Body.empty.decode(reply(null, "application/json"));
    }),
  );

  it.effect("drains an unexpected body completely", () =>
    Effect.gen(function* () {
      const probe = probeBody(["debug ", "output ", "that nobody declared"]);
      yield* Body.empty.decode(response(new globalThis.Response(probe.body)));
      expect(probe.chunksRead()).toBe(3);
      expect(probe.finished()).toBe(true);
    }),
  );

  it("contributes no media type", () => {
    expect(Body.empty.mediaType).toBeUndefined();
  });
});

describe("Body.map and Body.mapEffect", () => {
  it.effect("transform the decoded value and keep the media type", () =>
    Effect.gen(function* () {
      const length = Body.text.pipe(Body.map((value) => value.length));
      expect(length.mediaType).toBe("text/plain");
      expect(yield* length.decode(reply("abcd"))).toBe(4);

      const checked = Body.text.pipe(
        Body.mapEffect((value) =>
          value === "ok"
            ? Effect.succeed(true)
            : Effect.fail("not ok" as const),
        ),
      );
      expect(checked.mediaType).toBe("text/plain");
      expect(yield* checked.decode(reply("ok"))).toBe(true);
      expect(yield* Effect.flip(checked.decode(reply("no")))).toBe("not ok");
    }),
  );
});

describe("Body.decoder, encoder and make", () => {
  it.effect("build pipeable codecs from functions", () =>
    Effect.gen(function* () {
      const decoder = Body.decoder(
        (res) => Effect.map(res.text, (value) => value.toUpperCase()),
        "text/x-shout",
      );
      expect(decoder.mediaType).toBe("text/x-shout");
      expect(
        yield* decoder
          .pipe(Body.map((value) => `${value}!`))
          .decode(reply("hi")),
      ).toBe("HI!");
      expect(Body.decoder(() => Effect.void).mediaType).toBeUndefined();

      const encoder = Body.encoder((value: number) =>
        Effect.succeed(HttpBody.text(String(value), "text/x-number")),
      );
      expect(contentTypeOf(yield* encoder.encode(7))).toBe("text/x-number");

      const codec = Body.make({
        encode: (value: number) => Effect.succeed(HttpBody.text(String(value))),
        decode: (res) => Effect.map(res.text, Number),
      });
      expect(codec.mediaType).toBeUndefined();
      expect(yield* codec.decode(reply("12"))).toBe(12);
    }),
  );
});

describe("Body.schema", () => {
  const User = Schema.Struct({
    id: Schema.Number,
    name: Schema.NonEmptyString,
  });
  const users = Body.json.pipe(Body.schema(User));

  it.effect("validates the decoded value", () =>
    Effect.gen(function* () {
      expect(yield* users.decode(reply('{"id":1,"name":"Ada"}'))).toEqual({
        id: 1,
        name: "Ada",
      });
      expect(users.mediaType).toBe("application/json");
    }),
  );

  it.effect("fails with a SchemaError for an invalid value", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        users.decode(reply('{"id":1,"name":""}')),
      );
      expect(Schema.isSchemaError(error)).toBe(true);
    }),
  );

  it.effect("applies the schema's decoding transformation", () =>
    Effect.gen(function* () {
      const count = Body.text.pipe(Body.schema(Schema.FiniteFromString));
      expect(yield* count.decode(reply("42"))).toBe(42);
      expect(
        Schema.isSchemaError(yield* Effect.flip(count.decode(reply("x")))),
      ).toBe(true);
    }),
  );
});

describe("Body.encodeSchema", () => {
  it.effect("encodes through the schema before the wire encoder", () =>
    Effect.gen(function* () {
      const count = Body.text.pipe(Body.encodeSchema(Schema.NumberFromString));
      expect(textOf(yield* count.encode(42))).toBe("42");
    }),
  );

  it.effect(
    "fails with a SchemaError before wire encoding for invalid input",
    () =>
      Effect.gen(function* () {
        let encoded = 0;
        const wire = Body.encoder((value: string) =>
          Effect.sync(() => {
            encoded++;
            return HttpBody.text(value);
          }),
        );
        const name = wire.pipe(Body.encodeSchema(Schema.NonEmptyString));
        const error = yield* Effect.flip(name.encode(""));
        expect(Schema.isSchemaError(error)).toBe(true);
        expect(encoded).toBe(0);
      }),
  );

  // https://github.com/viell-dev/slop-effect-schema-http/issues/418
  describe("reads with Request.ParseOptions, as plain Effect does", () => {
    const strict = { onExcessProperty: "error" } as const;
    const lenient = { onExcessProperty: "ignore" } as const;
    const Fields = Schema.Struct({ a: Schema.String });
    const Count = Schema.Struct({ n: Schema.FiniteFromString });
    const searchParams = Schema.fromURLSearchParams(Fields);
    const formFields = Schema.fromFormData(Fields);

    /** How plain Effect writes a schema's encoded value as a body. */
    type Write = (
      written: unknown,
    ) => Effect.Effect<HttpBody.HttpBody, unknown>;

    /** What a body carries: its text, or a form's entries. */
    const content = (body: HttpBody.HttpBody) =>
      body._tag === "FormData"
        ? Array.from(body.formData.entries())
        : textOf(body);

    /**
     * Each case: its name, the encoder under test, its schema, the input, whether the input is the
     * wire form, how Effect writes the encoded value, and what is sent while ignoring excess keys.
     */
    const cases = [
      [
        "JSON",
        Body.json.pipe(Body.encodeSchema(Fields)),
        Fields,
        { a: "x", extra: "y" },
        false,
        (written: unknown) => HttpBody.json(written),
        '{"a":"x"}',
      ],
      [
        "JSON, wire form",
        Body.json.pipe(Body.encodeSchema(Count)),
        Count,
        { n: "07", extra: "y" },
        true,
        (written: unknown) => HttpBody.json(written),
        '{"n":"7"}',
      ],
      [
        "a URLSearchParams link",
        Body.urlEncoded.pipe(Body.encodeSchema(searchParams)),
        searchParams,
        { a: "x", extra: "y" },
        false,
        (written: unknown) =>
          Effect.succeed(HttpBody.urlParams(written as URLSearchParams)),
        "a=x",
      ],
      [
        "a URLSearchParams link, wire form",
        Body.urlEncoded.pipe(Body.encodeSchema(searchParams)),
        searchParams,
        new URLSearchParams("a=x&extra=y"),
        true,
        (written: unknown) =>
          Effect.succeed(HttpBody.urlParams(written as URLSearchParams)),
        "a=x",
      ],
      [
        "a FormData link",
        Body.formData.pipe(Body.encodeSchema(formFields)),
        formFields,
        { a: "x", extra: "y" },
        false,
        (written: unknown) =>
          Effect.succeed(HttpBody.formData(written as FormData)),
        [["a", "x"]],
      ],
    ] as const;

    for (const [
      name,
      codec,
      schema,
      input,
      wire,
      write,
      lenientResult,
    ] of cases)
      for (const options of [strict, lenient])
        it.effect(
          `${name}, ${options === strict ? "by default" : "ignoring excess keys"}`,
          () =>
            Effect.gen(function* () {
              const contract = schema as Schema.Codec<unknown, unknown>;
              const encoded = wire
                ? Effect.flatMap(
                    Schema.decodeUnknownEffect(contract)(input, options),
                    (value) => Schema.encodeEffect(contract)(value, options),
                  )
                : Schema.encodeUnknownEffect(contract)(input, options);
              const expected = yield* Effect.exit(
                Effect.flatMap(encoded, write as Write),
              );
              const sending = (codec.encode as (value: unknown) => unknown)(
                input,
              ) as Effect.Effect<HttpBody.HttpBody, unknown>;
              // The strict case provides nothing, so it checks the default.
              const actual = yield* Effect.exit(
                options === strict
                  ? sending
                  : sending.pipe(
                      Effect.provideService(Request.ParseOptions, options),
                    ),
              );
              if (Exit.isSuccess(expected)) {
                expect(options).toBe(lenient);
                expect(Exit.isSuccess(actual) && content(actual.value)).toEqual(
                  content(expected.value),
                );
                expect(content(expected.value)).toEqual(lenientResult);
                return;
              }
              // Refused as Effect refuses it: Effect's reason is the library's, or one of its two.
              expect(options).toBe(strict);
              const reason = Cause.squash(expected.cause);
              expect(reason).toBeInstanceOf(Schema.SchemaError);
              expect((reason as Schema.SchemaError).message).toContain(
                '["extra"]',
              );
              const error = Exit.isFailure(actual)
                ? Cause.squash(actual.cause)
                : undefined;
              expect(error).toBeInstanceOf(Schema.SchemaError);
              expect((error as Schema.SchemaError).message).toContain(
                (reason as Schema.SchemaError).message,
              );
            }),
        );
  });
});

describe("Body.jsonSchema", () => {
  const Event = Schema.Struct({
    id: Schema.BigInt,
    at: Schema.Date,
    note: Schema.optional(Schema.String),
  });
  const events = Body.jsonSchema(Event);

  it.effect("encodes through the schema's canonical JSON codec", () =>
    Effect.gen(function* () {
      const body = yield* events.encode({
        id: 9007199254740993n,
        at: new Date(Date.UTC(2026, 9, 29)),
      });
      expect(contentTypeOf(body)).toBe("application/json");
      expect(JSON.parse(textOf(body))).toEqual({
        id: "9007199254740993",
        at: "2026-10-29T00:00:00.000Z",
      });
    }),
  );

  it.effect("round-trips values that plain JSON would lose", () =>
    Effect.gen(function* () {
      const value = {
        id: 9007199254740993n,
        at: new Date(Date.UTC(2026, 9, 29, 1, 2, 3)),
        note: "",
      };
      const body = yield* events.encode(value);
      const decoded = yield* events.decode(reply(textOf(body)));
      expect(decoded).toEqual(value);
      expect(decoded.id).toBe(9007199254740993n);
    }),
  );

  it.effect("rejects invalid input on both sides with SchemaError", () =>
    Effect.gen(function* () {
      const encodeError = yield* Effect.flip(
        events.encode({ id: 1n, at: new Date(Number.NaN) }),
      );
      expect(Schema.isSchemaError(encodeError)).toBe(true);
      const decodeError = yield* Effect.flip(
        events.decode(reply('{"id":"not a number","at":"2026-10-29"}')),
      );
      expect(Schema.isSchemaError(decodeError)).toBe(true);
    }),
  );

  it.effect("keeps decode errors from the wire as client errors", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(events.decode(reply("")));
      expect(HttpClientError.isHttpClientError(error)).toBe(true);
    }),
  );

  it("advertises application/json", () => {
    expect(events.mediaType).toBe("application/json");
  });
});

const latin1 = new TextDecoder("iso-8859-1");

const bigEndianUint64 = (bytes: Uint8Array): bigint =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(
    0,
  );

/** A generic codec, a form that must keep compiling. */
const jsonOf = <S extends Schema.Top>(schema: S) => Body.jsonSchema(schema);

/** The same bound by `Schema.Constraint`, which has no constructor. */
const jsonOfConstraint = <S extends Schema.Constraint>(schema: S) =>
  // @ts-expect-error: only `Schema.Top` has `makeEffect`
  Body.jsonSchema(schema);

// https://github.com/viell-dev/slop-effect-schema-http/issues/91
describe("a schema's value is built before it is encoded", () => {
  class User extends Schema.Class<User>("User")({
    id: Schema.Number,
    name: Schema.String,
  }) {}
  /** A class whose type has more than its fields, so a plain object is not structurally one. */
  class Member extends Schema.Class<Member>("Member")({
    id: Schema.Number,
    name: Schema.String,
  }) {
    get label() {
      return `${this.id}: ${this.name}`;
    }
    greet() {
      return `Hello ${this.name}`;
    }
  }
  const Team = Schema.Struct({ lead: User, size: Schema.Number });
  const expected = '{"id":1,"name":"Ada"}';

  const encoders = [
    ["Body.jsonSchema", Body.jsonSchema(User)],
    ["Body.encodeSchema", Body.json.pipe(Body.encodeSchema(User))],
  ] as const;

  it.effect.each(encoders)("%s takes a plain object for a class", ([, codec]) =>
    Effect.gen(function* () {
      const body = yield* codec.encode({ id: 1, name: "Ada" });
      expect(textOf(body)).toBe(expected);
    }),
  );

  it.effect.each(encoders)("%s takes an existing instance", ([, codec]) =>
    Effect.gen(function* () {
      const body = yield* codec.encode(new User({ id: 1, name: "Ada" }));
      expect(textOf(body)).toBe(expected);
    }),
  );

  it.effect.each(encoders)("%s still refuses an invalid object", ([, codec]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        codec.encode({ id: "x" as never, name: "Ada" }),
      );
      expect(Schema.isSchemaError(error)).toBe(true);
    }),
  );

  it.effect("takes a plain object for a nested class", () =>
    Effect.gen(function* () {
      const body = yield* Body.jsonSchema(Team).encode({
        lead: { id: 1, name: "Ada" },
        size: 2,
      });
      expect(textOf(body)).toBe(`{"lead":${expected},"size":2}`);
    }),
  );

  it.effect("takes a plain object for a class with a getter and a method", () =>
    Effect.gen(function* () {
      const body = yield* Body.jsonSchema(Member).encode({
        id: 1,
        name: "Ada",
      });
      expect(textOf(body)).toBe(expected);
    }),
  );

  it.effect("fills in a field the schema's constructor defaults", () =>
    Effect.gen(function* () {
      const Page = Schema.Struct({
        size: Schema.Number.pipe(
          Schema.withConstructorDefault(Effect.succeed(25)),
        ),
        q: Schema.String,
      });
      const codec = Body.jsonSchema(Page);
      expect(textOf(yield* codec.encode({ q: "a" }))).toBe(
        '{"size":25,"q":"a"}',
      );
      expect(textOf(yield* codec.encode({ size: 5, q: "a" }))).toBe(
        '{"size":5,"q":"a"}',
      );
    }),
  );

  it.effect("fills in a default for a class", () =>
    Effect.gen(function* () {
      class Paging extends Schema.Class<Paging>("Paging")({
        size: Schema.Number.pipe(
          Schema.withConstructorDefault(Effect.succeed(25)),
        ),
      }) {}
      const body = yield* Body.jsonSchema(Paging).encode({});
      expect(textOf(body)).toBe('{"size":25}');
    }),
  );

  it.effect("returns an instance when decoding, as before", () =>
    Effect.gen(function* () {
      const decoded = yield* Body.jsonSchema(User).decode(reply(expected));
      expect(decoded).toBeInstanceOf(User);
    }),
  );

  it("separates what a codec takes from what it returns", () => {
    const codec = Body.jsonSchema(Member);
    expectTypeOf<Parameters<typeof codec.encode>[0]>().toEqualTypeOf<{
      readonly id: number;
      readonly name: string;
    }>();
    expectTypeOf<
      Effect.Success<ReturnType<typeof codec.decode>>
    >().toEqualTypeOf<Member>();
  });

  it("keeps an annotation with five parameters valid", () => {
    const codec: Body.Codec<
      string,
      HttpBody.HttpBodyError,
      HttpClientError.HttpClientError,
      never,
      never
    > = Body.text;
    expectTypeOf<Parameters<typeof codec.encode>[0]>().toEqualTypeOf<string>();
  });

  it("lets Body.make take more than it returns", () => {
    const codec = Body.make({
      encode: (value: string | number) => Body.text.encode(String(value)),
      decode: (incoming) => incoming.text,
    });
    expectTypeOf<Parameters<typeof codec.encode>[0]>().toEqualTypeOf<
      string | number
    >();
    expectTypeOf<
      Effect.Success<ReturnType<typeof codec.decode>>
    >().toEqualTypeOf<string>();
  });

  it("needs a full schema, so a generic helper is bound by Schema.Top", () => {
    void jsonOf(User);
    void jsonOfConstraint;
  });
});

// https://github.com/viell-dev/slop-effect-schema-http/issues/113
describe("a schema-backed body takes one whole value in either form", () => {
  const at = "2026-11-07T12:00:00.000Z";
  const Slot = Schema.Struct({
    at: Schema.DateFromString,
    limit: Schema.FiniteFromString,
  });
  const expected = `{"at":"${at}","limit":"5"}`;

  it.effect.each([
    ["the application form", { at: new Date(at), limit: 5 }],
    ["the wire form", { at, limit: "5" }],
  ] as const)("Body.jsonSchema takes %s", ([, value]) =>
    Effect.gen(function* () {
      const body = yield* Body.jsonSchema(Slot).encode(value);
      expect(textOf(body)).toBe(expected);
    }),
  );

  // https://github.com/viell-dev/slop-effect-schema-http/issues/418
  it.effect("Body.jsonSchema refuses a mix of the forms by field", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Body.jsonSchema(Slot).encode({ at: new Date(at), limit: "5" } as never),
      );
      expect(Schema.isSchemaError(error)).toBe(true);
    }),
  );

  it.effect("Body.encodeSchema passes on what the schema writes", () =>
    Effect.gen(function* () {
      const count = Body.text.pipe(Body.encodeSchema(Schema.FiniteFromString));
      for (const value of [42, "42", "042"]) {
        expect(textOf(yield* count.encode(value))).toBe("42");
      }
    }),
  );

  it.effect("reports the application form's error when neither form fits", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Body.jsonSchema(Slot).encode({
          at: new Date(at),
          limit: "many",
        } as never),
      );
      expect(Schema.isSchemaError(error)).toBe(true);
      expect(String(error)).toContain("Expected number");
    }),
  );

  it.effect("takes the schema's own wire form, not the JSON text", () =>
    Effect.gen(function* () {
      const Stamp = Schema.Struct({ at: Schema.Date });
      const codec = Body.jsonSchema(Stamp);
      expect(textOf(yield* codec.encode({ at: new Date(at) }))).toBe(
        `{"at":"${at}"}`,
      );
      const error = yield* Effect.flip(codec.encode({ at: at as never }));
      expect(Schema.isSchemaError(error)).toBe(true);
    }),
  );

  it("takes what the schema's two sides take, and returns its decoded side", () => {
    const codec = Body.jsonSchema(Schema.FiniteFromString);
    expectTypeOf<Parameters<typeof codec.encode>[0]>().toEqualTypeOf<
      number | string
    >();
    expectTypeOf<
      Effect.Success<ReturnType<typeof codec.decode>>
    >().toEqualTypeOf<number>();
    // @ts-expect-error: a boolean is on neither side of the schema
    void codec.encode(true);
  });
});

describe("non-text payloads through Body.bytes and a schema", () => {
  it.effect("reads Latin-1 text that UTF-8 text decoding would garble", () =>
    Effect.gen(function* () {
      const city = Body.bytes.pipe(
        Body.map((bytes) => latin1.decode(bytes)),
        Body.schema(Schema.NonEmptyString),
      );
      // "Köln" in ISO-8859-1; 0xf6 alone is not valid UTF-8.
      const encoded = new Uint8Array([0x4b, 0xf6, 0x6c, 0x6e]);
      expect(
        yield* city.decode(reply(encoded, "text/plain; charset=iso-8859-1")),
      ).toBe("Köln");
      expect(yield* Body.text.decode(reply(encoded))).toBe("K\uFFFDln");
    }),
  );

  it("finds that the label iso-8859-1 selects windows-1252, not exact Latin-1", () => {
    expect(latin1.encoding).toBe("windows-1252");
    expect(latin1.decode(new Uint8Array([0x80]))).toBe("\u20AC");
  });

  it.effect("reads 64-bit integers without losing precision", () =>
    Effect.gen(function* () {
      const exceedsDouble = 9007199254740993n;
      const binary = new Uint8Array(8);
      new DataView(binary.buffer).setBigUint64(0, exceedsDouble);
      const counter = Body.bytes.pipe(
        Body.map(bigEndianUint64),
        Body.schema(Schema.BigInt),
      );
      expect(yield* counter.decode(reply(binary))).toBe(exceedsDouble);

      const textual = Body.text.pipe(Body.schema(Schema.BigIntFromString));
      expect(yield* textual.decode(reply(String(exceedsDouble)))).toBe(
        exceedsDouble,
      );
    }),
  );

  it.effect("reads HEAD facts from headers after draining the body", () =>
    Effect.gen(function* () {
      const facts = Body.decoder((res) =>
        Effect.as(Body.empty.decode(res), res.headers),
      ).pipe(
        Body.schema(
          Schema.Struct({
            "content-length": Schema.NumberFromString,
            etag: Schema.String,
          }),
        ),
      );
      const head = response(
        new globalThis.Response(null, {
          status: 200,
          headers: { "content-length": "1048576", etag: '"v7"' },
        }),
      );
      expect(yield* facts.decode(head)).toEqual({
        "content-length": 1048576,
        etag: '"v7"',
      });
    }),
  );
});

describe("Body.text and Body.bytes", () => {
  // The BOM stripping comes from the platform's Response.text(), not from this library.
  it.effect(
    "text decoding inherits the platform's BOM stripping; bytes keep it",
    () =>
      Effect.gen(function* () {
        const withBom = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x3b, 0x62]);
        const asText = yield* Body.text.decode(reply(withBom));
        const asBytes = yield* Body.bytes.decode(reply(withBom));
        expect(asText).toBe("a;b");
        expect(asBytes.length).toBe(6);
      }),
  );
});
