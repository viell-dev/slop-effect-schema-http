# Body

`Body` reads and writes finite HTTP bodies. An **encoder** turns an application value into an
outgoing body. A **decoder** reads an incoming body into an application value. A **codec** combines
both directions. Use encoders with [Request](./request.md) and decoders with
[Response](./response.md).

## Start with JSON and a schema

`Body.jsonSchema` checks values against an Effect schema in both directions:

<<< ../../examples/modules/body.ts#imports

<<< ../../examples/modules/body.ts#json

Pass the request and response to `Operation.make` to execute them. Invalid request input fails
before dispatch. Invalid response data fails during decoding and is returned by the operation as
`Response.DecodeError`.

## Choose a representation

Use the codec that matches what the service sends or accepts:

| Codec                     | Application value                | Media type                          |
| ------------------------- | -------------------------------- | ----------------------------------- |
| `Body.jsonSchema(schema)` | Either form of the schema, whole | `application/json`                  |
| `Body.json`               | `unknown`; no schema validation  | `application/json`                  |
| `Body.text`               | `string`                         | `text/plain`                        |
| `Body.bytes`              | `Uint8Array`                     | `application/octet-stream`          |
| `Body.formData`           | Web `FormData`                   | `multipart/form-data`               |
| `Body.urlEncoded`         | Effect `UrlParams`, or a record  | `application/x-www-form-urlencoded` |
| `Body.empty`              | `void`                           | None                                |

