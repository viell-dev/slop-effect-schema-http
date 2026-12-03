import assert from "node:assert/strict";
// #region imports
import { Effect, Schema, SchemaTransformation } from "effect";
import { Body, Request } from "viell-effect-schema-http";
// #endregion imports

const jsonText = (compiled: Request.Compiled) => {
  const body = compiled.request.body;
  if (body._tag !== "Uint8Array") throw new Error("Expected JSON");
  return new TextDecoder().decode(body.body);
};
const failure = async <E>(pending: Effect.Effect<Request.Compiled, E>) =>
  String(await Effect.runPromise(Effect.flip(pending)));

// #region strict
const Person = Schema.Struct({
  name: Schema.String,
  age: Schema.FiniteFromString,
});
const createPerson = Request.post("/people").pipe(
  Request.body(Body.jsonSchema(Person)),
);
const withTypo = { name: "Ada", age: 36, nmae: "Ada" };

// Refused before dispatch: SchemaError naming ["nmae"].
const strict = Request.compile(createPerson, { body: withTypo });

// Effect's own default leaves the key out: {"name":"Ada","age":"36"}.
const lenient = Request.compile(createPerson, { body: withTypo }).pipe(
  Effect.provideService(Request.ParseOptions, { onExcessProperty: "ignore" }),
);
// #endregion strict
assert.match(await failure(strict), /\["nmae"\]/);

// #region strict-encoding
const Stamped = Schema.Struct({ name: Schema.String }).pipe(
  Schema.decodeTo(
    Schema.Struct({ name: Schema.String }),
    SchemaTransformation.transform({
      decode: (person) => person,
      // This encoder writes a key the wire side does not state.
      encode: (person) => ({ ...person, stamp: "v1" }),
    }),
  ),
);
const createStamped = Request.post("/people").pipe(
  Request.body(Body.jsonSchema(Stamped)),
);

// Refused: strictness applies to encoding too, so ["stamp"] is an excess key.
const stamped = Request.compile(createStamped, { body: { name: "Ada" } });
// #endregion strict-encoding
assert.match(await failure(stamped), /\["stamp"\]/);
assert.equal(
  jsonText(await Effect.runPromise(lenient)),
  '{"name":"Ada","age":"36"}',
);

// #region forms
// Either whole form works, and the schema writes the same body.
const application = Request.compile(createPerson, {
  body: { name: "Ada", age: 36 },
});
const wire = Request.compile(createPerson, {
  body: { name: "Ada", age: "36" },
});

const Pair = Schema.Struct({
  low: Schema.FiniteFromString,
  high: Schema.FiniteFromString,
});
// One field in each form fits neither form, so it is refused.
const mixed = Request.compile(
  Request.post("/ranges").pipe(Request.body(Body.jsonSchema(Pair))),
  { body: { low: 1, high: "2" } as never },
);
// #endregion forms
for (const pending of [application, wire])
  assert.equal(
    jsonText(await Effect.runPromise(pending)),
    '{"name":"Ada","age":"36"}',
  );
assert.match(await failure(mixed), /SchemaError/);

// #region constructor-default
const Counted = Schema.Struct({
  label: Schema.FiniteFromString,
  count: Schema.FiniteFromString.pipe(
    Schema.withConstructorDefault(Effect.succeed(7)),
  ),
});
const sendCounted = Request.post("/counts").pipe(
  Request.body(Body.jsonSchema(Counted)),
);

// The application form gets the constructor default: {"label":"1","count":"7"}.
const constructed = Request.compile(sendCounted, { body: { label: 1 } });

// The wire form is decoded instead, so the missing count is refused.
const decoded = Request.compile(sendCounted, {
  body: { label: "1" } as never,
});

// With both defaults, either form fills the field: {"label":"1","count":"7"}.
const BothDefaults = Schema.Struct({
  label: Schema.FiniteFromString,
  count: Schema.FiniteFromString.pipe(
    Schema.withDecodingDefault(Effect.succeed("7")),
    Schema.withConstructorDefault(Effect.succeed(7)),
  ),
});
const sendBoth = Request.post("/counts").pipe(
  Request.body(Body.jsonSchema(BothDefaults)),
);
const decodedWithDefault = Request.compile(sendBoth, { body: { label: "1" } });
const constructedWithDefault = Request.compile(sendBoth, {
  body: { label: 1 },
});
// #endregion constructor-default
assert.equal(
  jsonText(await Effect.runPromise(constructed)),
  '{"label":"1","count":"7"}',
);
assert.match(await failure(decoded), /Missing key/);
assert.equal(
  jsonText(await Effect.runPromise(decodedWithDefault)),
  '{"label":"1","count":"7"}',
);
assert.equal(
  jsonText(await Effect.runPromise(constructedWithDefault)),
  '{"label":"1","count":"7"}',
);

