import assert from "node:assert/strict";
import { Exit, Option } from "effect";
// #region what-is-sent
import { Effect, Schema } from "effect";
import { Body, Request } from "viell-effect-schema-http";

// limit is written as page_size; both fields are numbers written as text.
const Page = Schema.Struct({
  limit: Schema.FiniteFromString,
  count: Schema.FiniteFromString,
}).pipe(Schema.encodeKeys({ limit: "page_size" }));
const Ids = Schema.Struct({ ids: Schema.Array(Schema.NumberFromString) });
const Comment = Schema.TaggedStruct("Comment", { text: Schema.String });
const Reschedule = Schema.TaggedStruct("Reschedule", {
  text: Schema.String,
  due: Schema.String,
});

const json = <S extends Schema.Top>(schema: S) =>
  Request.post("https://api.example.test/things").pipe(
    Request.body(Body.jsonSchema(schema)),
  );
const sendPage = json(Page);
const sendChange = json(Schema.Union([Comment, Reschedule]));

const change = { _tag: "Comment" as const, text: "x", due: "d" };
// Refused: no member states due beside a Comment tag.
const refused = Request.compile(sendChange, { body: change });
// #endregion what-is-sent

// #region parse-options
const lenient = { onExcessProperty: "ignore" } as const;

// Effect's own default: {"_tag":"Comment","text":"x"}, with due left out.
const stripped = Request.compile(sendChange, { body: change }).pipe(
  Effect.provideService(Request.ParseOptions, lenient),
);

// Every issue, and still strict about keys the schema does not state.
const everyIssue = Request.compile(sendPage, {
  body: { limit: 5, count: "3" } as never,
}).pipe(Effect.provideService(Request.ParseOptions, { errors: "all" }));
// #endregion parse-options

// What a compiled request carries, or the tag and message of its typed failure.
const outcome = async (
  effect: Effect.Effect<Request.Compiled, unknown>,
): Promise<string> => {
  const exit = await Effect.runPromise(Effect.exit(effect));
  if (Exit.isSuccess(exit)) {
    const { url, body } = exit.value.request;
    return body._tag === "Uint8Array"
      ? new TextDecoder().decode(body.body)
      : url;
  }
  const error = Option.getOrThrow(Exit.findErrorOption(exit));
  const { _tag, message } = error as { _tag: string; message: string };
  return `${_tag}: ${message.replace(/\n\s*/g, " ")}`;
};
const loose = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(Effect.provideService(Request.ParseOptions, lenient));
// Takes any object, even one TypeScript refuses; a cast stands for one from elsewhere.
const page = (body: object) => Request.compile(sendPage, { body } as never);

assert.equal(
  await outcome(page({ limit: 5, count: 3 })),
  '{"page_size":"5","count":"3"}',
);
assert.equal(
  await outcome(page({ page_size: "5", count: "3" })),
  '{"page_size":"5","count":"3"}',
);
assert.equal(
  await outcome(page({ limit: 5, count: "3" })),
  'SchemaError: Application form: Expected number at ["count"] Wire form: Expected no excess property at ["limit"]',
);
assert.equal(
  await outcome(everyIssue),
  'SchemaError: Application form: Expected number at ["count"] Wire form: Expected no excess property at ["limit"] Missing key at ["page_size"]',
);
assert.equal(
  await outcome(page({ limit: 5, page_size: "5", count: 3 })),
  'SchemaError: Application form: Expected no excess property at ["page_size"] Wire form: Expected no excess property at ["limit"]',
);
assert.equal(
  await outcome(page({ page_size: "many", count: "3" })),
  'SchemaError: Application form: Expected no excess property at ["page_size"] Wire form: Expected a finite number at ["limit"]',
);
assert.equal(
  await outcome(
    Request.compile(json(Ids), { body: { ids: [5, "6"] } as never }),
  ),
  'SchemaError: Application form: Expected number at ["ids"][1] Wire form: Expected string at ["ids"][0]',
);
assert.equal(
  await outcome(Request.compile(json(Ids), { body: { ids: ["5", "6"] } })),
  '{"ids":["5","6"]}',
);
assert.equal(
  await outcome(refused),
  'SchemaError: Expected no excess property at ["due"]',
);
assert.equal(await outcome(stripped), '{"_tag":"Comment","text":"x"}');
const titled = json(Schema.Struct({ title: Schema.String }));
const extra = { title: "a", extra: 1 };
assert.equal(
  await outcome(Request.compile(titled, { body: extra })),
  'SchemaError: Expected no excess property at ["extra"]',
);
assert.equal(
  await outcome(loose(Request.compile(titled, { body: extra }))),
  '{"title":"a"}',
);