Each codec takes a schema through `Body.encodeSchema` and `Body.schema`; [Add a schema to
text](#add-a-schema-to-text) and [Add a schema to a form](#add-a-schema-to-a-form) show how.

`Body.urlEncoded` writes `UrlParams` from `effect/http`, a record of fields, field pairs or
`URLSearchParams`, and reads `UrlParams`. `Body.empty` sends no body and discards incoming bytes. It
is useful for responses whose body your application does not need, such as a successful deletion.

## Validate and transform another representation

### Add a schema to text

A service may return a number as plain text. Add a schema in the direction you need:

<<< ../../examples/modules/body.ts#text-schema

`Body.schema` validates and transforms the decoded value. `Body.encodeSchema` validates and encodes
application input before passing it to the underlying encoder. Each returns only that direction;
adding a decoding transform does not invent an inverse encoder.

A schema-backed body takes [one whole value, in either form of its
schema](./request.md#a-schema-has-two-sides), and the underlying encoder receives what the schema
writes. A plain object works for a `Schema.Class`, including one nested in a struct, and in the
application form a field with a constructor default can be left out. An existing instance works as
it is, and decoding still returns an instance. With `Body.jsonSchema`, the wire form is the schema's
own encoded type: a `Schema.Date` field takes a `Date`, not the ISO text the JSON carries. [Under a
union](./request.md#under-a-union), Effect chooses the member.

A `Schema.Error` or `Schema.TaggedError` class sends its declared fields as the instance holds them.
One that declares `name` or `stack` therefore sends the class name and a stack trace with local file
paths, even when the caller gave neither. Declare only the fields the server should receive, or use
`Schema.Class` ([Limits](../limits.md#effect-behaviour-the-library-does-not-correct)).

`Body.jsonSchema` encodes with the schema's canonical JSON codec (`Schema.toCodecJson`) and writes
the result with Effect's `HttpBody.json`, as Effect's own `HttpBody.jsonSchema` does. Use the
text/bytes combinators when your service needs another representation. Effect's [Schema
guide](https://effect.website/docs/v4/schema/introduction) explains application and encoded types.

### Add a schema to a form

A form body takes a schema through `Body.encodeSchema` too. For a URL-encoded form, put the schema
in front of `Body.urlEncoded`:

<<< ../../examples/modules/body.ts#url-encoded

`Body.urlEncoded` writes text, numbers, bigints and booleans, or redacted ones, as their text, and
leaves out a field whose value is `undefined`. A list of those writes repeated names and a nested
record bracket names, as `UrlParams.fromInput` reads them. A value that reading would drop or write
as something else, such as `null`, a `Date` or a list of records, and a malformed pair fail with
`HttpBodyError` naming the field. This route suits a schema whose fields are not all text.

For a multipart form, put Effect's form link in front of `Body.formData`, as
`Body.formData.pipe(Body.encodeSchema(Schema.fromFormData(fields)))` does. Effect's links write what
the inner schema encodes, with bracket names for nested values, such as `nested[x]` or
`items[0][name]`, and repeated names for a field that holds a list of text. An empty list or record
writes no entries. A form link's wire form is the prepared `FormData` or `URLSearchParams` itself,
so give the inner schema's application value or a prepared form, not a record of its encoded fields.
A prepared form is read as the application value when the inner schema takes it as one, as a struct
whose fields are all optional can, and then sends what that struct writes, often an empty form
([Limits](../limits.md#effect-behaviour-the-library-does-not-correct)).

::: warning A form link leaves out what it cannot write
`Schema.fromFormData` writes text, files and blobs. `Schema.fromURLSearchParams` writes only text,
so it leaves out a file too. A number, a boolean or `null` is left out with no error, and another
object is written only by its enumerable string-keyed fields, so a `Date` or a `Redacted` usually
writes nothing. A value that leads back to itself through those fields, or a getter among them that
throws, makes the encoding die when the schema passes it on as it is, as `Schema.Any` does.
[Limits](../limits.md#effect-behaviour-the-library-does-not-correct) describes Effect's flattener in
full. Give each field that is not text a text codec in the schema, such as
`Schema.NumberFromString`.

`Schema.toCodecStringTree(fields)` adds one to every field whose type has a text encoding, such as
`Schema.Number` or `Schema.Boolean`, which suits a form without files. It leaves a field such as
`Schema.Any` as it is, so a number there is still left out. It writes a `Schema.File` as text
entries that cannot be read back from a real file part
([Effect#11351](https://github.com/Effect-TS/effect/issues/11351)), and fails when the schema is
built for a declaration such as `Schema.instanceOf(File)`. A URL-encoded form can instead use
`Body.urlEncoded` with the schema, as above.
:::

A prepared `FormData` can go directly to `Body.formData`, including one from another realm or
implementation, such as the `undici` package used with its own `fetch`. A value that does not look
like a form fails with `HttpBodyError`.

### Map decoded values

Use `Body.map` for a pure transformation:

<<< ../../examples/modules/body.ts#map

Use `Body.mapEffect` when the transformation can fail or requires a service. Its function returns an
Effect, so a generator works there, here through `Effect.fn`:

<<< ../../examples/modules/body.ts#map-effect

Decoder errors and required services remain in the resulting types. In an operation, a failure here
is part of decoding, so it arrives as `Response.DecodeError` with this error as its cause. Both
transformations preserve the decoder's media type, which contributes to the operation's automatic
`Accept` header.

## Advanced codecs and body behavior

### Custom encoders and decoders

`Body.encoder(encode)` takes a function returning an `Effect` of Effect's `HttpBody`.
`Body.decoder(decode, mediaType?)` takes a function that reads an Effect `HttpClientResponse` and
returns an `Effect` of the decoded value. `Body.make({ encode, decode, mediaType })` combines both
directions. These are the extension points for service-specific formats.

Return decoding failures through the Effect error channel so the operation can wrap them in
`Response.DecodeError`. A thrown exception is an Effect defect. Read the finite body within the
decoder; the operation releases the attempt's resources before returning its result.
[Recipes](../recipes.md#a-list-with-a-count-header-and-an-empty-response) show decoders that read a
header as well as the body.

### Body metadata

The encoder supplies outgoing `Content-Type` and `Content-Length`. Multipart form data delegates
both to the HTTP transport, which supplies the boundary. A request's own declaration wins over these
automatic values, and `Request.removeHeader` stops them; see [declared
headers](./request.md#a-request-s-own-headers-win).

Neither changes the bytes a codec produced. A declared `Content-Type` on multipart form data
replaces the transport's, and without the boundary the body cannot be read. A declared
`Content-Length` that disagrees with the body is [passed to the client as
written](../limits.md#paths-and-other-requests-passed-on-as-written). Effect's Fetch client takes a
non-empty one off, so `fetch` sends the body's real length. A client that does send it can fail or
stall on it, so a request that depends on one needs a provider that can send it and a
[timeout](./policy.md#bound-execution-time).

A decoder's `mediaType` contributes to `Accept`; it does not itself check the response's
`Content-Type`. If that header determines how to read the answer, select a decoder with
[`Response.when`](./response.md#select-by-headers-or-other-metadata).

### Optional fields and numbers

Under `Body.jsonSchema`, the schema writes each field before the [JSON
writer](#text-json-and-finite-body-limits) sees it, so the field's schema decides what an absent or
non-finite value becomes. Given `{ note: undefined }`:

| Field schema                        | JSON body                     | Query or header               |
| ----------------------------------- | ----------------------------- | ----------------------------- |
| `Schema.optional(Schema.String)`    | `{"note":null}`               | Left out                      |
| `Schema.optionalKey(Schema.String)` | `Expected string at ["note"]` | `Expected string at ["note"]` |
| `Schema.UndefinedOr(Schema.String)` | `{"note":null}`               | Left out                      |
| `Schema.Any`, or `Body.json`        | `{}`                          | Left out                      |

To leave a field out of the JSON, leave out its key: under `Schema.optional` or
`Schema.optionalKey`, `{}` sends `{}`. `Schema.NullOr(Schema.String)` given `null` writes
`{"note":null}`.

`Schema.Number` accepts `NaN`, `Infinity` and `-Infinity`, and its JSON codec writes them as text,
so `{ v: NaN }` sends `{"v":"NaN"}` and a query sends `?v=NaN`. When such a value must not be sent,
use `Schema.Finite`, which refuses it with `Expected a finite number`, or a check such as
`Schema.Int`. A number a schema passes on as a number, as a `Schema.Any` field does, reaches
`JSON.stringify`, which writes `NaN` as `null`. `Body.json` refuses it instead.

### Free-form metadata fields

A field that holds whatever the application puts there, such as metadata, needs an open schema. The
choice decides what is converted and how a refusal reads:

<<< ../../examples/modules/body.ts#free-form

| Value given as the field            | `Schema.Any`                               | `Body.json`                                 | `Schema.Unknown`                   | `Schema.Record(String, Unknown)`               |
| ----------------------------------- | ------------------------------------------ | ------------------------------------------- | ---------------------------------- | ---------------------------------------------- |
| JSON values                         | Written                                    | Written                                     | Written                            | Written                                        |
| A `Date`                            | ISO text, through its `toJSON`             | ISO text, through its `toJSON`              | `Expected JSON value` at the field | `{}`                                           |
| A class instance with fields        | Its fields                                 | Its fields                                  | `Expected JSON value` at the field | Its fields                                     |
| `Option.some(1)`                    | `{"_id":"Option","_tag":"Some","value":1}` | `{"_id":"Option","_tag":"Some","value":1}`  | `Expected JSON value` at the field | `{"value":1}`: its own fields, without the tag |
| An object with an `undefined` field | That field left out                        | That field left out                         | `Expected JSON value` at the field | `Expected JSON value` at the record's field    |
| `NaN`                               | `null`                                     | `HttpBodyError` at its position             | `Expected JSON value` at the field | `Expected object` at the field                 |
| A bigint                            | `HttpBodyError`                            | `HttpBodyError` at its position             | `Expected JSON value` at the field | `Expected object` at the field                 |
| A `Map` or a `Set`                  | `{}`                                       | `HttpBodyError`: `cannot encode Map`        | `Expected JSON value` at the field | `{}`                                           |
| A `Uint8Array`                      | Its positions, as `{"0":1}`                | `HttpBodyError`: `cannot encode Uint8Array` | `Expected JSON value` at the field | Its positions, as `{"0":1}`                    |
| An object holding a function        | The function left out                      | `HttpBodyError` at its position             | `Expected JSON value` at the field | `Expected JSON value` at the record's field    |

The `Schema.Any` and `Schema.Unknown` columns hold at any depth. Inside a record, each value is read
as `Schema.Unknown` reads it, so a `Date`, a `Map` or anything else that is not JSON fails there
with `Expected JSON value` at the record's field.

The `Body.json` column holds for `Body.json` alone and for a `Schema.Any` field under
`Body.json.pipe(Body.encodeSchema(schema))`.

`Body.jsonSchema` writes with `JSON.stringify`, so a `Schema.Any` field converts values through
their `toJSON`, such as a `Date` or an `Option`, and silently converts or leaves out what JSON
cannot hold: `NaN` becomes `null`, a `Map` becomes `{}` and a function is left out. A bigint fails
with Effect's `HttpBodyError`, whose message is empty and whose `cause` holds the `TypeError`. To
refuse such values instead, write the body with `Body.json` and `Body.encodeSchema`: its writer
refuses them with `HttpBodyError` at their exact position, such as `$["meta"]["tags"]`. Use
`Schema.Unknown` when the value must already be JSON: it refuses anything else with a `SchemaError`
that names the field holding the open value, not the position inside it. A string-keyed record keeps
an object's own fields, so it drops what is not in them, such as an `Option`'s tag or a `Map`'s
entries.

### Text, JSON, and finite-body limits

Fetch-backed `Body.text` decoding is lenient UTF-8: malformed bytes become replacement characters,
and charset parameters do not select another encoding. Use `Body.bytes` with an appropriate decoder
for strict or non-UTF-8 data.

`Body.json` and encoders composed from it, such as `Body.json.pipe(Body.encodeSchema(schema))`, use
the library's JSON writer. `Body.jsonSchema` does not: it writes with Effect's `HttpBody.json`,
which is `JSON.stringify`, so the checks below do not apply to it. The library's writer honours
`toJSON` and checks what that conversion returns. Before anything is sent, it refuses with
`HttpBodyError` naming the position:

- non-finite numbers, bigints, functions and symbols;
- `undefined` in an array, including a hole and a `toJSON` that returns `undefined`;
- defined enumerable symbol fields, and an array's own fields beside its positions;
- objects whose content is not in their own fields, such as a `Map`, a `Set`, binary data, a
  `RegExp`, an `Error`, `URLSearchParams`, `FormData`, `Headers`, a `Blob` or a boxed symbol.

Under `Body.jsonSchema`, the schema's JSON codec converts first: `Schema.Number` writes `NaN` as the
text `"NaN"`, as [Optional fields and numbers](#optional-fields-and-numbers) shows.

Plain objects, class instances and `Schema.Class` values write their fields, and values such as
`Option`, `Chunk` and `DateTime` write what their `toJSON` returns. So does a `Redacted`, whose
`toJSON` returns `"<redacted>"` rather than its value. Under `Body.jsonSchema`, a `Schema.Redacted`
field writes the value itself. An invalid `Date` writes `null`, which is its own `toJSON` result.
Both writers leave out an object field whose value is `undefined`, so under `Body.json` or a
`Schema.Any` field `{ a: undefined }` becomes `{}`; a schema field can write `null` before the
writer sees it. Both encode top-level `undefined` as an empty outgoing body. Under `Body.json`, an
exception thrown by a getter, a proxy or `toJSON` is a defect. Under `Body.jsonSchema`, one thrown
while `JSON.stringify` writes is an `HttpBodyError`, and one thrown while the schema reads the value
is a defect.

Under `Body.jsonSchema`, an open schema that reads an object by its own fields, as
`Schema.ObjectKeyword` and a string-keyed record do, writes a built-in whose content is not in its
own fields, such as a `Map`, a `Set` or a `Date`, as `{}`. A typed array's elements are its own
fields, so such a schema writes `new Uint8Array([1])` as `{"0":1}`. The library's writer adds no
nesting limit of its own. Nesting deeper than the engine's own `JSON.stringify` allows fails with
`HttpBodyError` under either writer. That limit depends on the engine and its stack: Node 24 on
Windows stops at about 4,700 levels, while Node 26 on Linux writes over a million. A recursive
schema can overflow the stack sooner while Effect reads the value, which is a defect; see
[Limits](../limits.md#effect-behaviour-the-library-does-not-correct). An empty incoming body is a
decoding error. Choose `Body.jsonSchema` to validate the application shape, or `Body.empty` for a
response with no useful body.

`Body.text`, `Body.bytes` and `Body.empty` also fail with `HttpBodyError` when JavaScript or a
schema such as `Schema.Any` passes them a value that is not a string, not a `Uint8Array`, or any
value at all, instead of converting or dropping it.

Bodies are finite; streaming is outside the supported API. Even discarding an unmatched body can
wait forever if the server never ends it. Set a [timeout](./policy.md#bound-execution-time) when
completion is not guaranteed. See the [body contract](../design.md#bodies) and [source
signatures](https://github.com/viell-dev/slop-effect-schema-http/blob/0.21.0/src/http/Body.ts) for
precise behavior and generic types.
