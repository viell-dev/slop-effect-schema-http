import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Effect, Exit, Schema, SchemaGetter } from "effect";
import { HttpClientRequest } from "effect/http";
import {
  compile,
  linesOf,
  refusal,
  schemaFailure,
  urlOf,
} from "../../test/request.js";
import { empty, synthetic } from "../../test/support.js";
import * as Body from "./Body.js";
import * as Operation from "./Operation.js";
import * as Request from "./Request.js";
import * as Response from "./Response.js";

const Paging = Schema.Struct({
  page: Schema.optionalKey(Schema.FiniteFromString),
  limit: Schema.optionalKey(Schema.FiniteFromString),
});
const Fields = Schema.Struct({ fields: Schema.String });
const Credentials = Schema.Struct({ authorization: Schema.String });

describe("a group holds raw values or one schema", () => {
  describe("a raw value beside a schema", () => {
    it.effect("is refused for a query field, in either order", () =>
      Effect.gen(function* () {
        for (const request of [
          Request.get("/x").pipe(
            Request.setQuery("sort", "name"),
            Request.query(Paging),
          ),
          Request.get("/x").pipe(
            Request.query(Paging),
            Request.setQuery("sort", "name"),
          ),
          Request.get("/x").pipe(
            Request.query(Paging),
            Request.appendQuery("sort", "name"),
          ),
        ]) {
          const error = yield* refusal(request, { query: { page: 2 } });
          expect(error.message).toBe(
            'A schema states the query group, so it cannot also hold raw values: "sort". State them in the schema, remove them with Request.removeQuery, or use Request.unbind("query") to send them without a schema.',
          );
        }
      }),
    );

    it.effect("is refused for a header, in either order", () =>
      Effect.gen(function* () {
        for (const request of [
          Request.get("/x").pipe(
            Request.setHeader("Accept-Language", "fr"),
            Request.headers(Credentials),
          ),
          Request.get("/x").pipe(
            Request.headers(Credentials),
            Request.appendHeader("accept-language", "fr"),
          ),
        ]) {
          const error = yield* refusal(request, {
            headers: { authorization: "Bearer token" },
          });
          expect(error.message).toContain(
            "A schema states the headers group, so it cannot also hold raw values",
          );
        }
      }),
    );

    it.effect("is refused for what the constructor wrote", () =>
      Effect.gen(function* () {
        const request = Request.get("/soap?wsdl").pipe(Request.query(Paging));
        const error = yield* refusal(request, {});
        expect(error.message).toContain('raw values: "wsdl"');
      }),
    );

    it.effect("is refused before the input is read, and names no value", () =>
      Effect.gen(function* () {
        const request = Request.get("/x").pipe(
          Request.setHeader("x-secret", "hunter2"),
          Request.headers(Credentials),
        );
        const error = yield* refusal(request, {
          headers: { authorization: 1 as never },
        });
        expect(error.message).not.toContain("hunter2");
        expect(error.message).toContain('"x-secret"');
      }),
    );

    it.effect(
      "does not count a written empty segment or a computed nothing",
      () =>
        Effect.gen(function* () {
          const request = Request.get("/x?&").pipe(
            Request.setQuery("later", () => undefined),
            Request.query(Paging),
          );
          expect(yield* urlOf(request, { query: { page: 1 } })).toBe(
            "/x?&&page=1",
          );
        }),
    );

    it.effect(
      "is allowed once unbind turns the group back into raw values",
      () =>
        Effect.gen(function* () {
          const request = Request.get("/x").pipe(
            Request.query(Paging),
            Request.unbind("query"),
            Request.setQuery("sort", "name"),
          );
          expect(yield* urlOf(request, undefined)).toBe("/x?sort=name");
        }),
    );
  });

  describe("a removal adds no value", () => {
    it.effect("stops an automatic header beside a header schema", () =>
      Effect.gen(function* () {
        const request = Request.post("/x").pipe(
          Request.headers(Credentials),
          Request.body(Body.text),
          Request.removeHeader("content-type"),
        );
        const compiled = yield* compile(request, {
          headers: { authorization: "a" },
          body: "hi",
        });
        expect(compiled.request.headers["content-type"]).toBeUndefined();
        expect(compiled.headerLines.map(([name]) => name)).toEqual([
          "authorization",
          "content-length",
        ]);
      }),
    );

    it.effect("is allowed beside a query schema", () =>
      Effect.gen(function* () {
        const request = Request.get("/x").pipe(
          Request.query(Paging),
          Request.removeQuery("page"),
        );
        expect(yield* urlOf(request, { query: { page: 1 } })).toBe("/x?page=1");
      }),
    );
  });

  describe("binding another schema", () => {
    it.effect("is refused until unbind removes the first", () =>
      Effect.gen(function* () {
        const getThings = Request.get("/things").pipe(Request.query(Paging));
        const twice = getThings.pipe(Request.query(Fields));
        const error = yield* refusal(twice, {
          query: { fields: "id" },
        } as never);
        expect(error.message).toBe(
          'The query group has 2 schemas, and one schema states a group. Compose their fields into one schema, or use Request.unbind("query") before binding another.',
        );
        const headers = Request.get("/x").pipe(
          Request.headers(Credentials),
          Request.headers(Credentials),
        );
        expect(
          (yield* refusal(headers, { headers: { authorization: "a" } }))
            .message,
        ).toContain('Request.unbind("headers")');
      }),
    );

    it.effect("replaces the earlier one and its input after unbind", () =>
      Effect.gen(function* () {
        const getThings = Request.get("/things").pipe(Request.query(Paging));
        const options = getThings.pipe(
          Request.unbind("query"),
          Request.query(Fields),
        );
        expectTypeOf<Request.InputOf<typeof options>>().toEqualTypeOf<{
          readonly query: { readonly fields: string };
        }>();
        expect(yield* urlOf(options, { query: { fields: "id,name" } })).toBe(
          "/things?fields=id%2Cname",
        );
        expect(yield* urlOf(getThings, { query: { page: 2 } })).toBe(
          "/things?page=2",
        );
      }),
    );

    it.effect("is not needed when shared headers are composed first", () =>
      Effect.gen(function* () {
        const Tenant = Schema.Struct({ "x-tenant": Schema.String });
        const both = Schema.Struct({ ...Credentials.fields, ...Tenant.fields });
        const request = Request.get("/x").pipe(Request.headers(both));
        expect(
          yield* linesOf(request, {
            headers: { authorization: "a", "x-tenant": "t" },
          }),
        ).toEqual([
          ["authorization", "a"],
          ["x-tenant", "t"],
        ]);
      }),
    );

    it.effect("counts each group on its own", () =>
      Effect.gen(function* () {
        const request = Request.get("/x").pipe(
          Request.headers(Credentials),
          Request.query(Paging),
          Request.unbind("query"),
          Request.query(Fields),
        );
        const compiled = yield* compile(request, {
          headers: { authorization: "a" },
          query: { fields: "id" },
        });
        expect(compiled.request.url).toBe("/x?fields=id");
        expect(compiled.headerLines).toEqual([["authorization", "a"]]);
      }),
    );
  });
});

