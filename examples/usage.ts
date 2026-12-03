import assert from "node:assert/strict";
import { HttpClient, HttpClientResponse } from "effect/http";
// #region shared
import { Effect, flow, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";

const api = Request.baseUrl("https://api.example.test");
const userId = Request.pathValue("userId", Schema.FiniteFromString);
const userPath = Request.path`/users/${userId}`;
const User = Schema.Struct({ id: Schema.Number, name: Schema.String });
const userBody = Body.jsonSchema(User);
// #endregion shared

// #region update
const updateUser = Operation.make(
  Request.patch("").pipe(
    api,
    userPath,
    Request.body(Body.jsonSchema(Schema.Struct({ name: Schema.String }))),
  ),
  Response.status(200, userBody),
);

const rename = updateUser.execute({
  path: { userId: 42 },
  body: { name: "Grace" },
});
// PATCH https://api.example.test/users/42 with JSON { "name": "Grace" }
// Result: { id: number, name: string }
// #endregion update

// #region input-type
export type UpdateUserInput = Operation.InputOf<typeof updateUser>;
// { readonly path: { readonly userId: string | number } }
// & { readonly body: { readonly name: string } }
// #endregion input-type

// #region remove
const deleteUser = Operation.make(
  Request.del("").pipe(api, userPath),
  Response.status(204, Body.empty),
);

const remove = deleteUser.execute({ path: { userId: 42 } });
// DELETE https://api.example.test/users/42
// Result: undefined after an HTTP 204 response with an empty body.
// #endregion remove

// #region list
export const UsersQuery = Schema.Struct({
  limit: Schema.FiniteFromString.pipe(
    Schema.withConstructorDefault(Effect.succeed(25)),
  ),
});

export const listUsers = Operation.make(
  Request.get("/users").pipe(api, Request.query(UsersQuery)),
  Response.status(200, Body.jsonSchema(Schema.Array(User))),
);
// execute({}): GET https://api.example.test/users?limit=25
// execute({ query: { limit: 5 } }): ?limit=5
// #endregion list

// #region adjust
// Keep the definition's fields and add one.
const SearchQuery = Schema.Struct({
  ...UsersQuery.fields,
  search: Schema.String,
});
const searchable = flow(Request.unbind("query"), Request.query(SearchQuery));

const searchUsers = listUsers.pipe(Operation.mapRequest(searchable));
// execute({ query: { search: "ada" } }): ?limit=25&search=ada

// Or replace them with a schema of the variant's own.
const ByEmail = Schema.Struct({ email: Schema.String });
const byEmail = flow(Request.unbind("query"), Request.query(ByEmail));

const findByEmail = listUsers.pipe(Operation.mapRequest(byEmail));
// execute({ query: { email: "ada@example.test" } }): ?email=ada%40example.test
// #endregion adjust

// #region adjust-raw
const inFrench = Request.setHeader("accept-language", "fr");

const usersInFrench = listUsers.pipe(Operation.mapRequest(inFrench));
// The headers have no schema, so a raw value is enough. listUsers does not change.
// #endregion adjust-raw

// #region adjust-shape
const UserName = Schema.Struct({ name: Schema.String });
const namesOnly = flow(
  Request.unbind("query"),
  Request.setQuery({ limit: "100", fields: "name" }),
);
const asNames = Response.replace(200, Body.jsonSchema(Schema.Array(UserName)));

const listNames = listUsers.pipe(
  Operation.mapRequest(namesOnly),
  Operation.mapResponse(asNames),
);
// GET https://api.example.test/users?limit=100&fields=name
// Result: an array of { name: string }. The whole user has left this variant's type.
// #endregion adjust-shape

// #region fetch
const overFetch = rename.pipe(Effect.provide(FetchHttpClient.layer));
// After setting your service's URL: await Effect.runPromise(overFetch).
// #endregion fetch

// #region generator
const mergeUsers = Effect.gen(function* () {
  const kept = yield* updateUser.execute({
    path: { userId: 42 },
    body: { name: "Grace" },
  });
  yield* deleteUser.execute({ path: { userId: 43 } });
  return kept;
});
// One Effect that runs both requests in order. Provide a client as above.
// #endregion generator

// #region named-function
const renameUser = Effect.fn("renameUser")(function* (
  id: number,
  name: string,
) {
  const user = yield* updateUser.execute({
    path: { userId: id },
    body: { name },
  });
  return user.name;
});

const renamed = renameUser(42, "Grace");
// An Effect again, so nothing has been sent yet.
// #endregion named-function

const received: string[] = [];
const languages: Array<string | undefined> = [];
const synthetic = HttpClient.make((request, url) => {
  received.push(`${request.method} ${url.href}`);
  languages.push(request.headers["accept-language"]);
  if (request.method === "PATCH") {
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.body._tag, "Uint8Array");
    if (request.body._tag === "Uint8Array") {
      assert.deepEqual(
        JSON.parse(new TextDecoder().decode(request.body.body)),
        { name: "Grace" },
      );
    }
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new globalThis.Response('{"id":42,"name":"Grace"}'),
      ),
    );
  }
  if (request.method === "GET") {
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new globalThis.Response(
          url.searchParams.has("fields")
            ? '[{"name":"Grace"}]'
            : '[{"id":42,"name":"Grace"}]',
        ),
      ),
    );
  }
  assert.equal(request.method, "DELETE");
  assert.equal(request.body._tag, "Empty");
  return Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new globalThis.Response(null, { status: 204 }),
    ),
  );
});
assert.ok(Effect.isEffect(overFetch));
assert.deepEqual(received, []);
assert.deepEqual(
  await Effect.runPromise(
    rename.pipe(Effect.provideService(HttpClient.HttpClient, synthetic)),
  ),
  { id: 42, name: "Grace" },
);
assert.equal(
  await Effect.runPromise(
    remove.pipe(Effect.provideService(HttpClient.HttpClient, synthetic)),
  ),
  undefined,
);
assert.deepEqual(received, [
  "PATCH https://api.example.test/users/42",
  "DELETE https://api.example.test/users/42",
]);

