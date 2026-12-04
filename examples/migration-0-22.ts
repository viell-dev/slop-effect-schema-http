import assert from "node:assert/strict";
import { HttpClient, HttpClientResponse } from "effect/http";
// #region imports
import { Effect, Schema } from "effect";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
// #endregion imports

const bodyText = (compiled: Request.Compiled) => {
  const body = compiled.request.body;
  if (body._tag !== "Uint8Array") throw new Error("Expected a body");
  return new TextDecoder().decode(body.body);
};
const failure = async <E>(pending: Effect.Effect<Request.Compiled, E>) =>
  await Effect.runPromise(Effect.flip(pending));

// #region json-writer
const addLine = Request.post("/lines").pipe(Request.body(Body.json));

// Body.json writes what Effect's JSON writer writes: {"qty":null}.
const written = Request.compile(addLine, { body: { qty: Number.NaN } });

// A schema that requires a finite number refuses it before anything is sent.
const Line = Schema.Struct({ qty: Schema.Finite });
const addCheckedLine = Request.post("/lines").pipe(
  Request.body(Body.jsonSchema(Line)),
);
const checked = Request.compile(addCheckedLine, { body: { qty: Number.NaN } });
// #endregion json-writer
assert.equal(bodyText(await Effect.runPromise(written)), '{"qty":null}');
const refused = await failure(checked);
assert.equal(refused._tag, "SchemaError");
assert.match(String(refused), /Expected a finite number\s+at \["qty"\]/);

// #region form-writer
const search = Request.post("/search").pipe(Request.body(Body.urlEncoded));

// A null field is written as the text null: q=a&cursor=null.
const withNull = Request.compile(search, { body: { q: "a", cursor: null } });

// Leave the field out, or give undefined, to send nothing for it: q=a.
const withoutCursor = Request.compile(search, {
  body: { q: "a", cursor: undefined },
});
// #endregion form-writer
assert.equal(bodyText(await Effect.runPromise(withNull)), "q=a&cursor=null");
assert.equal(bodyText(await Effect.runPromise(withoutCursor)), "q=a");

// #region form-errors
const submit = Operation.make(
  Request.post("https://api.example.test/search").pipe(
    Request.body(Body.urlEncoded),
  ),
  Response.status(204, Body.empty),
);
const submitted = submit.execute({ body: { q: "a" } }).pipe(
  // The form writers no longer fail with HttpBodyError, so this no longer compiles.
  // @ts-expect-error HttpBodyError is not among the operation's failures.
  Effect.catchTag("HttpBodyError", () => Effect.void),
);
// Remove the handler. The operation's other failures are unchanged.
const handled = submit.execute({ body: { q: "a" } });
// #endregion form-errors
const noContent = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new globalThis.Response(null, { status: 204 }),
    ),
  ),
);
for (const pending of [submitted, handled])
  await Effect.runPromise(
    Effect.provideService(pending, HttpClient.HttpClient, noContent),
  );

// #region computed
const Paging = Schema.Struct({ page: Schema.FiniteFromString });
const stamped = Request.setQuery("ts", () => undefined);

// Refused before the function runs, whatever it would return.
const before = Request.get("/things").pipe(Request.query(Paging), stamped);

// Take the shared transform's value out where a schema states the group...
const removed = before.pipe(Request.removeQuery("ts"));

// ...or state the field in the schema. A constructor default runs for each request.
const after = Request.get("/things").pipe(
  Request.query(
    Schema.Struct({
      ...Paging.fields,
      ts: Schema.String.pipe(
        Schema.withConstructorDefault(
          Effect.sync(() => new Date().toISOString()),
        ),
      ),
    }),
  ),
);
// #endregion computed
const invalid = await failure(Request.compile(before, { query: { page: 1 } }));
assert.equal(invalid._tag, "InvalidRequest");
assert.match(invalid.message, /cannot also hold raw values: "ts"/);
assert.equal(
  (await Effect.runPromise(Request.compile(removed, { query: { page: 1 } })))
    .request.url,
  "/things?page=1",
);
assert.match(
  (await Effect.runPromise(Request.compile(after, { query: { page: 1 } })))
    .request.url,
  /^\/things\?page=1&ts=\d{4}-\d{2}-\d{2}T/,
);

// #region no-input
const health = Request.get("https://api.example.test/health");

// Compiles: undefined is the only input of a request with no bindings.
const checkedHealth = Request.compile(health, undefined);

// @ts-expect-error A request with no bindings no longer takes stale input.
const stale = Request.compile(health, { query: { page: 2 } });

// Name Request.NoInput, or make the helper generic, where 0.21.0 code wrote unknown.
const paged = (request: Request.Request<Request.NoInput>) =>
  request.pipe(Request.query(Paging));
const pagedHealth = paged(health);

// A helper that adds no binding can keep the input generic instead.
const traced = <I, E, R>(request: Request.Request<I, E, R>) =>
  request.pipe(Request.setHeader("x-trace", "on"));
const tracedHealth = traced(health);
// #endregion no-input
for (const pending of [checkedHealth, stale])
  assert.equal(
    (await Effect.runPromise(pending)).request.url,
    "https://api.example.test/health",
  );
assert.equal(
  (
    await Effect.runPromise(
      Request.compile(pagedHealth, { query: { page: 2 } }),
    )
  ).request.url,
  "https://api.example.test/health?page=2",
);
assert.equal(
  (await Effect.runPromise(Request.compile(tracedHealth, undefined))).request
    .headers["x-trace"],
  "on",
);

// #region no-input-operation
const ping = Operation.make(health, Response.status(204, Body.empty));

// @ts-expect-error An operation with no input is no longer an Operation<void, …>.
const asVoid: Operation.Operation<void, void, unknown, unknown> = ping;

// Name Request.NoInput for its input instead.
const asNoInput: Operation.Operation<Request.NoInput, void, unknown, unknown> =
  ping;

// A call written as ping.execute() for 0.21.0 passes undefined.
const pinged = ping.execute(undefined);
// #endregion no-input-operation
await Effect.runPromise(
  Effect.provideService(pinged, HttpClient.HttpClient, noContent),
);
for (const operation of [asVoid, asNoInput])
  await Effect.runPromise(
    Effect.provideService(
      operation.execute(undefined),
      HttpClient.HttpClient,
      noContent,
    ) as Effect.Effect<void, unknown>,
  );

// #region labelled
const Renamed = Schema.Struct({ limit: Schema.FiniteFromString }).pipe(
  Schema.encodeKeys({ limit: "page_size" }),
);
const listPage = Request.get("/things").pipe(Request.query(Renamed));

// Neither form fits, and the message says which reason belongs to which form.
const both = Request.compile(listPage, { query: { page_size: 5 } } as never);
// #endregion labelled
assert.equal(
  (await failure(both)).message,
  [
    "Application form:",
    "Expected no excess property",
    '  at ["page_size"]',
    "Wire form:",
    "Expected string",
    '  at ["page_size"]',
  ].join("\n"),
);