// #region one-schema
const Paging = Schema.Struct({ page: Schema.FiniteFromString });
const Sorting = Schema.Struct({ sort: Schema.String });
const listThings = Request.get("/things").pipe(Request.query(Paging));

// Refused: a second schema for the same group is an InvalidRequest.
const stacked = listThings.pipe(Request.query(Sorting));

// Compose the fields into one schema instead...
const both = Request.get("/things").pipe(
  Request.query(Schema.Struct({ ...Paging.fields, ...Sorting.fields })),
);
// ...or replace the group's schema at the call site.
const sortedOnly = listThings.pipe(
  Request.unbind("query"),
  Request.query(Sorting),
);
// #endregion one-schema
assert.match(
  await failure(
    Request.compile(stacked, { query: { page: 2, sort: "name" } } as never),
  ),
  /The query group has 2 schemas/,
);
assert.equal(
  (
    await Effect.runPromise(
      Request.compile(both, { query: { page: 2, sort: "name" } }),
    )
  ).request.url,
  "/things?page=2&sort=name",
);
assert.equal(
  (
    await Effect.runPromise(
      Request.compile(sortedOnly, { query: { sort: "name" } }),
    )
  ).request.url,
  "/things?sort=name",
);

// #region raw-beside
const Operation = Schema.Struct({ op: Schema.String });

// Refused: the constructor's `?wsdl` is a raw value in a group a schema states.
const before = Request.get("https://soap.test/service?wsdl").pipe(
  Request.query(Operation),
);

// State the flag in the schema; a constructor default makes it optional in the input.
const after = Request.get("https://soap.test/service").pipe(
  Request.query(
    Schema.Struct({
      wsdl: Schema.Null.pipe(
        Schema.withConstructorDefault(Effect.succeed(null)),
      ),
      ...Operation.fields,
    }),
  ),
);

// Unbinding alone does not help: the raw `?wsdl` stays, and the new schema refuses it too.
const rebound = before.pipe(Request.unbind("query"), Request.query(Operation));
// #endregion raw-beside
assert.match(
  await failure(Request.compile(before, { query: { op: "describe" } })),
  /cannot also hold raw values: "wsdl"/,
);
assert.equal(
  (
    await Effect.runPromise(
      Request.compile(after, { query: { op: "describe" } }),
    )
  ).request.url,
  "https://soap.test/service?wsdl&op=describe",
);
assert.match(
  await failure(Request.compile(rebound, { query: { op: "describe" } })),
  /cannot also hold raw values: "wsdl"/,
);

// #region path-renderer
const thing = Request.pathValue("thing");
const renderRest = (
  input: { readonly rest: string },
  encode: (value: string) => string,
) => `/${encode(input.rest)}`;

// Refused: the renderer's schema reads the whole path value, where `thing` is an excess key.
const beforeRenderer = Request.get("/things").pipe(
  Request.path`/${thing}`,
  Request.path(Schema.Struct({ rest: Schema.String }), renderRest),
);

// State the template's field in the renderer's schema too: /things/a/b.
const afterRenderer = Request.get("/things").pipe(
  Request.path`/${thing}`,
  Request.path(
    Schema.Struct({ thing: Schema.String, rest: Schema.String }),
    renderRest,
  ),
);
// #endregion path-renderer
const pathInput = { path: { thing: "a", rest: "b" } };
assert.match(
  await failure(Request.compile(beforeRenderer, pathInput)),
  /\["thing"\]/,
);
assert.equal(
  (await Effect.runPromise(Request.compile(afterRenderer, pathInput))).request
    .url,
  "/things/a/b",
);

// #region removal
const Limited = Schema.Struct({
  limit: Schema.FiniteFromString.pipe(
    Schema.withConstructorDefault(Effect.succeed(25)),
  ),
});
const limited = Request.get("/things").pipe(Request.query(Limited));

// No longer refused, and still ?limit=25: a removal takes out raw values only.
const stillLimited = limited.pipe(Request.removeQuery("limit"));