received.length = 0;
const provided = Effect.provideService(HttpClient.HttpClient, synthetic);
assert.deepEqual(await Effect.runPromise(mergeUsers.pipe(provided)), {
  id: 42,
  name: "Grace",
});
assert.equal(await Effect.runPromise(renamed.pipe(provided)), "Grace");
const people = [{ id: 42, name: "Grace" }];
for (const [run, expected] of [
  [listUsers.execute({}), people],
  [listUsers.execute({ query: { limit: 5 } }), people],
  [searchUsers.execute({ query: { search: "ada" } }), people],
  [findByEmail.execute({ query: { email: "ada@example.test" } }), people],
  [usersInFrench.execute({}), people],
  [listNames.execute(undefined), [{ name: "Grace" }]],
] as const) {
  assert.deepEqual(await Effect.runPromise(run.pipe(provided)), expected);
}
// @ts-expect-error listNames has no binding left, so input written for listUsers does not compile.
void listNames.execute({ query: { limit: 5 } });
assert.deepEqual(received, [
  "PATCH https://api.example.test/users/42",
  "DELETE https://api.example.test/users/43",
  "PATCH https://api.example.test/users/42",
  "GET https://api.example.test/users?limit=25",
  "GET https://api.example.test/users?limit=5",
  "GET https://api.example.test/users?limit=25&search=ada",
  "GET https://api.example.test/users?email=ada%40example.test",
  "GET https://api.example.test/users?limit=25",
  "GET https://api.example.test/users?limit=100&fields=name",
]);
assert.deepEqual(languages.slice(-6), [
  undefined,
  undefined,
  undefined,
  undefined,
  "fr",
  undefined,
]);

// A raw value in a group a schema states fails when the request is prepared, and nothing is sent.
received.length = 0;
const rawBeside = listUsers.pipe(
  Operation.mapRequest(Request.setQuery("search", "ada")),
);
const refused = await Effect.runPromise(
  Effect.flip(rawBeside.execute({})).pipe(provided),
);
assert.ok(refused instanceof Request.InvalidRequest);
assert.match(refused.message, /A schema states the query group/);
assert.deepEqual(received, []);

// A removal takes out raw values only, and the schema writes limit, so it fails the same way.
const unlimited = listUsers.pipe(
  Operation.mapRequest(Request.removeQuery("limit")),
);
const refusedRemoval = await Effect.runPromise(
  Effect.flip(unlimited.execute({})).pipe(provided),
);
assert.ok(refusedRemoval instanceof Request.InvalidRequest);
assert.match(
  refusedRemoval.message,
  /a removal has no raw value to take out: "limit"/,
);
assert.deepEqual(received, []);
