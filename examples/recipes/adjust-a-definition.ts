import assert from "node:assert/strict";
import { HttpClient, HttpClientResponse } from "effect/http";
// #region define
import { Effect, flow, Schema } from "effect";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";

const Thing = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  description: Schema.String,
});
const Problem = Schema.Struct({ detail: Schema.String });

const api = Request.baseUrl("https://api.example.test/v1");
const missing = Response.status(
  404,
  Response.tag("Missing", Body.jsonSchema(Problem)),
);
const thingId = Request.pathValue("id", Schema.FiniteFromString);
const Count = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
);

export const ThingsQuery = Schema.Struct({
  page: Count.pipe(Schema.withConstructorDefault(Effect.succeed(1))),
  limit: Count.pipe(Schema.withConstructorDefault(Effect.succeed(25))),
});

export const getThings = Operation.make(
  Request.get("/things").pipe(api, Request.query(ThingsQuery)),
  Response.status(
    200,
    Response.tag("Found", Body.jsonSchema(Schema.Array(Thing))),
  ).pipe(Response.orElse(missing)),
);

export const getThing = Operation.make(
  Request.get("").pipe(api, Request.path`/things/${thingId}`),
  Response.status(200, Response.tag("Found", Body.jsonSchema(Thing))).pipe(
    Response.orElse(missing),
  ),
);
// #endregion define

// #region adjust
const ThingOption = Schema.Struct({ id: Schema.Number, name: Schema.String });

const withoutPaging = Request.unbind("query");
const idAndNameOnly = Request.setQuery({ limit: "all", fields: "id,name" });
const asOptions = Response.replace(
  200,
  Response.tag("Found", Body.jsonSchema(Schema.Array(ThingOption))),
);

const thingOptions = getThings.pipe(
  Operation.mapRequest(withoutPaging),
  Operation.mapRequest(idAndNameOnly),
  Operation.mapResponse(asOptions),
);
// #endregion adjust

// #region extend
const SearchQuery = Schema.Struct({
  ...ThingsQuery.fields,
  search: Schema.NonEmptyString,
});
const searchable = flow(Request.unbind("query"), Request.query(SearchQuery));

const searchThings = getThings.pipe(Operation.mapRequest(searchable));
// execute({ query: { search: "lamp", page: 2 } }): ?page=2&limit=25&search=lamp
// #endregion extend

// #region run
const openPicker = Effect.gen(function* () {
  const options = yield* thingOptions.execute(undefined);
  const selected = yield* getThing.execute({ path: { id: 42 } });
  return {
    options: options._tag === "Found" ? options.value : [],
    selected: selected._tag === "Found" ? selected.value : undefined,
  };
});
// #endregion run

const first = { id: 42, name: "first", description: "synthetic" };
const sent: Array<string> = [];
const answering = (list: (url: URL) => unknown) =>
  HttpClient.make((request, url) => {
    sent.push(url.href);
    const body = url.pathname.endsWith("/things") ? list(url) : first;
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new globalThis.Response(JSON.stringify(body)),
      ),
    );
  });
const provided = Effect.provideService(
  HttpClient.HttpClient,
  answering((url) =>
    url.searchParams.has("fields") ? [{ id: 42, name: "first" }] : [first],
  ),
);

assert.deepEqual(await Effect.runPromise(openPicker.pipe(provided)), {
  options: [{ id: 42, name: "first" }],
  selected: first,
});
assert.deepEqual(sent, [
  "https://api.example.test/v1/things?limit=all&fields=id%2Cname",
  "https://api.example.test/v1/things/42",
]);

// The search variant keeps the definition's paging and adds its own field.
const found = await Effect.runPromise(
  searchThings.execute({ query: { search: "lamp", page: 2 } }).pipe(provided),
);
assert.equal(found._tag, "Found");
assert.deepEqual(found.value, [first]);
assert.equal(
  sent.at(-1),
  "https://api.example.test/v1/things?page=2&limit=25&search=lamp",
);
const emptySearch = await Effect.runPromise(
  Effect.flip(searchThings.execute({ query: { search: "" } })).pipe(provided),
);
assert.ok(Schema.isSchemaError(emptySearch));

// The original definition is unchanged: it still asks for a page of whole things,
// so an answer without a description fails it.
const page = await Effect.runPromise(getThings.execute({}).pipe(provided));
assert.equal(page._tag, "Found");
assert.deepEqual(page.value, [first]);
assert.equal(sent.at(-1), "https://api.example.test/v1/things?page=1&limit=25");
const optionsOnly = Effect.provideService(
  HttpClient.HttpClient,
  answering(() => [{ id: 42, name: "first" }]),
);
const original = await Effect.runPromise(
  Effect.flip(getThings.execute({})).pipe(optionsOnly),
);
assert.equal(original._tag, "DecodeError");

// A raw value in a group a schema states compiles, then fails when the request is prepared.
const sentBefore = sent.length;
const rawBeside = getThings.pipe(Operation.mapRequest(idAndNameOnly));
const refused = await Effect.runPromise(
  Effect.flip(rawBeside.execute({})).pipe(provided),
);
assert.ok(refused instanceof Request.InvalidRequest);
assert.match(refused.message, /A schema states the query group/);
assert.equal(sent.length, sentBefore);

// A removal takes out raw values only, and the schema writes page, so it fails the same way.
const unpaged = getThings.pipe(
  Operation.mapRequest(Request.removeQuery("page")),
);
const refusedRemoval = await Effect.runPromise(
  Effect.flip(unpaged.execute({})).pipe(provided),
);
assert.ok(refusedRemoval instanceof Request.InvalidRequest);
assert.match(
  refusedRemoval.message,
  /a removal has no raw value to take out: "page"/,
);
assert.equal(sent.length, sentBefore);

// The error case came through the variant, and the component reads each outcome.
const absent = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new globalThis.Response('{"detail":"nothing here"}', { status: 404 }),
    ),
  ),
);
const noThings = Effect.provideService(HttpClient.HttpClient, absent);
const outcome = await Effect.runPromise(
  thingOptions.execute(undefined).pipe(noThings),
);
assert.equal(outcome._tag, "Missing");
// @ts-expect-error thingOptions has no binding left, so input written for getThings does not compile.
void thingOptions.execute({ query: { page: 2 } });
assert.deepEqual(await Effect.runPromise(openPicker.pipe(noThings)), {
  options: [],
  selected: undefined,
});