// Make the field optional in a variant that may leave it out: /things.
const unlimited = limited.pipe(
  Request.unbind("query"),
  Request.query(
    Schema.Struct({ limit: Schema.optional(Schema.FiniteFromString) }),
  ),
);
// #endregion removal
// The article retains 0.21's output; since 0.22 a removal with no raw value to take out beside a
// schema is refused.
assert.equal(
  (await Effect.runPromise(Effect.flip(Request.compile(stillLimited, {}))))
    ._tag,
  "InvalidRequest",
);
assert.equal(
  (await Effect.runPromise(Request.compile(unlimited, {}))).request.url,
  "/things",
);

// #region omitted-group
const Optional = Schema.Struct({ limit: Schema.optionalKey(Schema.String) });
const optionalQuery = Request.get("/things").pipe(Request.query(Optional));

// An omitted group is read as {}: /things.
const omitted = Request.compile(optionalQuery, {});

// An explicit undefined goes to the schema, which refuses it here.
const undefinedGroup = Request.compile(optionalQuery, {
  query: undefined,
} as never);
// #endregion omitted-group
assert.equal((await Effect.runPromise(omitted)).request.url, "/things");
assert.match(await failure(undefinedGroup), /Expected object/);

// #region json-writer
const Anything = Schema.Struct({ value: Schema.Any });

// Body.jsonSchema writes what Effect's JSON writer writes: {"value":null}.
const effectWriter = Request.compile(
  Request.post("/things").pipe(Request.body(Body.jsonSchema(Anything))),
  { body: { value: Number.NaN } },
);

// A schema that requires a finite number fails before serialization.
const finite = Schema.Struct({ value: Schema.Finite });
const checkedWriter = Request.compile(
  Request.post("/things").pipe(Request.body(Body.jsonSchema(finite))),
  { body: { value: Number.NaN } },
);
// #endregion json-writer
assert.equal(jsonText(await Effect.runPromise(effectWriter)), '{"value":null}');
assert.match(
  await failure(checkedWriter),
  /Expected a finite number\s+at \["value"\]/,
);

// #region form-wire
const Counter = Schema.Struct({ count: Schema.FiniteFromString });
const sendCount = Request.post("/counts").pipe(
  Request.body(
    Body.urlEncoded.pipe(
      Body.encodeSchema(Schema.fromURLSearchParams(Counter)),
    ),
  ),
);

// The wire form is the prepared URLSearchParams, so the inner schema's encoded
// record fits neither form: Expected number, then Expected URLSearchParams.
const encodedRecord = Request.compile(sendCount, {
  body: { count: "1" } as never,
});

// Give the application value or a prepared form: count=1 either way.
const fromValue = Request.compile(sendCount, { body: { count: 1 } });
const fromPrepared = Request.compile(sendCount, {
  body: new URLSearchParams({ count: "1" }),
});
// #endregion form-wire
const formText = async (pending: Effect.Effect<Request.Compiled, unknown>) => {
  const body = (await Effect.runPromise(pending)).request.body;
  if (body._tag !== "Uint8Array")
    throw new Error("Expected a URL-encoded form");
  return new TextDecoder().decode(body.body);
};
assert.match(
  await failure(encodedRecord),
  /Expected number[\s\S]*Expected URLSearchParams/,
);
assert.equal(await formText(fromValue), "count=1");
assert.equal(await formText(fromPrepared), "count=1");

// #region built-ins
const Note = Schema.Struct({ title: Schema.optionalKey(Schema.String) });
const createNote = Request.post("/notes").pipe(
  Request.body(Body.jsonSchema(Note)),
);

// A struct reads an object by its fields, and a Date has none the struct states: {}.
const fromDate = Request.compile(createNote, { body: new Date(0) as never });

// A prepared form under a schema whose application form takes any object is
// read as that object and written again from its own fields: an empty form.
const anyForm = Request.post("/forms").pipe(
  Request.body(
    Body.formData.pipe(
      Body.encodeSchema(Schema.fromFormData(Schema.Struct({}))),
    ),
  ),
);
const prepared = new FormData();
prepared.append("title", "Ada");
const emptied = Request.compile(anyForm, { body: prepared });

// Pass a prepared form to Body.formData directly instead.
const sent = Request.compile(
  Request.post("/forms").pipe(Request.body(Body.formData)),
  { body: prepared },
);
// #endregion built-ins
assert.equal(jsonText(await Effect.runPromise(fromDate)), "{}");
const formEntries = async (
  pending: Effect.Effect<Request.Compiled, unknown>,
) => {
  const body = (await Effect.runPromise(pending)).request.body;
  if (body._tag !== "FormData") throw new Error("Expected a form");
  return [...body.formData.entries()];
};
assert.deepEqual(await formEntries(emptied), []);
assert.deepEqual(await formEntries(sent), [["title", "Ada"]]);
