# Limits and recovery

When a request fails, start with [Identify the failure stage](#identify-the-failure-stage) and [Read
a refusal message](#read-a-refusal-message). [Report a defect](#report-a-defect) says what a report
needs. [What you will likely meet](#what-you-will-likely-meet) lists the input behaviour that
surprises most often, and the sections between cover compatibility and where the library's promise
stops.

## Identify the failure stage

Each failure is a tagged error. The `_tag` column gives the string `Effect.catchTag` takes to handle
that stage, as [Handle a typed failure](./modules/operation.md#handle-a-typed-failure) shows.

| Outcome                                           | `_tag`                 | What to inspect                                                                                                                                                                                                                 |
| ------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Input schema error, Effect's `Schema.SchemaError` | `"SchemaError"`        | Check the value against the request schema, in one form. A value that fits neither gives reasons labelled by form. [Read the message](#read-a-refusal-message) for the fix. Nothing was sent.                                   |
| `HttpBody.HttpBodyError`                          | `"HttpBodyError"`      | Effect's JSON writer could not serialize a value, such as a bigint. Inspect the error's `cause`. The library's text, bytes and empty codecs also use this error to report the input type they require. Nothing was sent.        |
| `Request.InvalidRequest`                          | `"InvalidRequest"`     | Check URL rendering, custom encoders and `Request.mapBaseUrl` functions, and that a group a schema states has one schema and no raw values. The message names the fields and leaves out their values.                           |
| A base URL Effect's failure                       | That error's own       | The Effect given to `Request.baseUrl` failed, with its own error. Nothing was sent, and a retry policy does not repeat it.                                                                                                      |
| `HttpClientError`                                 | `"HttpClientError"`    | Check the provider, service reachability, and client middleware. A client can refuse a request the library passed on, such as `fetch` with a body on GET. A transport error alone does not prove the request was never applied. |
| `Response.UnexpectedResponse`                     | `"UnexpectedResponse"` | Add an explicit case for metadata the application needs to handle. The unmatched body has already been drained.                                                                                                                 |
| `Response.DecodeError`                            | `"DecodeError"`        | Inspect the selected contract, metadata and typed cause. Selection does not fall through after a decode failure.                                                                                                                |
| Timeout, Effect's `Cause.TimeoutError`            | `"TimeoutError"`       | Distinguish an attempt timeout from the caller's whole-operation limit; check whether repeating the action is safe.                                                                                                             |
| A retry schedule's failure                        | That error's own       | The policy's `Schedule` failed, and its error ends the operation. Check the schedule.                                                                                                                                           |

For unexpected text or encoding failures, read bytes and apply a decoder suited to the service's
format. For a browser-only failure, reproduce under the same origin, credentials and CORS policy; a
Node result cannot establish what the page can observe.

### Read a refusal message

A request refused before dispatch usually names where the problem is. Errors from a schema are
Effect's, and write the path as `at ["meta"]["at"]`, after the message. Errors from the library's
field-pair checks write it as `$["meta"]["at"]`, inside the message, where `$` is the whole group.
Messages from the library's text, bytes and empty body checks use `$` for the whole body. A query or
header writer names its field in quotes, as `The query field "note"`.

When a value fits neither form, the message labels each form's reasons and puts the application form
first. With `limit` renamed to `page_size`, `{ page_size: 5 }` produces this message.

```text
Application form:
Expected no excess property
  at ["page_size"]
Wire form:
Expected string
  at ["page_size"]
```

For the application form, use the `limit` key. For the wire form, make `page_size` a string. When
both forms give the same message, such as for a key that both refuse, it appears once without a
label. Otherwise the error's `issue` is a `Composite` whose `issues` hold the application form's
issue and then the wire form's. One form can also fail with a `Composite` of its own, such as under
`{ errors: "all" }` with two fields wrong, so the tag does not show which case it is. To test one
form, run Effect's call for it with the options preparation uses: the request's
`Request.ParseOptions`, with `onExcessProperty: "error"` added when they leave it out. Use the
schema's `makeEffect(value, { parseOptions })` for the application form, with a cast when the value
is typed for the wire form, and `Schema.decodeUnknownEffect(schema)(value, parseOptions)` for the
wire form. Effect's own default ignores a key the schema does not state, so a call without these
options can accept a value the request refuses.

The library adds no value the caller gave to its own messages. A message a schema's author wrote is
shown as written: a check whose message quotes the value it refuses, such as
`` `Rejected ${value}` ``, shows that value.

| Message                                                                                   | Cause                                                                                                                                                       | What to change                                                                                                                                        |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Expected no excess property`                                                             | A key the schema does not state, under the strict default                                                                                                   | Leave the key out, add it to the schema, or choose `{ onExcessProperty: "ignore" }`                                                                   |
| `Missing key`                                                                             | A required field left out of that form                                                                                                                      | Give the field, or give the whole value in the other form                                                                                             |
| `Expected object`, with no path                                                           | A value that is not an object where the schema needs one, such as a query or header group passed as `undefined` or `null`, or a list given to a body struct | Give an object, or leave a group out when its schema takes `{}`; only an omitted group is read as `{}`, and a required field then gives `Missing key` |
| `Expected exactly one member to match`                                                    | Several `oneOf` members take the value                                                                                                                      | Supply an unambiguous value, or use `anyOf` for first fit                                                                                             |
| `Expected JSON value`                                                                     | A value under `Schema.Unknown`, or a record of it, that is not already JSON, such as a `Date`                                                               | Convert it first, or use `Schema.Any` to let `JSON.stringify` write it                                                                                |
| `The query group has 2 schemas, and one schema states a group. …`, or the header form     | A second schema bound to a group                                                                                                                            | Compose their fields into one schema, or use `Request.unbind` before binding another                                                                  |
| `A schema states the query group, so it cannot also hold raw values: …`, or another group | A raw value, such as constructor query text like `?wsdl`, in a group a schema states                                                                        | State the field in the schema, remove the raw value, or use `Request.unbind` to send raw values without a schema                                      |
| `The query field "…" must encode a scalar value or a list of scalar values`               | A query value that is an object other than a `Date`, a function, a symbol or a nested list                                                                  | Encode the value to text, a number, a boolean or a `Date`, or a flat list of them                                                                     |
| `The header field "…" must have a string value`                                           | A header value that is not text or a list of text                                                                                                           | Encode the value to text in the schema                                                                                                                |
| `The query schema must encode a field record or field pairs: …`, or the header form       | A query or header schema whose output is neither a record of fields nor a list of name-value pairs                                                          | Make the schema encode to one of those; the rest of the message names what is malformed                                                               |
| `The path value "…" did not encode to one value`                                          | A path value schema that wrote something other than text, a number, a bigint or a boolean                                                                   | Make the schema encode to one scalar                                                                                                                  |
| `HttpBodyError` with a `JsonError` reason                                                 | `JSON.stringify` threw, for example on a bigint or a circular reference                                                                                     | Inspect `cause` and make the schema write a JSON representation of the value                                                                          |

## Report a defect

Use the [bug report
form](https://github.com/viell-dev/slop-effect-schema-http/issues/new?template=bug_report.yml).
Include the library version or commit, Node/browser and Effect versions, provider and settings,
synthetic inputs, expected and actual results, and a small reproduction. Distinguish the observed
response or wire facts from your interpretation of their cause. Do not post credentials, private
URLs or service data.

For sensitive security reports, follow the [security
policy](https://github.com/viell-dev/slop-effect-schema-http/blob/main/SECURITY.md), which uses
[GitHub private vulnerability
reporting](https://github.com/viell-dev/slop-effect-schema-http/security/advisories/new). For
changes to the project, follow the public [contribution
guide](https://github.com/viell-dev/slop-effect-schema-http/blob/main/CONTRIBUTING.md).

For confusing documentation, [open a documentation
issue](https://github.com/viell-dev/slop-effect-schema-http/issues/new?labels=Type%3A%20Documentation).
Link the page and section, say what you were trying to do, and describe what you expected to learn.

## Compatibility and scope

Your application needs the ESM package, a compatible Effect peer and an Effect HTTP client. Choose
the runtime that fits the application:

| Application environment | Supported setup                                               |
| ----------------------- | ------------------------------------------------------------- |
| Node.js application     | Node.js 24 or 26 on Windows or Linux                          |
| Browser application     | Chromium with Fetch, using your application's ESM build setup |
| Effect dependency       | `^4.0.7`, provided by your application                        |

JavaScript consumers need no TypeScript compiler. TypeScript consumers should enable `strict` and
use an ESM-compatible module setup. Browser applications do not need Playwright; it is a tool used
by this project's tests.

### Tested configurations

**Release 0.22.0.** Release qualification checks the exact release candidate on Node.js 24.22.2 and
the newest Node.js 26 on Windows and Linux, with Effect 4.0.7 and 4.2.0. It runs the library's
real-socket tests and installs the release tarball in isolated, strict TypeScript consumers using
6.0.3 and 7.0.2. The pinned hostile suite runs on Linux in four lanes covering Node source, Chromium
source, the installed package and the bundled Chromium app. Playwright 1.65.1 supplies Chromium for
the suite. These versions describe the release's evidence. Your application needs only the supported
setup above.

Effect's HTTP modules are marked unstable upstream and can change across minor versions. Review its
release notes and retain a known-good lockfile when upgrading, including any application-owned
client middleware. Report regressions with the exact dependency version.

A schema-backed input goes through Effect's schema once, with Effect's own reading, so the library
has no schema reading of its own that depends on the Effect version. What your Effect version does
with a schema is what the request sends. [Schema-backed input](./schema-input.md) states the rule,
and [Effect behaviour the library does not correct](#effect-behaviour-the-library-does-not-correct)
lists what to expect from it.

Other Node majors, macOS, Firefox, Safari, Deno, Bun and CommonJS are outside the qualification
scope. Browser support does not imply support for every bundler or browser configuration; provider
behavior and browser policy still apply.

The package declares `engines.node` as `>=24`. The open upper range is a compatibility choice, not a
claim that later Node majors are qualified. npm normally treats an incompatible engine range as
advisory, but [`engine-strict`](https://docs.npmjs.com/cli/v11/using-npm/config#engine-strict) can
refuse installation. Other package managers apply their own policies. This page identifies the
qualified environments; the manifest declares the package's accepted range.

## Supported behavior

Bodies are finite. Streaming bodies are deferred. The library does not provide a transport, server
generation, runtime, configuration system, or general cache. `Interaction` retains one success for
one interaction. Read [Design](./design.md) for the precise behavior and delegated policies.

### Paths and other requests passed on as written

The library passes the request you declared to the HTTP client you chose, and its promise stops
there. The client may rewrite or refuse it, and a server may read it differently. The library does
not promise that an unusual request works.

This covers paths, constructor query text, header names and declared headers, fragments, methods,
and bodies on GET and HEAD. Wherever these guides say something is "passed to the client as
written", they describe what the library hands over, not what reaches a server.

These are the paths a server received from Effect's Fetch client on Node.js. Chromium gave the same
result for each shape it was tested with:

| Path passed to the client | Path the server received | Tested in Chromium |
| ------------------------- | ------------------------ | ------------------ |
| `/a//b`                   | `/a//b`                  | Yes                |
| `//a`                     | `//a`                    | No                 |
| `/a/`                     | `/a/`                    | Yes                |
| `/a/./b`                  | `/a/b`                   | Yes                |
| `/a/../b`                 | `/b`                     | Yes                |
| `/a/%2e%2e/b`             | `/b`                     | Yes                |
| `/a/b/..`                 | `/a/`                    | No                 |

So Fetch keeps repeated and trailing slashes, and resolves dot segments, including encoded ones. A
server may then merge `//`, and another client can differ.

Fetch makes other choices of its own. It sends lowercase header names, does not send a fragment,
refuses a body on GET or HEAD, and refuses a method such as `TRACE`. Effect's Fetch client takes a
non-empty declared `Content-Length` off, so `fetch` sends the body's real length, and on Node.js an
empty one fails as a transport failure. A service that needs one of those needs a provider that can
send it.

A relative URL with no base depends on the platform. Node refuses it as an invalid URL, and a
browser resolves it against the page, so the request goes to the page's own server, with no error.

The library joins path text exactly, so a slash at a boundary is yours to get right. The Request
guide [recommends a convention](./modules/request.md#add-to-a-path): start each piece with `/`, do
not end one with `/`, and leave both off a base URL. A trailing slash is part of the address, so put
one a server wants on the last piece.

Encoding a path value does not make it safe, so [constrain a value from a
user](./modules/request.md#encoding-does-not-make-a-value-safe) in its schema.

### Slow or unusual responses

Unmatched responses are drained before `UnexpectedResponse` is returned. A server that never ends
that body can hold the attempt open; set a policy `attemptTimeout` or the caller's whole-operation
timeout when the service cannot guarantee completion.

Browser Fetch hides some cookies, headers and redirect metadata, and CORS can turn an answer into a
transport failure after the server has acted. Effect's default trace headers force a CORS preflight
on a cross-origin request, so a working server that does not allow them looks down; [turn them
off](./recipes.md#browser-requests-to-another-origin) or allow them on the server. Native middleware
can change URL and header representations. `Body.text` is lenient UTF-8 through Fetch-backed
providers. The relevant [browser](./design.md#in-a-browser),
[URL](./design.md#wire-representations-stay-distinct), and [body](./design.md#bodies) sections
explain the controls and limits.

Response metadata holds cookies as Effect's `Cookies`. With Effect 4.0.7 to 4.1.x it keeps the last
cookie of each name, so a response that sets two cookies of one name on different paths shows one,
and `headerLines` has every line only where a provider attaches them. Effect 4.2.0 keeps them all
([#356](https://github.com/viell-dev/slop-effect-schema-http/issues/356)).

### What a client does with a request

The library hands a request to the client and reads what the client gives back, and [its promise
stops there](#paths-and-other-requests-passed-on-as-written). These are things the clients do. This
project's integration tests measured them against servers that fail on purpose, on the [tested
configurations](#tested-configurations), and another client or version can differ.

#### One attempt can reach a server twice

`Policy.none` is one attempt by the library, not one send. When a reused connection ends with no
response, Chromium sends the request again by itself, a POST included, so one attempt can make two
commits. A CORS preflight is enough to leave such a connection open.

The library sees one attempt. If the second sending fails too, that is a transport failure. If it
gets an answer, that is a success, and the earlier commit also exists, with nothing to tell the
caller. Node's clients do not send a request again, so a POST lost on a connection already used
arrives once.

A key the server reads to recognize a repeat, such as an idempotency key, goes out with both
sendings, so the browser's second sending replays and there is one commit. A key written for each
attempt does this too, because the browser repeats the attempt it was given.

#### A body cut off after its headers

The same failure on the wire reaches the library differently, depending on when the client hands a
response over:

| Client                                                                                                                                               | What the library receives                          | `Policy.transient` |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------ |
| One that hands a response over at its headers: `fetch` in Node.js and in Chromium, and Effect's `NodeHttpClient` layers on `node:http` and on undici | `Response.DecodeError`, with the response's status | Not retried        |
| A client that reads the whole response before handing it over, such as a hand-written provider that buffers it                                       | A `TransportError`, with no response metadata      | Retried            |

These clients hand a response over at its headers, so the body fails later, as a body that does not
decode. It has the same error, reason and status as malformed JSON, so a `while` classifier has
nothing portable to tell them apart by.

So one cut POST can duplicate through one provider and not another. With retries on and no key, a
write the server committed before its answer was cut is repeated through the second kind of client
and not through the first. `Policy.transient` stays as it is, because it matches Effect's
classification. Where a repeat would matter, send a key or keep that write off retries.

#### A compressed body that stops early

A gzip body cut short is a success in Node.js `fetch` and in Chromium, holding the part that
arrived, because neither checks that the stream ended. Chromium also ignores a wrong CRC, which
Node.js `fetch` fails with `Response.DecodeError`. The library receives what the client gives it, so
`Body.text` and `Body.bytes` return the partial body. A format or schema that needs the whole body
refuses what no longer fits it.

#### A redirected response can stay open

Before Effect 4.1.3, after `HttpClient.followRedirects`, an attempt's scope does not release the
last hop's response, because of how Effect ties its abort signal to the first request
([#142](https://github.com/viell-dev/slop-effect-schema-http/issues/142)). A response nobody reads,
such as one a decoder refuses unread or `HttpClient.filterStatusOk` rejects, stays open until
garbage collection. A timeout or an interruption still ends it. This was reproduced with 4.1.2;
4.0.7 uses the same scoping code. Effect 4.1.3 fixes this by attaching every request sent during
execution to the scope, including each redirect hop. Upgrade Effect to 4.1.3 or later for that
cleanup guarantee; the library's peer floor remains 4.0.7.

## Effect behaviour the library does not correct

A path value, query, header group or body with a schema takes one whole value, in the schema's
application form or its wire form. The library tries the application form with the schema's
constructor, otherwise decodes the value as the wire form, then encodes it, each step once and with
`Request.ParseOptions`. It does not take the value apart. **The default options make a struct with
declared fields refuse a key it does not state**, where Effect's own default leaves the key out;
choose `{ onExcessProperty: "ignore" }` for Effect's behaviour. Everything else below is Effect's,
and the library sends what Effect writes. Where it looks like a defect in Effect, the entry links
the report.

### What you will likely meet

- **A key the schema does not state is refused.** Under `Schema.Struct({ title: Schema.String })`,
  `{ title: "a", extra: 1 }` fails with `Expected no excess property at ["extra"]`. Leave the key
  out, add it to the schema, or provide `Request.ParseOptions` with `{ onExcessProperty: "ignore" }`
  to leave it out silently, as Effect does by default.
- **`Schema.optional` given `undefined` writes JSON `null`.** Under
  `Schema.Struct({ name: Schema.optional(Schema.String) })`, `{ name: undefined }` sends
  `{"name":null}`, and in a partial update such as a PATCH a server can read `null` as clearing the
  field. Plain Effect writes the same. Leave the key out to send `{}`, and use `Schema.optionalKey`
  to have the schema refuse an explicit `undefined`. A query or header group leaves such a field
  out.
- **A union is written by the first member that takes the value.** For a union of a struct with an
  `id` and a struct with an `id` and a `note`, all text, the strict default makes the first member
  refuse `{ id: "1", note: "x" }`, so the second writes it. With `{ onExcessProperty: "ignore" }`,
  the first takes it and sends `{"id":"1"}`. Put the most specific member first, give the members a
  tag, or bind the member you mean.
- **A form schema leaves out numbers and booleans.** Under
  `Schema.fromURLSearchParams(Schema.Struct({ count: Schema.Number, name: Schema.String }))`,
  `{ count: 3, name: "a" }` sends `name=a`, with no error. `Schema.fromFormData` does the same. Give
  such fields a text codec, such as `Schema.NumberFromString`, which sends `count=3&name=a`.
- **Text that is already encoded is encoded again when both forms are text.** Under
  `Schema.StringFromBase64`, `"aGk="` fits the application form, so it is sent as `"YUdrPQ=="`. Pass
  the application form, here `"hi"`; [When both sides share a
  type](./modules/request.md#when-both-sides-share-a-type) shows one.

### Every documented case

In practice:

- Give plain data, whole, in one form, and leave out keys the schema does not state.
- Order an untagged union's members from the most specific to the least, or give them a tag.
- Encode form fields that are neither text nor files to text in the schema.
- Give a struct plain data, not a `Date`, `Map`, prepared form or other built-in, and never a value
  that refers back to itself.
- Use a schema that states what to refuse, such as `Schema.Finite` for JSON numbers that must be
  finite, or `Schema.Unknown` for a field that must already hold JSON data.

The entries below give the details. Each case has its issue, which records the reproduction and what
was decided; the [dependency
overview](https://github.com/viell-dev/slop-effect-schema-http/issues/41) indexes the upstream
reports.

::: details Each case

- **A value that fits neither form** fails with reasons labelled by form, with the application form
  first. A shared message appears once without a label.
- **Forms are not mixed field by field.** A value with one field in each form fits neither form and
  is refused, or is sent as Effect writes that object, such as `{}` or a native `Option`'s own JSON
  ([#377](https://github.com/viell-dev/slop-effect-schema-http/issues/377),
  [#383](https://github.com/viell-dev/slop-effect-schema-http/issues/383)).
- **Effect's default options can read a value as the wrong form.** With
  `onExcessProperty: "ignore"`, a wire-form value fits an application form whose fields are all
  optional, and is sent as `{}` or an empty query; an invalid application value can decode as a wire
  form that has none of its keys
  ([#313](https://github.com/viell-dev/slop-effect-schema-http/issues/313),
  [#381](https://github.com/viell-dev/slop-effect-schema-http/issues/381)). This is why the default
  is strict.
- **An untagged union, or one whose members share a tag, keeps the first member that fits.** With
  Effect's default options, fields only a later member states are left out. The strict default keeps
  them, because the narrower member then refuses the extra key
  ([#312](https://github.com/viell-dev/slop-effect-schema-http/issues/312),
  [#334](https://github.com/viell-dev/slop-effect-schema-http/issues/334),
  [#411](https://github.com/viell-dev/slop-effect-schema-http/issues/411)). Strictness can also move
  a value to a later member that takes anything, as `Schema.Void` does, which sends `null` instead
  of refusing ([#341](https://github.com/viell-dev/slop-effect-schema-http/issues/341),
  [#392](https://github.com/viell-dev/slop-effect-schema-http/issues/392)).
- **A union's error names the members of the value's runtime type.** For a numeric string under
  `Schema.toCodecJson(Schema.Number)`, the message lists only the string literals
  ([Effect#11338](https://github.com/Effect-TS/effect/issues/11338),
  [#156](https://github.com/viell-dev/slop-effect-schema-http/issues/156)). The path is right; read
  the schema at that path for what it accepts.
- **Strictness applies to encoding too.** An encoder that writes a key its wire side does not state
  is refused, and the refusal covers the whole value
  ([#378](https://github.com/viell-dev/slop-effect-schema-http/issues/378),
  [#416](https://github.com/viell-dev/slop-effect-schema-http/issues/416)). An instance's own fields
  count as keys, so a `Schema.Class` with a field initializer its schema does not declare, such as
  `readonly kind = "ticket"`, is refused whenever it is encoded, even an instance the class built
  itself ([Effect#11348](https://github.com/Effect-TS/effect/issues/11348)). Make such a value a
  getter or a method.
- **A struct reads an object only by the properties it states.** Effect reads each field of a struct
  as a property, own or inherited; from Effect 4.1.3, a field named after an `Object.prototype`
  member, such as `toString`, must be the object's own, as `__proto__` already had to be.
  Excess-property checking looks only at enumerable own keys. A `Date`, `Map`, `FormData`,
  `Response`, `Error` or other built-in keeps its content in internal slots, so where a struct, a
  `Schema.Class` or a record reads it, it is sent as the fields the schema states. That is `{}`, an
  empty query or an empty form when they are all optional, or the constructor's defaults, such as a
  `TaggedStruct`'s tag. A field the built-in does have is read too: a `URLSearchParams` or a `Map`
  with one entry, read by `Struct({ size: optionalKey(Number) })`, is sent as `{ size: 1 }`, and the
  same struct with `String` refuses it at `["size"]`. A `URLSearchParams`, `Headers` or `Map` given
  as a whole query or header group to a struct that states fields sends only those fields, with no
  error. A native `Option` is read the same way: a `None` has no own fields, so where the wire side
  reads a struct whose fields are all optional it is sent as `{}`, even under the strict default,
  while the strict default refuses a `Some`, whose `value` the struct does not state. Besides a
  stated field that is missing or that the schema rejects, the strict default refuses a built-in
  only when it has enumerable own keys the schema does not state
  ([#330](https://github.com/viell-dev/slop-effect-schema-http/issues/330),
  [#337](https://github.com/viell-dev/slop-effect-schema-http/issues/337),
  [#360](https://github.com/viell-dev/slop-effect-schema-http/issues/360),
  [#375](https://github.com/viell-dev/slop-effect-schema-http/issues/375),
  [#399](https://github.com/viell-dev/slop-effect-schema-http/issues/399),
  [#406](https://github.com/viell-dev/slop-effect-schema-http/issues/406)).
- **`Schema.Struct({})` takes any object**, even under the strict default, and keeps it as it is. A
  prepared `FormData` or `URLSearchParams` given to `Schema.fromFormData(Schema.Struct({}))` or
  `Schema.fromURLSearchParams(Schema.Struct({}))` is therefore read as the application form and
  written again from its own fields, which it does not have, so the form goes out empty. Pass plain
  data to such a schema, or a prepared form to `Body.formData` or `Body.urlEncoded` directly. As a
  whole query or header group, `Schema.Struct({})` keeps a `URLSearchParams`, `Headers` or `Map`,
  and the group writer sends its entries.
- **A form link leaves out what it cannot write.** `Schema.fromFormData` writes text, files and
  blobs, and `Schema.fromURLSearchParams` only text. Effect's flattener reads an encoded object with
  `Object.entries`, and writes no entries for an encoded value that is not an object. It writes each
  such value at its bracket path, such as `items[0][name]`, and a list in a field whose items are
  all such values as repeated names. It follows any other list by position and any other object by
  its enumerable string-keyed fields, so a `Date` or a `Redacted` usually writes nothing. Everything
  else, such as a number, a boolean or `null`, is left out with no error. Effect documents the
  flattener as lossy. Give such fields a text codec, such as `Schema.NumberFromString`.
  `Schema.toCodecStringTree` adds one to each field whose type has a text encoding, in a form
  without files. It leaves a field such as `Schema.Any` as it is, and writes a `Schema.File` as text
  entries ([Effect#11351](https://github.com/Effect-TS/effect/issues/11351)). A value that leads
  back to itself along the paths the flattener follows, or a getter it reads that throws, stops the
  encoding when the inner schema hands that part on as it is, as `Schema.Struct({})`,
  `Schema.ObjectKeyword` and a record of `Schema.Any` do. From Effect 4.2.2 the encoding fails with a
  `SchemaError`, which names the path of a circular reference. Before 4.2.2 it dies, a defect rather
  than a failure, with a `RangeError` for the circular reference and with the thrown error for the
  getter ([Effect#11349](https://github.com/Effect-TS/effect/issues/11349)). A schema that refuses the
  field, such as one that states it as text, fails first.
- **A wire side that takes anything decodes what the application form refuses.** Under `Schema.Any`
  on the wire side, a value the constructor refuses is decoded and sent as the decoder makes it,
  such as `null` ([#398](https://github.com/viell-dev/slop-effect-schema-http/issues/398)). Give the
  wire side a schema that checks what the server needs.
- **Inside an `Option`, the constructor builds no class and fills no default.** Plain data for a
  `Schema.Class` in a `Some` is refused; pass the instance or the wire form
  ([Effect#11342](https://github.com/Effect-TS/effect/issues/11342),
  [#412](https://github.com/viell-dev/slop-effect-schema-http/issues/412)).
- **A missing key and a key set to `undefined` differ.** `Schema.optionalKey` refuses an explicit
  `undefined`, and in a `oneOf` union `Some({})` can be ambiguous where `Some({ limit: undefined })`
  is not ([#340](https://github.com/viell-dev/slop-effect-schema-http/issues/340)). A query or
  header group the input leaves out is read as `{}`; an explicit `undefined` goes to the schema.
- **A `Schema.Error` class sends its declared `name` and `stack`.** A class that declares them as
  fields sends the instance's own values, including a stack trace with local file paths. Declare
  only the fields the server should receive, or use `Schema.Class`
  ([#388](https://github.com/viell-dev/slop-effect-schema-http/issues/388)).
- **JSON bodies follow `JSON.stringify`.** `Body.json` passes input directly to Effect's JSON
  writer. `Body.jsonSchema` passes the canonical JSON codec's output to that same writer. Where a
  schema hands on a value, as `Schema.Any` does, `NaN` becomes `null`, a `Map` becomes `{}`, and a
  function is left out. A function or symbol as the whole value leaves the body empty, still
  marked `application/json`. A `bigint` or a serialization exception fails with `HttpBodyError`.
- **Direct form writers follow Effect.** `Body.urlEncoded` writes `null` as text and skips
  `undefined` record fields. If Effect's synchronous writer throws on malformed input, the
  encoding dies. `Body.formData` passes the value to the provider, which chooses how to handle
  it. Give it a prepared `FormData` or use `Schema.fromFormData` to build one.
- **`1` and `"1"` name one JavaScript property.** From Effect 4.2.2, `Schema.Record` and
  `Schema.StructWithRest` throw when the schema they build declares both. Before 4.2.2 they accept
  it: under `Schema.StructWithRest`, the declaration that comes last decides how the value is read,
  and no value encodes ([Effect#11346](https://github.com/Effect-TS/effect/issues/11346)). Declare
  each property once.
- **Under `Schema.encodeKeys`, a field's decoding failure names the decoded key**, such as
  `Expected a finite number at ["limit"]` for a value given as `page_size`
  ([Effect#11343](https://github.com/Effect-TS/effect/issues/11343)).
- **Deep or recursive values cost what Effect's reading costs.** A recursive struct renamed with
  `Schema.encodeKeys` takes time quadratic in its depth
  ([Effect#11341](https://github.com/Effect-TS/effect/issues/11341),
  [#366](https://github.com/viell-dev/slop-effect-schema-http/issues/366)). With Effect's default
  options, a recursive `oneOf` union with overlapping members takes time exponential in its depth
  ([#370](https://github.com/viell-dev/slop-effect-schema-http/issues/370)). A value nested more
  than about a thousand levels can overflow the stack, which is a defect rather than a
  `SchemaError`, and the strict default reaches that point sooner
  ([#371](https://github.com/viell-dev/slop-effect-schema-http/issues/371)). Bound the depth of
  recursive input, and give a recursive union a tag.

:::
