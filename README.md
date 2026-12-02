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

A definition describes the most common request, not the only one. Write it once, near the
integration, and let each part of your application adjust its request, response or options. [Getting
started](https://viell-dev.github.io/slop-effect-schema-http/getting-started) supplies a complete
in-memory example you can run without a server or credentials.

## Schema-backed input is strict by default

A path value, query, header group or body that has a schema takes one whole value, in the schema's
application form or its wire form. The library passes it through the schema once and sends what the
schema writes. **A key the schema does not state is an error before anything is sent**, which
differs from Effect's own default of leaving the key out. Provide `Request.ParseOptions` to choose
Effect's options instead, such as `{ onExcessProperty: "ignore" }`. Everything else is Effect's own
reading;
[Limits](https://viell-dev.github.io/slop-effect-schema-http/limits#effect-behaviour-the-library-does-not-correct)
lists what the library does not correct.

## Install

In an existing Node.js 24 or 26 ESM project with Effect `^4.0.7`, add the library:

```sh
npm install viell-effect-schema-http
```

`0.20.1` is the current release. The same package is available as a checksummed [GitHub release
tarball](https://github.com/viell-dev/slop-effect-schema-http/releases/tag/0.20.1). This compatible
patch sends a `Schema.Error` or `Schema.TaggedError` body again in most schemas, as `0.19` did,
prepares a recursive struct with a renamed key without its time doubling at each level, and names
some refusals more precisely. Read [What's in
0.20](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.20) for the checked
example. Updating from `0.19` still includes 0.20.0's breaking changes: `Option` values now keep or
refuse what they are given too. A payload keeps the fields its schema states, a native `Option`
where its encoded payload belongs is no longer sent as `{}`, some built-ins a struct would rebuild
now refuse, though others are still sent as `{}`, and a fieldless value several `oneOf` members read
refuses as ambiguous.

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
- [What's in 0.20](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.20): the
  compatible 0.20.1 fixes, Option payloads and wrappers kept or refused, built-ins, `oneOf`
  ambiguity, migration and limits.
- [Release history](https://viell-dev.github.io/slop-effect-schema-http/release-notes/): earlier
  articles and a comparison of the related schema-input repairs.
- [Versions](https://viell-dev.github.io/slop-effect-schema-http/versions): updates and
  compatibility policy. [CHANGELOG.md](./CHANGELOG.md) records the detailed history.

## Project and contribution

Agents write and maintain this project. Its code is not human-reviewed. The source is
[MIT-licensed](./LICENSE). The [release
tracker](https://github.com/viell-dev/slop-effect-schema-http/issues/2) records the first stable
release's qualification and publication.

Use [CONTRIBUTING.md](./CONTRIBUTING.md) for checkout setup, verification and pull requests. [Report
a defect](https://github.com/viell-dev/slop-effect-schema-http/issues/new?template=bug_report.yml)
with a small synthetic reproduction and library, Effect and environment versions. Include expected
and actual results; keep credentials and private service data out. For sensitive security reports,
follow the [security policy](./SECURITY.md).