// A constructor default fills the application form only.
const Defaulted = Schema.Struct({
  a: Schema.FiniteFromString,
  n: Schema.FiniteFromString.pipe(
    Schema.withConstructorDefault(Effect.succeed(7)),
  ),
});
assert.equal(
  await outcome(Request.compile(json(Defaulted), { body: { a: 1 } })),
  '{"a":"1","n":"7"}',
);
assert.equal(
  await outcome(
    Request.compile(json(Defaulted), { body: { a: "1" } as never }),
  ),
  'SchemaError: Application form: Expected number at ["a"] Wire form: Missing key at ["n"]',
);
// Effect's constructor treats an explicit undefined as a request for the default.
const unsetN = { a: 1, n: undefined } as never;
assert.equal(
  await outcome(Request.compile(json(Defaulted), { body: unsetN })),
  '{"a":"1","n":"7"}',
);
assert.deepEqual(await Effect.runPromise(Defaulted.makeEffect(unsetN)), {
  a: 1,
  n: 7,
});
assert.equal(
  await outcome(Request.compile(json(Defaulted), { body: { a: 1, n: 3 } })),
  '{"a":"1","n":"3"}',
);

// undefined under each optional form
const note = <F extends Schema.Top>(field: F) =>
  json(Schema.Struct({ note: field }));
const getThings = Request.get("https://api.example.test/things");
const omitted = { note: undefined } as never;
assert.equal(
  await outcome(
    Request.compile(note(Schema.optional(Schema.String)), { body: omitted }),
  ),
  '{"note":null}',
);
assert.equal(
  await outcome(
    Request.compile(
      getThings.pipe(
        Request.query(Schema.Struct({ note: Schema.optional(Schema.String) })),
      ),
      { query: omitted },
    ),
  ),
  "https://api.example.test/things",
);
assert.equal(
  await outcome(
    Request.compile(note(Schema.optionalKey(Schema.String)), { body: omitted }),
  ),
  'SchemaError: Expected string at ["note"]',
);
assert.equal(
  await outcome(
    Request.compile(note(Schema.UndefinedOr(Schema.String)), {
      body: omitted,
    }),
  ),
  '{"note":null}',
);
assert.equal(
  await outcome(Request.compile(note(Schema.Any), { body: omitted })),
  "{}",
);

// NaN
const nan = { note: NaN } as never;
assert.equal(
  await outcome(Request.compile(note(Schema.Number), { body: nan })),
  '{"note":"NaN"}',
);
assert.equal(
  await outcome(
    Request.compile(
      getThings.pipe(Request.query(Schema.Struct({ note: Schema.Number }))),
      { query: nan },
    ),
  ),
  "https://api.example.test/things?note=NaN",
);
assert.equal(
  await outcome(Request.compile(note(Schema.Finite), { body: nan })),
  'SchemaError: Expected a finite number at ["note"]',
);
assert.equal(
  await outcome(Request.compile(note(Schema.Any), { body: nan })),
  '{"note":null}',
);

// A Map and a class instance
const map = { note: new Map([["a", 1]]) } as never;
assert.equal(
  await outcome(Request.compile(note(Schema.Any), { body: map })),
  '{"note":{}}',
);
assert.equal(
  await outcome(
    Request.compile(note(Schema.Record(Schema.String, Schema.Unknown)), {
      body: map,
    }),
  ),
  '{"note":{}}',
);
assert.equal(
  await outcome(Request.compile(note(Schema.Unknown), { body: map })),
  'SchemaError: Expected JSON value at ["note"]',
);
class Point {
  readonly x = 1;
}
const point = { note: new Point() } as never;
assert.equal(
  await outcome(Request.compile(note(Schema.Any), { body: point })),
  '{"note":{"x":1}}',
);
assert.equal(
  await outcome(Request.compile(note(Schema.Unknown), { body: point })),
  'SchemaError: Expected JSON value at ["note"]',
);

// Query and header writers
assert.equal(
  await outcome(
    Request.compile(
      getThings.pipe(Request.query(Schema.Struct({ note: Schema.Any }))),
      { query: { note: { x: 1 } } as never },
    ),
  ),
  'InvalidRequest: The query field "note" must encode a scalar value or a list of scalar values',
);
assert.equal(
  await outcome(
    Request.compile(
      getThings.pipe(Request.headers(Schema.Struct({ "x-count": Schema.Any }))),
      { headers: { "x-count": 5 } as never },
    ),
  ),
  'InvalidRequest: The header field "x-count" must have a string value',
);

// Void takes any value, and a union can fall through to it.
const ack = json(Schema.Struct({ ack: Schema.Void }));
for (const value of [undefined, null, 5, { a: 1 }])
  assert.equal(
    await outcome(Request.compile(ack, { body: { ack: value } as never })),
    '{"ack":null}',
  );
const namedOrVoid = json(
  Schema.Union([Schema.Struct({ a: Schema.String }), Schema.Void]),
);
assert.equal(
  await outcome(
    Request.compile(namedOrVoid, { body: { a: "x", b: 1 } as never }),
  ),
  "null",
);
