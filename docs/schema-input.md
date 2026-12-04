# Schema-backed input

Use this reference when a path value, query, header group or body has a schema. For the ordinary
binding syntax, start with [Request](./modules/request.md#bind-application-input) or
[Body](./modules/body.md). [Schema-backed groups](./schema-groups.md) covers how a group's schema
relates to raw declarations.

A schema-backed input is one whole value, in the schema's application form or its wire form. The
library passes it through the schema once and sends what the schema writes. It does not take the
value apart. Effect's parse options are yours to choose, and strict by default. Anything else is
Effect's behaviour, which [Limits](./limits.md#effect-behaviour-the-library-does-not-correct) lists
where it surprises.

## Choose an input form

| You have                       | What to supply                                     | Note                                                                      |
| ------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------- |
| Application values             | The constructor's input, whole                     | A plain object can construct a class; constructor defaults fill omissions |
| A complete wire value          | The schema's encoded type, whole                   | Decoded, then encoded again, so its spelling can change                   |
| Fields in different forms      | Convert the value to one form first                | A mixed value fits neither form                                           |
| Keys the schema does not state | Leave them out, or choose Effect's default options | A struct refuses them under the [strict default](#parse-options)          |

For example, a finite-number query takes a number or its encoded text, but not both in one value:

<<< ../examples/modules/request.ts#imports

<<< ../examples/modules/request.ts#two-sides

## How a value is read

The application form is what the schema's constructor takes, `S["~type.make.in"]` in Effect's types.
The wire form is the schema's encoded type, `S["Encoded"]`. With `Body.jsonSchema`, that is the
given schema's encoded type, not the JSON text: a `Schema.Date` field takes a `Date`, and the JSON
carries ISO text. `Request.Input<S>` is the union of the two forms, each whole, or one of them when
they are the same type.

The types follow Effect's constructor, whose struct input keeps a branded field's brand. At run time
a plain object is accepted for a branded field, as `makeEffect` accepts it. In TypeScript, beside a
field whose two forms differ, give the branded value from the brand's `make`. For a struct of a
branded `id` and `age: Schema.FiniteFromString`, that is `{ id: Id.make("alice"), age: 20 }`, or the
whole wire form, `{ id: "alice", age: "20" }`; the plain `{ id: "alice", age: 20 }` fits neither
typed form, in plain Effect too.

```text
application value --> constructor --> encode --> wire
wire value ---------> decode -------> encode --> wire
```

1. The value is read as the application form, with the schema's `makeEffect` and the parse options.
2. If that fails, it is decoded as the wire form, with `Schema.decodeUnknownEffect` and the same
   options.
3. The value either reading produced is encoded with `Schema.encodeEffect`, and the request carries
   the result. A failure here is reported as it is; no other reading is tried.

When both forms fit, the application form wins, so a text-to-text schema encodes already encoded
text again; [When both sides share a type](./modules/request.md#when-both-sides-share-a-type) shows
one. When neither fits, the `SchemaError` labels the reasons by form, with `Application form:` first
and `Wire form:` second. Each reason keeps its own path. When both forms give the same message, it
appears once without a label, and the error keeps the application form's issue.

Each step is Effect's own, and tests compare every group and body binding with the same calls made
directly. The library adds checks only around the schema: [a group's shape](./schema-groups.md), and
the writers that turn the encoded value into a URL, header lines or a body.

## Parse options

`Request.ParseOptions` holds the Effect parse options for every schema-backed input. The library
passes `{ onExcessProperty: "error" }` by default. For a struct with declared fields, that makes
Effect refuse a key the struct does not state, where Effect's own default leaves the key out. It is
not a check of every key: `Schema.Struct({})` takes any object, and a union can pass a value its
struct members refuse to a member that takes anything, such as `Schema.Void`;
[Limits](./limits.md#effect-behaviour-the-library-does-not-correct) gives both. Provide other
options around the compilation or the execution:

<<< ../examples/schema-input.ts#parse-options

Options that leave out `onExcessProperty` stay strict, so `{ errors: "all" }` lists every issue and
still refuses an unstated key. Choose `{ onExcessProperty: "ignore" }` for Effect's own reading. The
options apply to reading and encoding request input. They do not change how a response is decoded.

Strictness applies to encoding too: an encoder that writes a key its wire side does not state is
refused. Under the strict default, a union member that does not state one of the caller's keys
refuses the value, so a later member can take it; see [Unions](#unions).

## What will be sent

These schemas show the common cases:

<<< ../examples/schema-input.ts#what-is-sent

Each row gives a value, the schema it meets, and what the request carries or which error prepares
instead. A `SchemaError`, `HttpBodyError` or `Request.InvalidRequest` fails before dispatch.
[Limits](./limits.md#read-a-refusal-message) explains each message and what to change.

| The caller gives                                       | Under                                  | Result                                                                                           |
| ------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `{ limit: 5, count: 3 }`, the application form         | `Page`                                 | `{"page_size":"5","count":"3"}`                                                                  |
| `{ page_size: "5", count: "3" }`, the wire form        | `Page`                                 | The same                                                                                         |
| `{ limit: 5, count: "3" }`, the forms mixed            | `Page`                                 | Application: `Expected number at ["count"]`. Wire: excess key `["limit"]`.                       |
| `{ limit: 5, page_size: "5", count: 3 }`, both names   | `Page`                                 | `Expected no excess property` at `["page_size"]` (application) and `["limit"]` (wire).           |
| `{ page_size: "many", count: "3" }`                    | `Page`                                 | Application: excess key `["page_size"]`. Wire: `Expected a finite number at ["limit"]`.          |
| `{ ids: [5, "6"] }`, list items in different forms     | `Ids`                                  | Application: `Expected number at ["ids"][1]`. Wire: `Expected string at ["ids"][0]`.             |
| `{ _tag: "Comment", text: "x", due: "d" }`             | `Union([Comment, Reschedule])`         | `Expected no excess property at ["due"]`; with `"ignore"`, `{"_tag":"Comment","text":"x"}`       |
| `{ title: "a", extra: 1 }`                             | `Struct({ title: String })`            | `Expected no excess property at ["extra"]`; with `"ignore"`, `{"title":"a"}`                     |
| `{ note: undefined }`                                  | `Schema.optional(String)`              | JSON `{"note":null}`; a query or header leaves the field out                                     |
|                                                        | `Schema.optionalKey(String)`           | `Expected string at ["note"]`                                                                    |
|                                                        | `Schema.UndefinedOr(String)`           | JSON `{"note":null}`                                                                             |
|                                                        | `Schema.Any`, or `Body.json`           | `{}`                                                                                             |
| `{ note: NaN }`                                        | `Schema.Number`                        | JSON `{"note":"NaN"}`; a query `?note=NaN`                                                       |
|                                                        | `Schema.Finite`                        | `Expected a finite number at ["note"]`                                                           |
|                                                        | `Schema.Any`                           | `{"note":null}`, as `JSON.stringify` writes it                                                   |
| `{ note: new Map([["a", 1]]) }`                        | `Schema.Any`, or a string-keyed record | `{"note":{}}`                                                                                    |
|                                                        | `Schema.Unknown`                       | `Expected JSON value at ["note"]`                                                                |
| `{ note: new Point() }`, a class instance with a field | `Schema.Any`                           | `{"note":{"x":1}}`                                                                               |
|                                                        | `Schema.Unknown`                       | `Expected JSON value at ["note"]`                                                                |
| `{ note: { x: 1 } }` in a query                        | `Schema.Any`                           | `InvalidRequest`: `The query field "note" must encode a scalar value or a list of scalar values` |
| `{ "x-count": 5 }` in headers                          | `Schema.Any`                           | `InvalidRequest`: `The header field "x-count" must have a string value`                          |
| `{ ack: 5 }`, or any other value                       | `Struct({ ack: Schema.Void })`         | `{"ack":null}`                                                                                   |
| `{ a: "x", b: 1 }`                                     | `Union([Struct({ a: String }), Void])` | `null`: the struct refuses `b`, and `Schema.Void` takes the value                                |

TypeScript catches some of these first, because `Request.Input` is either form whole, but not all of
them. For `Page`, `{ limit: 5, count: "3" }`, with its fields split between the forms, is a compile
error. `{ limit: 5, page_size: "5", count: 3 }`, with a field under both its names, compiles, and so
does `change`, a value held in a variable that no member takes whole. Preparation checks every value
against the schema with the request's parse options, so rely on its refusal rather than the
compiler. The [Body guide](./modules/body.md#optional-fields-and-numbers) explains optional fields
and numbers.

## Constructor defaults {#constructor-default-validation}

A constructor default fills a field the application form leaves out. It does not apply to a
wire-form value, which is decoded instead: under a struct whose `n` has a constructor default,
`{ a: 1 }` sends `{"a":"1","n":"7"}`, while `{ a: "1" }` fails with `Missing key at ["n"]` as the
wire form. Use a decoding default, such as `Schema.withDecodingDefault`, for that side, and keep the
constructor default beside it when callers use both forms.

Which value wins is Effect's constructor behaviour. A field left out, or given as `undefined`, gets
the default, and a defined value replaces it. So `{ a: 1, n: undefined }` sends `{"a":"1","n":"7"}`,
as the schema's `makeEffect` builds it, and `{ a: 1, n: 3 }` sends `"3"`. With
`exactOptionalPropertyTypes`, TypeScript refuses the explicit `undefined`.

## Unions

<a id="preservation-and-selection"></a>
<a id="a-union-keeps-what-the-caller-gave"></a>
<a id="a-key-no-member-states-is-stripped-as-a-struct-strips-it"></a>

Effect chooses a union's member: it tries the members in order, and the first that accepts the value
writes the request. Under the strict default, a member that does not state one of the caller's keys
refuses the value, so a later member that states it takes it instead. A member that takes anything,
such as `Schema.Void`, takes what the others refuse. With `{ onExcessProperty: "ignore" }`, the
first member that fits keeps only its own fields, and a key no member states is left out, as a
struct leaves it out. Put the most specific member first, or bind the member you mean.

The member that encodes need not be the one that decoded. Two members can state one field under
different wire names: a query union of `{ c }` and `{ c }` renamed to `C` decodes `{ C: "s" }` with
the second member, then encodes it with the first member that fits, so it goes out as `?c=s`. Bind
the member you mean directly.

## Limits and recovery {#active-limits-and-recovery}

The library does not correct what Effect does with a value.
[Limits](./limits.md#effect-behaviour-the-library-does-not-correct) lists those cases, each with its
issue or upstream report. When a request is refused or sends something unexpected:

- Give the value whole in one form, usually the application form.
- Choose [parse options](#parse-options) that read it as you intend.
- Bind the union member you mean instead of the union.
- Validate and convert the value in `Request.mapInput` before it reaches the binding.
- Choose a schema that refuses the value, such as `Schema.Finite` for a non-finite number.

Release articles before 0.21 describe rules that release withdrew; [What's in
0.21](./release-notes/0.21.md) explains the change.
