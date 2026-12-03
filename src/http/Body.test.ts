import { runInNewContext } from "node:vm";
import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Cause, Effect, Exit, Redacted, Schema } from "effect";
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

describe("form bodies with schemas", () => {
  const open = Schema.Struct({});
  const multipart = Body.formData.pipe(
    Body.encodeSchema(Schema.fromFormData(open)),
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
    "writes URL-encoded forms from both kinds of Effect schema link",
    () =>
      Effect.gen(function* () {
        const fromSearchParams = Body.urlEncoded.pipe(
          Body.encodeSchema(Schema.fromURLSearchParams(open)),
        );
        expect(textOf(yield* fromSearchParams.encode({ k: ["a", "b"] }))).toBe(
          "k=a&k=b",
        );

        const record = Body.urlEncoded.pipe(
          Body.encodeSchema(Schema.RecordFromUrlParams),
        );
        expect(textOf(yield* record.encode({ k: ["a", "b"] }))).toBe("k=a&k=b");
      }),
  );
});

const bodyError = <A>(write: Effect.Effect<A, unknown>, message: string) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(write);
    expect(error).toBeInstanceOf(HttpBody.HttpBodyError);
    expect(error).toHaveProperty("message", message);
  });

describe("text, bytes and empty body encoders", () => {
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
});

describe("Body.json", () => {
  it.effect("encodes JSON with its content type", () =>
    Effect.gen(function* () {
      const body = yield* Body.json.encode({ name: "Ada", tags: ["x"] });
      expect(contentTypeOf(body)).toBe("application/json");
      expect(JSON.parse(textOf(body))).toEqual({ name: "Ada", tags: ["x"] });
    }),
  );

  // https://github.com/viell-dev/slop-effect-schema-http/issues/434
  it.effect.each([
    ["a non-finite number", { qty: NaN }],
    ["an undefined array entry", [1, undefined]],
    ["a map", { m: new Map([["a", 1]]) }],
    ["a Date", { at: new Date(0) }],
    ["top-level undefined", undefined],
    ["a top-level symbol", Symbol("x")],
  ] as const)("writes %s as Effect does", ([, value]) =>
    Effect.gen(function* () {
      const expected = yield* HttpBody.json(value);
      expect(yield* Body.json.encode(value)).toEqual(expected);
    }),
  );

  const cyclic: { next?: unknown } = {};
  cyclic.next = cyclic;
  const exception = new Error("custom JSON conversion failed");
  it.effect.each([
    ["a bigint", { id: 1n }],
    ["a cyclic object", cyclic],
    [
      "a throwing toJSON",
      {
        toJSON: () => {
          throw exception;
        },
      },
    ],
  ] as const)("reports %s as an Effect serialization failure", ([, value]) =>
    Effect.gen(function* () {
      const expected = yield* Effect.flip(HttpBody.json(value));
      const actual = yield* Effect.flip(Body.json.encode(value));
      expect(actual).toBeInstanceOf(HttpBody.HttpBodyError);
      expect(actual.reason).toEqual(expected.reason);
      expect(actual.cause).toEqual(expected.cause);
      expect(actual.message).toBe(expected.message);
    }),
  );

  it.effect("uses the application schema to refuse non-finite fields", () =>
    Effect.gen(function* () {
      const finite = Body.json.pipe(
        Body.encodeSchema(Schema.Struct({ qty: Schema.Finite })),
      );
      const error = yield* Effect.flip(finite.encode({ qty: NaN }));
      expect(error).toBeInstanceOf(Schema.SchemaError);
      expect(error.message).toBe('Expected a finite number\n  at ["qty"]');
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
    "reads a prepared form through a schema in the form it accepts",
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

  // https://github.com/viell-dev/slop-effect-schema-http/issues/434
  it.effect(
    "passes a JavaScript caller's value to the provider as Effect does",
    () =>
      Effect.gen(function* () {
        const value = { k: "v" } as never;
        const expected = HttpBody.formData(value);
        const actual = yield* Body.formData.encode(value);
        expect(actual).toEqual(expected);
        expect(actual._tag === "FormData" && actual.formData).toBe(value);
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

  // https://github.com/viell-dev/slop-effect-schema-http/issues/434
  it.effect.each([
    ["null and undefined fields", { q: "a", cursor: null, absent: undefined }],
    ["nested and repeated fields", { filter: { q: "a b" }, tags: ["x", "y"] }],
    ["redacted text", UrlParams.make([["k", Redacted.make("a+b")]])],
    ["a prepared form", new URLSearchParams("k=v&k=w")],
  ] as const)("writes %s as Effect does", ([, value]) =>
    Effect.gen(function* () {
      expect(yield* Body.urlEncoded.encode(value)).toEqual(
        HttpBody.urlParams(value),
      );
    }),
  );

  it.effect("writes a redacted number as its text", () =>
    Effect.gen(function* () {
      const pairs = [["count", Redacted.make(42)]] as const;
      const body = yield* Body.urlEncoded.encode(pairs);
      expect(textOf(body)).toBe("count=42");
    }),
  );

  it.effect("lets an exception from Effect's URL-encoded writer die", () =>
    Effect.gen(function* () {
      const value = null as never;
      const expected = yield* Effect.exit(
        Effect.sync(() => HttpBody.urlParams(value)),
      );
      expect(expected).toMatchObject({
        cause: { reasons: [{ _tag: "Die", defect: expect.any(TypeError) }] },
      });
      expect(yield* Effect.exit(Body.urlEncoded.encode(value))).toEqual(
        expected,
      );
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
  it.effect(
    "writes an empty JSON body for an open top-level symbol, as Effect does",
    () =>
      Effect.gen(function* () {
        const value = Symbol("top level");
        const expected = yield* HttpBody.jsonSchema(Schema.Any, {
          onExcessProperty: "error",
        })(value);
        const actual = yield* Body.jsonSchema(Schema.Any).encode(value);
        expect(actual).toEqual(expected);
        expect(contentTypeOf(actual)).toBe("application/json");
        expect(bytesOf(actual)).toHaveLength(0);
      }),
  );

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