describe("group schema output", () => {
  it.effect("writes header lines in the schema's order and spelling", () =>
    Effect.gen(function* () {
      const request = Request.get("/x").pipe(
        Request.headers(
          Schema.Struct({ "X-One": Schema.String, "x-two": Schema.String }),
        ),
      );
      expect(
        yield* linesOf(request, { headers: { "X-One": "1", "x-two": "2" } }),
      ).toEqual([
        ["X-One", "1"],
        ["x-two", "2"],
      ]);
    }),
  );

  it.effect("writes query lists, dates and bare keys", () =>
    Effect.gen(function* () {
      const request = Request.get("/x").pipe(
        Request.query(
          Schema.Struct({
            tag: Schema.Array(Schema.String),
            at: Schema.Date,
            preview: Schema.Null,
          }),
        ),
      );
      expect(
        yield* urlOf(request, {
          query: {
            tag: ["a", "b"],
            at: new Date("2026-12-02T00:00:00.000Z"),
            preview: null,
          },
        }),
      ).toBe("/x?tag=a&tag=b&at=2026-12-02T00%3A00%3A00.000Z&preview");
    }),
  );

  it.effect("takes any name from a record or a list of pairs", () =>
    Effect.gen(function* () {
      const record = Request.get("/x").pipe(
        Request.query(Schema.Record(Schema.String, Schema.String)),
      );
      expect(yield* urlOf(record, { query: { a: "1", b: "2" } })).toBe(
        "/x?a=1&b=2",
      );
      const pairs = Request.get("/x").pipe(
        Request.query(
          Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
        ),
      );
      expect(
        yield* urlOf(pairs, {
          query: [
            ["b", "1"],
            ["a", "2"],
            ["b", "3"],
          ],
        }),
      ).toBe("/x?b=1&a=2&b=3");
    }),
  );

  it.effect(
    "refuses an output that is not a group, or a value that is not text",
    () =>
      Effect.gen(function* () {
        const notGroup = Request.get("/x").pipe(
          Request.query(Schema.Any as never),
        );
        expect((yield* refusal(notGroup, { query: 5 } as never)).message).toBe(
          "The query schema must encode a field record or field pairs",
        );
        const notText = Request.get("/x").pipe(
          Request.headers(Schema.Struct({ a: Schema.Any }) as never),
        );
        expect(
          (yield* refusal(notText, { headers: { a: 1 } } as never)).message,
        ).toBe('The header field "a" must have a string value');
        const notScalar = Request.get("/x").pipe(
          Request.query(Schema.Struct({ a: Schema.Any }) as never),
        );
        expect(
          (yield* refusal(notScalar, { query: { a: { b: 1 } } } as never))
            .message,
        ).toBe(
          'The query field "a" must encode a scalar value or a list of scalar values',
        );
      }),
  );

  it.effect("refuses a malformed field pair", () =>
    Effect.gen(function* () {
      const request = Request.get("/x").pipe(
        Request.query(Schema.Array(Schema.Any) as never),
      );
      const error = yield* refusal(request, { query: [["a"]] } as never);
      expect(error.message).toContain(
        "must be a two-position array with a string name",
      );
    }),
  );
});

