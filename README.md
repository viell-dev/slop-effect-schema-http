# Effect Schema HTTP

Define what your application sends to an HTTP service and what it expects back. Effect Schema
validates and transforms values, and your Effect HTTP client sends the request. The contract belongs
to your application; the server does not need to use this library or Effect.

## Example

Describe a user lookup and the JSON response your application understands. The constructor's path
and `Request.path` add together, so the example passes `""` and the template holds the whole path;
`Request.get("/users")` with the same template would ask for `/users/users/42`. A base URL is joined
to a relative path, and an absolute URL in the request bypasses it:

```ts
import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";

const api = Request.baseUrl("https://api.example.test");
const userId = Request.pathValue("userId", Schema.FiniteFromString);

const getUser = Operation.make(
  Request.get("").pipe(api, Request.path`/users/${userId}`),
  Response.status(
    200,
    Body.jsonSchema(Schema.Struct({ id: Schema.Number, name: Schema.String })),
  ),
);

const program = getUser
  .execute({ path: { userId: 42 } })
  .pipe(Effect.provide(FetchHttpClient.layer));
// Replace the example endpoint with your service, then: await Effect.runPromise(program).

// Adjust the definition where it is used. getUser itself does not change.
const inFrench = Request.setHeader("accept-language", "fr");
const getUserInFrench = getUser.pipe(Operation.mapRequest(inFrench));
```

Reuse `api` across requests to share the base URL. The path value's schema turns the number into URL
text, and the library escapes it. The response schema validates the returned JSON. Constructing
`program` sends nothing; evaluating it produces a typed user or an Effect failure.

`Request.setHeader` adds a raw value, which suits `getUser` because its headers have no schema. A
group stated by a schema is adjusted through its schema, and a raw value there fails when the
request is prepared;
[Usage](https://viell-dev.github.io/slop-effect-schema-http/usage#adjust-a-definition-where-it-is-used)
shows how.

A definition describes the most common request, not the only one. Write it once, near the
integration, and let each part of your application adjust its request, response or options. [Getting
started](https://viell-dev.github.io/slop-effect-schema-http/getting-started) supplies a complete
in-memory example you can run without a server or credentials.

## Schema-backed input is strict by default

A path value, query, header group or body that has a schema takes one whole value, in the schema's
application form or its wire form. The library passes it through the schema once and sends what the
schema writes. **By default, a key that a struct with declared fields does not state is an error
before anything is sent**: the library passes `{ onExcessProperty: "error" }`, where Effect's own
default leaves the key out. `Schema.Struct({})` takes any object, and a union can pass a value its
struct members refuse to a member that takes anything, such as `Schema.Void`. A path template reads
each value from its own field of `path`, so other keys there are not read. Provide
`Request.ParseOptions` to choose Effect's options instead, such as `{ onExcessProperty: "ignore" }`.
Everything else is Effect's own reading;
[Limits](https://viell-dev.github.io/slop-effect-schema-http/limits#effect-behaviour-the-library-does-not-correct)
lists what the library does not correct.

## Install

In an existing Node.js 24 or 26 ESM project with Effect `^4.0.7`, add the library:

```sh
npm install viell-effect-schema-http
```

`0.22.0` is the current release. The same package is available as a checksummed [GitHub release
tarball](https://github.com/viell-dev/slop-effect-schema-http/releases/tag/0.22.0). This is a
breaking release. Read [What's in
0.22](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.22) before updating from
`0.21`: `Body.json`, `Body.urlEncoded` and `Body.formData` write what Effect's own writers write, a
computed raw value beside a group schema is refused as soon as it is defined, and a request with no
bindings takes `Request.NoInput`, so an object passed as its input is a compile error.
[Versions](https://viell-dev.github.io/slop-effect-schema-http/versions#update-to-0-22-from-an-earlier-0-x)
gives the route from earlier releases.

TypeScript declarations and editor documentation are included. The supported environments are Node
24 or 26 on Windows/Linux and browser Fetch in Chromium. See [compatibility and
limits](https://viell-dev.github.io/slop-effect-schema-http/limits) for tested Effect/compiler
versions and provider boundaries.

## Documentation

- [Getting started](https://viell-dev.github.io/slop-effect-schema-http/getting-started):
  installation, a runnable example and the expected output.
- [Usage](https://viell-dev.github.io/slop-effect-schema-http/usage): add PATCH and DELETE actions,
  share URL descriptions, adjust a definition and connect an operation to your HTTP client.
- [Recipes](https://viell-dev.github.io/slop-effect-schema-http/recipes): everyday tasks that
  combine the modules, such as adjusting a definition for one component.
- [Module guides](https://viell-dev.github.io/slop-effect-schema-http/api): Request, Body, Response,
  Operation, Policy, Interaction, UrlEncoding and Transport, from basic use to advanced behavior.
- [Limits and recovery](https://viell-dev.github.io/slop-effect-schema-http/limits): compatibility,
  where the library's promise stops, failure stages and bug reporting.
- [What's in 0.22](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.22): Effect's
  own JSON and form writers, computed values beside a group schema, `Request.NoInput`, schema errors
  labelled by form, and migration.
- [Release history](https://viell-dev.github.io/slop-effect-schema-http/release-notes/): earlier
  articles, including 0.21's one strict pass through the schema, which withdrew the schema-input
  rules of 0.6 to 0.20.
- [Versions](https://viell-dev.github.io/slop-effect-schema-http/versions): updates and
  compatibility policy.
  [CHANGELOG.md](https://github.com/viell-dev/slop-effect-schema-http/blob/main/CHANGELOG.md)
  records the detailed history.

## Project and contribution

Agents write and maintain this project. Its code is not human-reviewed. The source is
[MIT-licensed](./LICENSE). The [release
tracker](https://github.com/viell-dev/slop-effect-schema-http/issues/2) records the first stable
release's qualification and publication.

Use
[CONTRIBUTING.md](https://github.com/viell-dev/slop-effect-schema-http/blob/main/CONTRIBUTING.md)
for checkout setup, verification and pull requests. [Report a
defect](https://github.com/viell-dev/slop-effect-schema-http/issues/new?template=bug_report.yml)
with a small synthetic reproduction and library, Effect and environment versions. Include expected
and actual results; keep credentials and private service data out. For sensitive security reports,
follow the [security
policy](https://github.com/viell-dev/slop-effect-schema-http/blob/main/SECURITY.md).