describe("field pairs a schema writes", () => {
  const Pairs = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));
  const Kept = Schema.Union([Schema.Struct({}), Pairs]);

  // https://github.com/viell-dev/slop-effect-schema-http/issues/242
  it.effect("keep order and repetition without array iterators", () =>
    Effect.gen(function* () {
      const original = [
        ["k", "v"],
        ["tag", "one"],
        ["k", "again"],
      ] as const;
      for (const schema of [Pairs, Kept]) {
        const request = Request.get("https://api.test/x").pipe(
          Request.query(schema),
          Request.headers(schema),
        );
        for (const layout of [
          "ordinary",
          "null prototype",
          "own iterator",
        ] as const) {
          let iterations = 0;
          const pairs = original.map(([name, value]) => [name, value] as const);
          if (layout === "null prototype") {
            for (const pair of pairs) Object.setPrototypeOf(pair, null);
            Object.setPrototypeOf(pairs, null);
          }
          if (layout === "own iterator") {
            Object.defineProperty(pairs[0], Symbol.iterator, {
              value: function* () {
                iterations++;
                yield "substituted";
                yield "entry";
              },
            });
            Object.defineProperty(pairs, Symbol.iterator, {
              value: function* () {
                iterations++;
                yield ["substituted", "group"];
              },
            });
          }
          const input = { query: pairs, headers: pairs };
          const scenario = `${schema === Pairs ? "pairs" : "union"}, ${layout}`;
          const url = "https://api.test/x?k=v&tag=one&k=again";
          const compiled = yield* Request.compile(request, input);
          expect(compiled.request.url, scenario).toBe(url);
          expect(compiled.headerLines, scenario).toEqual(original);
          const server = synthetic(() => empty(204));
          yield* Operation.make(request, Response.status(204, Body.empty))
            .execute(input)
            .pipe(Effect.provide(server.layer));
          expect(server.exchanges, scenario).toHaveLength(1);
          expect(server.exchanges[0]?.url, scenario).toBe(url);
          expect(server.exchanges[0]?.headerLines, scenario).toEqual(original);
          expect(iterations, scenario).toBe(0);
        }
      }
    }),
  );

  // https://github.com/viell-dev/slop-effect-schema-http/issues/242
  it.effect("are read once per binding", () =>
    Effect.gen(function* () {
      const fetches = { entry: 0, name: 0, value: 0 };
      const pair = ["k", "v"];
      Object.defineProperties(pair, {
        "0": { get: () => (++fetches.name === 1 ? "k" : "substituted") },
        "1": { get: () => (++fetches.value === 1 ? "v" : "substituted") },
      });
      const pairs = [pair];
      Object.defineProperty(pairs, "0", {
        get: () => (++fetches.entry === 1 ? pair : ["substituted", "group"]),
      });
      const Group = Schema.Any.pipe(
        Schema.decodeTo(Schema.String, {
          decode: SchemaGetter.transform(() => "decoded"),
          encode: SchemaGetter.transform(() => pairs),
        }),
      );
      const query = Request.get("/x").pipe(Request.query(Group));
      const headers = Request.get("/x").pipe(Request.headers(Group));
      const result = yield* Request.compile(query, { query: "decoded" });
      expect(result.request.url).toBe("/x?k=v");
      expect(fetches).toEqual({ entry: 1, name: 1, value: 1 });

      Object.assign(fetches, { entry: 0, name: 0, value: 0 });
      const headerResult = yield* Request.compile(headers, {
        headers: "decoded",
      });
      expect(headerResult.headerLines).toEqual([["k", "v"]]);
      expect(fetches).toEqual({ entry: 1, name: 1, value: 1 });
    }),
  );
});

describe("an omitted group", () => {
  it.effect("is read as {} when every field is optional", () =>
    Effect.gen(function* () {
      const request = Request.get("/x").pipe(Request.query(Paging));
      expectTypeOf<Request.InputOf<typeof request>>().toEqualTypeOf<{
        readonly query?: Request.Input<typeof Paging>;
      }>();
      expect(yield* urlOf(request, {})).toBe("/x");
    }),
  );

  it.effect("still goes through the schema", () =>
    Effect.gen(function* () {
      const request = Request.get("/x").pipe(Request.query(Fields));
      expect(yield* schemaFailure(request, {} as never)).toBe(
        'Missing key\n  at ["fields"]',
      );
    }),
  );
});

describe("outside the group", () => {
  it.effect("a native edit through mapEffect is not a raw value", () =>
    Effect.gen(function* () {
      const request = Request.get("/x").pipe(
        Request.query(Paging),
        Request.mapEffect((native) =>
          Effect.succeed(HttpClientRequest.setUrlParam(native, "trace", "1")),
        ),
      );
      const exit = yield* Effect.exit(compile(request, { query: { page: 1 } }));
      expect(Exit.isSuccess(exit)).toBe(true);
    }),
  );
});
