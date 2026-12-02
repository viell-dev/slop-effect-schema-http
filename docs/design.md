# Design

This page defines the library's behavior contract: what it promises and what it delegates to the
application, Effect, or the HTTP provider. Start with [Getting started](./getting-started.md) and
the [module guides](./api.md) for examples; use this page when you need precise rules. Changes to
these guarantees follow the [compatibility policy](./versions.md#compatibility-policy).

## The main workflow

An application writes a definition once, near the integration, and adjusts it where it is used. A
definition describes the most common request, not the only one.

1. Describe application input with `Request` and body encoders.
2. Describe accepted responses with `Response` and body decoders.
3. Pair them with `Operation.make`. The result is the definition, an ordinary value to share.
4. Where a use needs something else, [derive a variant](#variants). The original never changes.
5. Supply an Effect HTTP client and evaluate `execute(input)`.
6. Receive a validated value or a typed failure. Add a retry policy or interaction only when needed.

Request encoding is **materialization**: turning a description and input into the native request. An
**attempt** sends that request and decodes its answer. A **scope** owns the resources that must be
released when an attempt ends. The sections below refine those steps.

## Principles

**A plan stays a plan.** `Request`, `Response` and `Operation` values describe work, and nothing
happens until an Effect runs. A plan can be copied and adjusted at any time, and adjusting it never
disturbs the original. Defaults serve the common case and never prevent a less common one.

**Wire Effect, do not replace it.** The library composes Effect's schema and HTTP modules around
consumer-owned contracts. It adds no transport, runtime, service registry, logging facility, cache,
or configuration provider. Where Effect already defines a behavior, the library delegates to it:

- `Body.json` writes with the engine's `JSON.stringify`, as `HttpBody.json` does. Unlike
  `HttpBody.json`, it first refuses a value that writer would omit or replace; see
  [Bodies](#bodies).
- `Policy.transient` follows the classification of `HttpClient.retryTransient`.
- `Policy.retryAfterDelay` reads `Retry-After` with `Headers.parseRetryAfter`.
- Requests are dispatched through the `HttpClient` service, so client middleware and providers apply
  unchanged.

**Consumer control over imposed policy.** The library makes a choice only where an operation cannot
work without one. An unconventional path, header, method, or status code is not a reason to reject
it or to rewrite its meaning. Defaults that embody a policy can be replaced through ordinary Effect
composition. For example, `UrlEncoding` is a context reference with a replacement layer.

**As permissive as possible on its own end.** Everything in the library is meant to be composable,
configurable or replaceable. It lets through as much as it can: it does not rewrite what a request
declares, and it refuses a request only for something the consumer chose, such as a schema, or
because a URL cannot be rendered at all.

The library passes the request you declared to the HTTP client you chose, and its promise stops
there. The client may rewrite or refuse it, and a server may read it differently. The library does
not promise that an unusual request works. Where this page says the client receives something as
written, it describes what the library hands over, not what reaches a server. [Limits and
recovery](./limits.md#paths-and-other-requests-passed-on-as-written) records what the default client
does.

**Schemas are optional to choose and binding when chosen.** A field with no schema takes plain
input. A chosen schema decides what is valid, and input cannot skip that check, though a caller need
not build a typed value first.

**Finite bodies first.** Streaming request and response bodies are deferred. The finite-body design
must not foreclose them.

These principles give a few rules that the sections below state in full:

- Bindings add, and nothing replaces silently. The constructor path and `Request.path` join, and
  later schemas add fields. Functions that say they replace, such as `Request.setQuery` and
  `Request.baseUrl`, still do, and `Request.unbind` starts a group again.
- A schema states the shape of its group: once any schema is bound to headers or query, every header
  or query field the request declares must be a name some schema allows. A raw value under such a
  name is a default, and any other name is an error.
- A request's own declaration wins. Automatic `Accept`, `Content-Type` and `Content-Length` apply
  only when the request declares nothing.
- What is written is what the client receives. Path text is joined exactly, a constructor query
  keeps its spelling until something edits that entry or a schema covers it, header names keep their
  spelling unless a schema covers them, and a fragment stays on the request.

## Requests

A `Request` is a pure description of an HTTP request and of the input needed to send it.
Constructing one evaluates nothing; materialization happens when an operation runs or when
`Request.compile` is evaluated.

### Fields and schemas

Use raw fields for fixed headers or query parameters, and bind a schema for values supplied by the
caller. Path, query, header and body bindings contribute their corresponding input properties; see
the [Request examples](./modules/request.md#bind-application-input).

Raw declarations (`setHeader`, `appendHeader` and the query equivalents) take a value or a
computation. A computation runs once per materialization, and `undefined` omits the field.
`setHeader` and `setQuery` also take a plain object, whose keys each replace their name in key
order. Its query values are what a query schema may encode to, or a computation of one such value,
so `page: 2` writes `page=2`, a `Date` writes ISO text, `null` is a bare key and an array repeats
the name, at the name's first position. In either group a key set to `undefined` removes that name's
earlier declarations. Header names compare without case and keep the spelling they were written
with, so a `setHeader` that replaces an earlier line also replaces its spelling. Query keys compare
exactly.

`Request.headers` and `Request.query` take a schema whose encoded side fits the representation
(`Transport.HeaderInput` or `UrlEncoding.QueryInput`); its application side can be any shape.
`Request.path` and `Request.body` add their input to the request, so each can be combined with the
other bindings.

A query or header binding makes its input key optional when `Request.Input<S>` accepts `{}`. An
all-optional struct qualifies, and a union qualifies when one member does. Stacked bindings
intersect their input contributions, so every binding on the group has to permit omission. A
required field stays required even when a raw default supplies its name.

An absent or `undefined` query or header group is read as `{}` inside each binding, before schema
validation or accounting for the caller's fields. Omitting it therefore behaves exactly like an
explicit `{}`, including constructor defaults and refinements that can reject an empty object. Other
explicit values, including `null`, are validated as given. With TypeScript's
`exactOptionalPropertyTypes`, an explicit `undefined` still has to fit the schema's input.
`Request.mapInput` keeps its declared argument, and `Request.unbind` still removes the group. Path
and body keys remain required. The call still takes an input object: `execute({})` works for
omittable groups, and `execute()` remains a compile error.

### A schema has two sides

A schema-backed input accepts constructor input, encoded input or a supported mix by field. The
request carries what the schema writes. Preparation prioritizes construction, whole decoding and
then fieldwise recovery; it must not invent a conversion. Fieldwise recovery reads objects; it never
rebuilds a list as an object keyed by its indexes.

Every route accounts for what the caller gave, at the root as in a field read on its own, so a
default never takes a supplied field's place. A constructor has to keep every supplied field, a
decoder reads strictly first, and field by field each field's reading accounts for its slice while
the object's constructor, which runs again over the results, strictly first, accounts for the rest.
A constructor that lost a field gives way to a strict constructor, the decoder or a reading by field
that loses fewer of those fields. What is still lost is refused, unless another schema of the group
takes it and this schema sends nothing in its place. A field given under both its names therefore
refuses, even where the two agree: no route reads both, and codecs give no trustworthy equality
between sides, so this restricts the input rather than finding a contradiction. A key a decoder or
transformation adds is not the caller's. One rule, judged on the values each route actually made,
replaces proofs from a schema's shape, which left gaps wherever a shape could not be told apart.
What a decoder strips still comes from its strict failure, because its value does not show it. The
costs are that defaults, checks and decoders can run more than once, that a list, tuple or record
whose items are on different sides refuses, since each is read as a whole, and that the caller has
to keep the value unchanged until preparation ends. The [input
reference](./schema-input.md#constructor-default-validation) owns the detailed rules and type
boundaries.

A value that cannot be written strictly is written loosely, but each union in it, in a class's
fields too, by its first member that holds the whole value. A member holds it where it writes it
strictly, or where it states every key the value holds and only its own parts keep the write from
being strict, as a class instance's own fields or an encoder that hands on a key do. An open member
is tried in its place in the order, so it does not take a value an earlier member holds. Only where
no member can is the union written as Effect writes it. A strict attempt is not proof that the
member cannot write loosely, because Effect gives the write's options to the schema's own steps. So
where the member written as Effect writes drops a field the caller gave, a member that states every
key is tried loosely in its place, and every such member is tried before the write fails. It may not
write a field under a name the caller gave where the value holds nothing by that name. Under `oneOf`
a dropping member does not count against it, and where two or more such members write the value, no
other is tried and the dropping write stands. Where every other member the loose write could take
would drop a field the caller gave, the members that state every key go first, so no write is made
only to be set aside and a recursive union does not write each level twice. These attempts follow
what the caller gave, so they run only where the union's value comes from plain data: not in or
below a value that is not, and, where the value cannot be matched with a place in the caller's, only
if all of it is plain data. Nor do they try a member whose write would take a `Some` holding an
object or list. Effect reads such a payload as it writes it, and what that drops is seen only by the
check after the write, which compares it only where the codec has a source and no other schema at
that place reads the `Some` another way; a union cannot see the unions around it to tell. A member's
encoding links, and those of its parts, count wherever they lead to a schema that could take such a
`Some`, whatever the value holds: Effect writes a link after the parts inside it, and its
transformation can build any value. So do a declaration's links and type parameters, a class's
included, since its parser can change the value before a link that passes it through. Only an Option
codec's own link is followed with the value, and only where Effect's own getters unwrap it. A later
member that holds the value can then write it in the place of one not tried, with its own encoding,
which is not Effect's first fit.

These checks, and the relaxed write's below, run only where preparation can establish what the
caller gave: on plain data, judged place by place. Plain data is a list whose prototype is
`Array.prototype` or `null`, or an object whose prototype is `Object.prototype` or `null`, that
holds only own data properties, none of them named after an `Object.prototype` member, under a
schema that states no field and no wire name named after one there. A proxy over plain data is plain
data too, because nothing tells it from its target, so its traps run. A value held behind an
accessor, a class instance, `Schema.Class` instances among them, and a schema or union tag that uses
such a name read as Effect reads them: where the facts cannot be established, the value keeps its
earlier reading.

For visible fields the rule is kept or refused. Strict reads and actual-consumption evidence protect
it across unions and stacked bindings; opaque values retain their schema's reading. The
[limits](./schema-input.md#active-limits-and-recovery) give the places where the library cannot see
what the caller gave or what the schema did with it, and the valid readings it refuses. They are
settled: closing one would need a guess about a value or a codec, or machinery that its benefit does
not justify. A report of a supplied field lost on plain data outside them is a defect.

Two rules decide how normalization and field-loss accounting read a value.

The first rule counts only members that can read the caller's container, as Effect's own parsers
tell them apart with `Array.isArray`. A record or a struct that states a field holds none of a
list's cells, and an array or tuple holds none of an object's keys, wherever in a union or under
whichever parent member that schema comes from. Each side is judged alone, so an empty struct still
reads a list. This does not change member choice; only normalization and loss accounting see the
filtered sides.

It applies where what each alternative reads from an object or a list is known from the schema
alone: every alternative at the value is a struct, a record, a list, a tuple, or a class that states
a field. So is a struct decoded through one plain transformation from an unchecked struct of the
same shape: as many fields in the same order, each with the same optionality and the encoded form of
the same type, as `Schema.encodeKeys` builds. An alternative that takes no object, such as text, a
number, `null` or built-in `Schema.Void`, leaves that set known. Field types can be anything: each
child value of a known value is judged again at its own level. Every member counts, including one a
tag rules out: it states no key, but its middleware still runs. Anywhere else the value keeps
0.18.0's reading, and so does every value inside it: an alternative there that is not known, such as
an open schema, can take the whole value, and a recovery can turn a failure anywhere inside into a
value of its own. Beside a Void, a value also keeps 0.18.0's reading where the rule would leave
every field the caller supplied unstated, because Void reads an object no member states a field of.
Suspended schemas are read as what they stand for once a value is read, as Effect reads them.

A schema question that needs a suspended schema waits until a value is read, so a binding can be
made before the suspension's target is defined. A rebuilt list keeps every cell the caller supplied,
hidden or inherited, beside any member, and reads the list's prototype only when its own positions
do not cover its length. That read, on a sparse or inherited list rebuilt beside an open member, is
one of two calls a caller's Proxy sees that 0.18.0 did not make. The other is Effect's own: where an
empty struct keeps a caller's object whole, Effect's parser reads that object, asking for its own
keys once more and whether it has each stated field. 0.18.0 made the same calls wherever it had
nothing to strip, and the calls in all are fewer than 0.18.0's. A refusal that names a native
`Option` only the library's strict read took reads the value once more after the refusal is decided,
to find where each wrapper was given. It asks for an object's prototype, its own keys and their
descriptors and values only where a reader there could take a wrapper or reads keys in turn, so
nothing inside `Schema.Any` or text.

A native `Some` whose codec writes the payload directly, such as `Schema.OptionFromNullOr`, can
expose the payload's declared fields. Preparation follows plain structural parents, including
renamed structs and plain constructor input to a stated class. A same-named wire field of a rename
is the projection of its decoded field. Independent alternatives still count. More than one possible
Option codec makes the position opaque unless they share one payload schema, or its optional copy
where the payload has no encoding of its own, since whichever Effect writes through, the payload is
read the same way. A suspension is resolved when a value reaches it.

Preparation copies a payload only to remove keys that neither side of any remaining member states. A
member ruled out by its literal tag supplies no names, and an open alternative can hold any key. A
Void member reads any payload as `undefined`, so it supplies no names and could hold any key: beside
one, the copy is made only where no member states any of the payload's keys, and it is then empty.
Only the whole strict read and write can use the copy. If that attempt fails with a schema error,
the ordinary reader starts from the caller's input. This keeps the ordinary reader's treatment of
opaque neighbours. The wrapper's `value` adds a step to the caller's path. On the wire the payload
occupies the Option's position. Even at an opaque Option position, preparation does not use a wire
field called `value` to rewrite the wrapper. This can cause a refusal where an opaque payload states
`value` and the input has an unstated key, or where a struct beside an Option alternative would have
read a native `Some` as an ordinary object.

An encoded read through a codec whose decoded side declares an Option records whether it used a
native wrapper as the wire value. This includes custom codecs and open wire schemas such as `Any`. A
native or tagged `Schema.Option` explicitly declared on the wire side keeps its own reading. A
struct alternative beside an unwrapping Option also records a wrapper it took. If the decoded
reading fails and a whole encoded read succeeds with that note, a struct is read field by field, so
each field keeps its own side; a whole union, which this would read member by member, or a struct
whose fields cannot be read that way, reports the decoded failure. A relaxed read can use the plain
payload itself where both sides accept an empty struct and the payload holds none of their fields.

The guard caches the rewritten schema per AST and, below a rename, per the decoded layers it reads
it with. Effect builds a new copy of a recursive renamed schema's wire side for each level, so the
guard rewrites one copy per level of the value it reads. It drops a layer that is the very node
`toEncoded` returns for the next one, which holds nothing the next does not, and keeps the last, so
where Effect built the wire side the layers do not grow with depth. Below fields that a rename
cannot tell apart, each level of recursion adds one alternative. Where the fields are suspensions
that no identity pairs, as a hand-written rename writes them, a wrapper refuses at the name and no
alternative is followed below it. Inside a union, a wire member is followed only where it is the
decoded member's own wire side at the same index, or a copy without identity in its place where that
decoded member is the only one in its union that can take an object, counting a member with decoding
middleware as one that can. Elsewhere the schemas do not show which member each side reads a value
with, since a member's reading can rebuild the object it reads so that a member tried before it on
the other side takes the result. An observed decode carries a flag in its parse options, tests the
inputs at the guarded positions, and gives each tried union member a local flag so a failed member
leaves no note. There is no additional schema parse. A refusal can end preparation before later
callbacks would have run on a lossy reading. A note from a failed read inside decoding middleware is
kept, so preparation can refuse input even when `Schema.catchDecoding` supplies a recovery value.

The loose writer follows every Option codec that reads a payload into that payload, on its decoded
side and on its wire side. Effect parses a `Some`'s payload against the codec's decoded payload
before the codec's encoder runs, so a union there would otherwise take its first fit and hand the
encoder only part of what the read kept. Where the payload schema is found on the wire, as for a
built-in codec or a plain transformation that exposes it directly, in a field of a single-field
struct, or as the optional copy an encoder that can omit the key writes, the unions on both sides
note their members, as before, and the payload gives the provenance of the codecs nested in the
decoded payload, including beneath an index-like rename whose field names cannot be paired by
position. Elsewhere, as for an effectful encoder, more than one transformation, or a payload the
JSON codec has rebuilt, a nested codec is found by identity, as the check below finds it:
`Schema.toType` of a codec the JSON codec rebuilt is the decoded side of the codec it was built
from. Behind a suspension the JSON codec rebuilt, it is found in the contract the schema was made
from, where `toType` of the suspension is its decoded side. Such a codec's decoded side and wire
side, which the writer did not reach before, and a union of such codecs and scalars that it left to
Effect, are tried as Effect tries them: each member at most once, in Effect's order, so a one-of
union refuses where Effect's does. The first success whose member provably states every key the
value holds is taken. "Provably" is decided from the schemas alone, so a record key only its check
could accept counts as not stated and no check runs to answer it. After a success that left a key
out, only the later members that state every key are tried, and the first that writes replaces it.
Where no member that states every key could write the value, before that success or after it, the
union refuses rather than take the narrower write. So a member Effect would not try runs only where
its attempt changes the result, and no encoder or check runs more often than Effect runs it where
Effect's own write keeps the whole value. A union with a member whose encoded side can leave its key
out, such as `OptionFromOptionalKey` or `optionalKey(Number)`, stays Effect's own, because a
declaration in its place cannot pass the omission up to the struct; inside such a codec, a codec in
that union still takes its payload's first fit there
([#416](https://github.com/viell-dev/slop-effect-schema-http/issues/416)). The noted unions of
codecs followed before cannot pass it up either, and a member that is a suspension is not resolved
to find out whether it can, so such a union with a suspended member that can leave its key out is
tried member by member too
([#415](https://github.com/viell-dev/slop-effect-schema-http/issues/415)). Where the codec refuses
what the read kept, the write fails and the request is refused rather than sent without the field.
Inside a payload found on the wire, a noted union with no member that can write the whole value
still takes Effect's first fit, and nothing compares what a codec without a known payload wrote, so
a field that member leaves out is lost there
([#411](https://github.com/viell-dev/slop-effect-schema-http/issues/411)). The relaxed route checks
what the read held. Through a codec that unwraps a `Some` whose payload preparation cannot find on
the wire, such as a hand-written one whatever its encoder writes, a built-in one behind middleware,
or a JSON codec that rebuilds its payload, it does so on the decoded payload, after a strict write
as well as a loose one, and it never compares what that codec wrote. Its key missing from the output
is its own only where every frame there states the field: a union member that does not may have
written the struct without running the codec, so a missing `Some` there is a loss. A key rename
holding such a codec is a frame for the check and pairs its names for output comparison, as one
holding `OptionFromOptional` does, also where the codec's wire key is optional. Preparation does not
count it as one where only such a codec makes it a frame: nothing is left out below it, also where
it is a union member its tag rules out. A stray key there then still takes the value to the relaxed
read, which refuses what a Void takes at any depth, where the strict read of the value without that
key could send it as nothing. `Schema.toType` leaves a codec nested in that decoded payload with no
encoding, as `Schema.Option` has none, so the check finds it by identity: as `toType` of a codec in
the outer codec's own schema, which Effect memoizes. That needs the decoded side to be built from
the same payload schema, and it cannot tell the codec from its own decoded side placed beside it,
which is the same node, so both are compared. It is compared on its own decoded payload the same
way, and a `Schema.Option` there keeps Effect's reading. A suspension in that schema is followed
only where the check resolves it on the decoded side. Output comparison uses candidate wire names
where they can be paired. An unpairable rename supplies no output evidence, and the writer can still
select a wider member. A value that Void reads as nothing in place still holds its field.
`Schema.Option(X)` uses Effect's own reading and member selection for its contents on every write
route. A narrower member can drop a field there.

The second rule: an empty struct, an open schema without a check, or, for a value that is not a
list, an empty class keeps every key of the value it reads, at every depth, as an alternative of its
own and not as one end of a codec. Beside a member that states fields, it is the member that keeps
them all, so a key only it holds is kept rather than stripped as unstated. The kept-or-refused rule
prefers it for that reason, and Effect's own first-fit reading keeps the key when it comes first. It
does not apply where middleware reads the value or one around it, because middleware can take the
value the key pushed out of the other members. When both members keep the whole value, first fit
decides. What such a member keeps goes to the writer as given, and the writers refuse before
dispatch a value they would leave out or replace, such as a symbol key, or `NaN`, which JSON would
write as `null`.

Built-in `Schema.Void` takes only `undefined`, `null`, and an object or list that holds nothing.
Every Void the library can see declines any other value as it is parsed, on every reading, and as it
is written, so a member that keeps the value reads and writes it, and where there is none the schema
refuses it. The Void is replaced in the schema rather than found by comparing what went in with what
came out, because neither equal names nor an `undefined` result shows which member made it. A
class's fields are included: Effect builds a class from fields its struct has read, without reading
them again. One rule for every Void replaces a guard that reached only some unions, and the analysis
that had to know which.

The write's fallback relaxes excess checking and keeps the guard. It can take a later member, so it
notes which member wrote each value, and a struct member that does not state a supplied field it was
given loses it, where the caller's value there is plain data. It selects the members to try by kind
and literal tags as the installed Effect does, before any member runs. Nothing is decoded from the
output. A structural encoding failure remains that member's `SchemaError` if no other member can
write the value without dropping a supplied field. Normalization removes undefined-valued keys and
keeps the keys an empty struct or open schema holds, as above. This contributes no names to query or
header group shape.

A fieldless plain object or list that matches multiple members of a `oneOf` fails that read, in
either member order. Retrying those members individually would bypass the match check and could let
a constructor default decide which member wins. If the whole struct's decoder reports ambiguity at a
named field, the field's own reading can settle it before a sibling's failure affects the fieldwise
route. In an enclosing `anyOf` or `oneOf`, an ambiguous member counts as a failed read. `anyOf`
takes the first complete reading and `oneOf` requires exactly one. When none can read the value,
preparation reports the original ambiguity at its path and omits the input. Effect's writer still
selects its own member. A writer failure outside the ambiguous position keeps its own diagnostic.

The decoder a later route reads with keeps the Void guard too, so a Void cannot stand in for a
reading that keeps the value's fields. A query or header binding reports lost input fields before
refusing a non-object group or malformed pair with `InvalidRequest`. Header records must contain
strings, arrays of strings or omitted values. Each encoded group is read once for name collection,
declared defaults and writing. Arrays of pairs are read by position. Other objects with a callable
iterator yield pairs through it, so one-shot iterators supply their fields. Each pair must be an
array of length two with a string name. The binding refuses malformed pairs with `InvalidRequest`
before dispatch. Direct calls to `Transport.entries` and `UrlEncoding.queryEntries` throw
`TypeError` for malformed pairs. Repeated value arrays are also expanded by position.

Array normalization preserves positions. When stripping an inner object's unstated fields requires a
new view, keep the array's actual keys and length, holes and readable hidden/inherited numeric
cells. Metadata is not an additional element or looked up as an element type. Symbols stay symbols
in lookup and loss diagnostics; noncanonical index-looking strings stay metadata. Keep an unchanged
value's identity and do not invoke its iterator to rebuild it. Ordinary processing can still read
getters and inspect prototypes. Discover hidden/inherited positions only in structural array views
without an open or opaque alternative; a union's Array alternative alone does not justify inspecting
another alternative's value. An empty struct member is no such alternative, so beside one a
structural view still discovers them. A rebuilt view that does not discover them keeps them where
the caller put them: an own cell it does not rewrite keeps its descriptor, and an inherited one
stays inherited from the same prototype. Existing enumerable-child normalization still applies
across views and does not select or execute an alternative.

### A schema states the shape of its group

Once a schema is bound to query or headers, every declared name must be allowed by some binding. Raw
values are defaults that pass through the schema; a later edit that successful schema preparation
replaces is refused in the supported cases. Bindings record what they actually consume, rather than
claiming every name their schema allows. The [group reference](./schema-groups.md) owns required
fields, generated values, default text conversion, sibling evidence and bounded union recovery.

### Bodies

For typed JSON, `Body.jsonSchema` validates application values in both directions. Use another codec
when the service sends text, bytes or forms; the [Body guide](./modules/body.md) starts with these
common choices.

A body needs an encoder or a decoder, not necessarily a schema. `Body.json`, `Body.text`,
`Body.bytes`, `Body.formData`, `Body.urlEncoded`, and `Body.empty` cover the finite representations,
and `Body.encodeSchema`, `Body.schema`, and `Body.jsonSchema` add validation.

Every request writer keeps what the caller supplied or refuses it before dispatch. It checks the
representation it actually writes, in the same pass, so the check cannot disagree with the writer.
This applies to open schemas, the output of any selected union member, and encoders composed with
`Body.encodeSchema`. Where Effect's schema reading itself drops a supplied value before any writer
sees it, the schema read refuses instead. For example, a string-indexed record loses a supplied
symbol field whether it constructs or decodes the value, including such a record among a class's
fields, and so does a link whose encoded end is such a record, as when a record decodes to a struct.
A symbol key the schema declares is the schema's to write, under whatever name it chooses, and one
at a class's root is stripped, as a struct strips any key it does not state. `Schema.toCodecJson` of
`Schema.ObjectKeyword` copies only the string fields of an object and the positions of an array.
Both also rebuild a built-in, such as a `Map`, a `Date` or a `URL`, from its own fields, and lose
the content it holds elsewhere, and so does a struct. All of these fail with `SchemaError`. Where
normalisation copied the value before a strict read, the comparison judges the caller's value the
copy stands for, so the strict read sees what it saw before. Where another schema there may take the
caller's value as its own, a struct judges the copy instead. That is an Effect class whose own
instance the value is, which writes it as its fields, and a declaration Effect tries before the
struct, which writes it as it chooses, since Effect writes a union's first member that accepts the
caller's value. Effect's built-in declarations and classes are asked with Effect's own tests, which
run no schema callback; any other declaration is taken to accept the value. An empty struct passes
the symbol or the built-in through, and the writer refuses what it cannot write with
`HttpBodyError`. Both name the field. The payload of an unwrapping Option codec such as
`OptionFromNullOr` is checked on either side of the codec. On the decoded side, a loss is named
under the wrapper's `value`, and a class's own instance is left to a class that takes it at that
place, found as normalisation finds the schemas at a copy: through unions, suspended schemas and an
enclosing union's members that hold the place. The comparison resolves a suspension only where the
read or the write put an object at its position, since nothing else is compared, so a field that
only a member the read did not take states runs no thunk. Where the member the read took states the
field too, a suspension another member has there is read as the same field stated directly would be.
A class, or another declaration whose encoding leads to a struct or a record, is read through those
fields too. Where it writes, the content its value holds outside them goes uncompared only where the
read showed that content is the schema's own. That is so where the read built the value from plain
data, or found there the caller's own instance of the class, which its codec writes as its fields: a
`Schema.Error` writes them and not the `Error`'s message. An instance is the class's own where the
class accepts both it and its prototype, and it holds the state the class's instances hold, so a
built-in given the class's prototype or marker is not one. Every other value is compared as any
rebuild is: one the read built from anything else, such as a `Date` the class's fields read; one
another declaration takes as its own, because nothing shows whether its codec writes that value or
passes it on to a struct that rebuilds it; and one the read did not reach, such as an instance
inside another instance kept as given or below a hand-written transformation. So is every value of a
strict read whose strict write failed, since it may hold a field its class drops without a trace.
Not covered, as on 0.18.0: a symbol inside another declaration's type parameter, such as
`Option(Record(…))`, `ReadonlyMap` or `Redacted`, which the declaration's own codec reads and drops.

`Body.jsonSchema` first encodes through the schema's canonical JSON codec (`Schema.toCodecJson`). It
then shares the JSON writer with raw and composed `Body.json`. That writer reads each value once, in
the order native JSON does, applying `toJSON`, and copies what it would write. It refuses a value
that would be omitted or replaced: a non-finite number, a bigint, a function or symbol, `undefined`
in an array, including a hole, a defined enumerable symbol field, an own field beside an array's
positions, and a non-array object whose content is not in its own enumerable fields. That last group
covers built-in collections, binary data, `RegExp`, `Error`, `URLSearchParams`, `FormData`,
`Headers`, `Blob`, `File` and boxed symbols, recognized by brand where a changed prototype or tag
property hides them. Without Node's `util.types`, as in a browser, two cases differ: a BigInt or
symbol box whose prototype was changed and that has fields of its own is written as its fields, and
an object with no fields that only inherits from a built-in's prototype, such as `Error.prototype`,
is refused as that built-in. A `toJSON` result follows the same rules; an invalid `Date` writes
`null`, as its own `toJSON` returns, where a query writes the text
[`Invalid Date`](#a-query-value-can-be-a-date). A `toJSON` returning `undefined` omits an object
field and is refused in an array. An undefined object field supplies nothing, and a top-level
`undefined` yields an empty `application/json` body. The engine's `JSON.stringify` then writes the
copy. It runs no caller code, and the copy adds no nesting limit of its own: whatever depth the
engine's `JSON.stringify` writes, the writer writes with the same bytes. That limit depends on the
engine and its stack. Node 24 on Windows stops at about 4,700 levels, while Node 26 on Linux writes
over a million. Refusals and engine failures are `HttpBodyError` with the position. Exceptions from
getters, proxies and `toJSON` remain defects.

The Effect form schema links are checked where they flatten the encoded tree into form entries. The
same pass validates leaves and writes the entries with Effect's bracket paths and repeated names. An
empty list or plain object writes no entries, as in Effect. A value the links would skip, including
an object of another kind with no own fields such as a `Redacted` value, is refused with
`HttpBodyError` naming its field, as the direct `Body.formData` and `Body.urlEncoded` encoders do. A
prepared form that an open form schema keeps retains its entries. A prepared `FormData` is
recognized by its tag and `append` method, so one from another realm or implementation is sent as it
is. Prepared forms carry the values already chosen by their creator, so an earlier custom conversion
controls what those values are.

`Body.urlEncoded` writes `UrlParams` pairs and reads anything else as Effect's `UrlParams.fromInput`
does, which is what 0.18.0 sent: records with bracket names for nested records, lists as repeated
names, and iterables such as `URLSearchParams` as pairs. Text and the scalars `UrlParams` writes as
text are kept, and a value that reading would drop or write as something else is refused.

`Body.text`, `Body.bytes` and `Body.empty` refuse what their own representation cannot carry: a
value that is not a string, not a `Uint8Array`, or any value at all. JavaScript or a schema such as
`Schema.Any` can pass one.

`Body.text` delegates incoming decoding to the provider's `response.text`. Fetch-backed providers
decode UTF-8 regardless of a `Content-Type` charset, strip a leading UTF-8 byte-order mark, and
replace malformed bytes with U+FFFD without failing. Use `Body.bytes` with a schema or custom
decoder when the format needs strict decoding, another encoding, or the original bytes. Web
`TextDecoder` labels follow the [Encoding
Standard](https://encoding.spec.whatwg.org/#names-and-labels): `iso-8859-1` selects windows-1252, so
bytes 0x80–0x9F differ from exact Latin-1. A format that requires exact Latin-1 needs its own byte
mapping.

A body is what the client gives the library. Truncated gzip is a partial body and a success in
Node.js `fetch` and in Chromium, and Chromium ignores a wrong CRC, so [a compressed body that stops
early](./limits.md#a-compressed-body-that-stops-early) is only refused by a format or schema that
needs the whole of it.

The body codec supplies the request's `Content-Type` and `Content-Length`. Multipart form data
leaves both to the transport, so it can add the boundary. These are automatic values: a request that
declares nothing keeps them, and a request's own declaration wins.

- A value from `setHeader`, `appendHeader` or a header schema wins over the automatic one, whether
  it comes before or after the body. It keeps its lines and spelling.
- An optional schema field the caller leaves out counts as nothing declared, so the automatic value
  still applies.
- `Request.removeHeader(name)` stops the automatic value: the request records the name, and the
  library adds nothing for it. It stops only the library's own value. A later declaration, a header
  schema's output or a `Request.mapEffect` edit still goes out, and the client may add its own. A
  computed value that returns `undefined` declares nothing, so the removal stays in force, and so
  does a field a header schema leaves out. `Request.removeHeader(name, value)` stops nothing,
  because the name may still be declared.
- A declaration stays on a request with an empty body, including `Body.empty`.
- On multipart form data, a declared `Content-Type` replaces the one the transport would supply.
  That is the consumer's choice, and without the boundary the body cannot be read.

A declaration describes a header and never changes the bytes a codec produced, so a declared
`Content-Length` can disagree with the body. A client can refuse such a request, and Effect's Fetch
client takes a non-empty one off before `fetch` sees it. The body step applies these rules itself,
so a later `Request.mapEffect` still has the last word on the native request, and one before the
body sees its edit replaced unless the request removed that name.

Any method can carry a body, including GET and HEAD. The library passes the request to the client
and adds no check of its own. A client can still refuse it: `fetch` does so for GET and HEAD, which
surfaces as a transport failure from the client, not as `Request.InvalidRequest`.

### Request transforms

`Request.mapInput` adapts the invocation argument. `Request.mapEffect` edits the native request
effectfully, once per evaluation before any attempt. It sees the preparation steps before it, but
the base URL has not been joined and query entries are still separate parameters: the URL is not
final. URL-dependent signing belongs in client middleware through `Operation.make`'s
`transformClient`, after any request edits the signature must cover. It runs per attempt, after the
library renders the base URL and query. The provider's own URL normalization still applies.

### The path is joined exactly

A request's path is the constructor's path followed by what each `Request.path` call adds, in order,
joined exactly as written. The library adds no `/` and removes none:

| Constructor           | Added             | Path                          |
| --------------------- | ----------------- | ----------------------------- |
| `/users`              | `/42`             | `/users/42`                   |
| `""`                  | `/users/1`        | `/users/1`                    |
| `https://api.test/v1` | `/users/1`        | `https://api.test/v1/users/1` |
| `/things/42`          | `:archive`        | `/things/42:archive`          |
| `/a`                  | `/b#x`, then `/c` | `/a/b`, with fragment `x/c`   |
| `/users/`             | `/42`             | `/users//42`                  |
| `/users`              | `42`              | `/users42`                    |

This is one rule with no exceptions. It does not tidy a URL, and only it can express a suffix such
as `:archive` or `.json`. The cost is that `/users/` and `/42` pass a double slash to the client, so
the [Request guide](./modules/request.md#add-to-a-path) recommends a convention: start each piece
with `/`, do not end one with `/`, and leave both off a base URL. A trailing slash is part of the
address, so the library never adds or removes one, and one a server wants goes on the last piece.

- **`?` and `#` in path text are ordinary URL syntax.** Joining comes first, so anything after a `#`
  belongs to the fragment, and a `?` starts query text. That text is [not a
  field](#a-schema-states-the-shape-of-its-group), and a declared query goes after it.
- **A whole URL gets no special case.** After an empty constructor path it is the request URL, and
  the default `UrlEncoding.join` lets it bypass the base. After other text it is added like any
  other, because `/fetch/https://other.test/x` is a legitimate path, and letting it replace what
  came before would bring back a silent loss.
- **A constructor's query and fragment are not part of the path.** They are separated before any
  path work, so they survive `Request.path` and `Request.setPath`.
- **A base URL is joined last.** `UrlEncoding.join` handles that boundary, so it is the one place
  with slash logic of its own.

The finished path is passed to the client as written, and what the client then does is outside the
library's promise. Measured with Fetch on Node.js 24 and in Chromium, `//` and a trailing slash are
kept and dot segments are resolved, including encoded ones. A server may merge `//`. Another client
can differ, and the library does not promise that an unusual path works.

#### Templates and renderers

`Request.path` has two forms, and which to use depends on the path's shape, not on taste.

A **template** is for a fixed shape:
`` Request.path`/customers/${customer}/calendars/${calendar}` ``. A tagged template is a function
called with backticks, which receives the text and the `${}` values separately, so there is no
grammar and nothing to escape. Text is used as written, from `strings.raw`, so a `\` is a backslash
and no JavaScript escape applies. That also means a template cannot write a backtick or `${` without
its backslash, so a path that needs one uses the constructor or a renderer. Fixed text is a template
with no values, and it needs no input.

Only a `PathValue` compiles in a template, declared by `Request.pathValue(name, schema?)`. A value
arrives under its name in `{ path }`, as a string when it has no schema. Its input is `Input<S>`, so
it takes [either side of its schema](#a-schema-has-two-sides). What the schema writes is then always
encoded with the active `UrlEncoding` path encoder. A plain string in a template is a compile error,
and so are parentheses in place of the backticks and a schema that does not encode to one string,
number, bigint or boolean. A schema can still get past that type: `Schema.Any` has no type to check,
and `Schema.optionalKey` can leave the value out. A value that is not a scalar then fails with
`Request.InvalidRequest` rather than writing `undefined` or `[object Object]`.

A **renderer** is for a shape that depends on the value: a value holding several segments, a whole
URL, or a path that branches on a value. `Request.path(schema, render)` passes `render` the
schema-encoded value and the path encoder, and adds what it returns. Escaping each dynamic value is
up to the renderer. Text chosen at run time also needs a renderer, or `Request.mapEffect`, because a
template's text is fixed when it is written.

The compiler checks a value's name against the input, not against the text around it, so
`` Request.path`/users${id}` `` compiles and gives `/users42`. A value is declared apart from the
template, so a variable and the name it holds can drift apart.

Schema failures stay `SchemaError`, and they name the value. Exceptions from a renderer or from the
path encoder stay `Request.InvalidRequest`.

#### Values share one input

Each `Request.path` adds to the `path` input, so a child states only its own part and the combined
input is inferred. A schema reads its own fields and ignores the others, for a template value, a
`Schema.Struct` and a `Schema.Class` alike.

- **The same name with the same type is one value,** and every use receives it.
- **The same name with incompatible types makes the input impossible to supply,** which shows as a
  compile error at `execute`. Inside one template, two schemas under one name are a union in the
  type, so that mistake fails when the request is prepared. Give each level its own field name.
- **A scalar renderer has no name.** It takes the whole `path` value, so stacked with a template, or
  with a scalar of another type, it makes the input impossible to supply. Scalars of one type share
  one value.

#### Replacing a path

Nothing replaces a path silently. `Request.unbind("path")` makes earlier `Request.path` calls skip
themselves, which removes their text as well as their input, and it leaves later ones alone. The
constructor's path stays, because it is a declaration. `Request.setPath` replaces that text and
leaves every binding in place, and it keeps the constructor's query and fragment. The two together
replace a whole path.

### URLs are made sendable, not normalized

`Request.baseUrl` supplies a shared origin and fixed prefix, and the base is joined after the path
is complete. A later call replaces the base, and
[`Request.mapBaseUrl`](#a-base-url-can-be-known-late) changes it. The library does not join two
Request values.

The `UrlEncoding` service renders path values, query entries, and the final URL. Its defaults
percent-encode path values and query entries with `encodeURIComponent`, and join the base URL and
the request URL at their slash boundary. They do not resolve dot segments, drop empty values, or
reorder anything:

- A path value of `..` composes `https://api.test/v1/files/..`.
- An empty path value composes an empty segment, such as `https://api.test/v1/files//meta`.
- An encoded dot segment such as `%2e%2e` is encoded again (`%252e%252e`), so it stays literal.

What happens to the URL afterwards is a property of the client. Effect's `HttpClient.make` parses
the composed URL with the WHATWG `URL` parser, which resolves dot segments. A relative URL with no
base fails there as an invalid URL, except in a browser, where it resolves against the page. The
runner that `make` calls also receives the unparsed request, so a provider can send the composed URL
unchanged. A consumer that must never send a dot segment validates the value in the path schema or
replaces `UrlEncoding.path`; the default does not restrict every consumer to protect some.

Encoded is not the same as safe. A `/` in a value cannot add a segment, but `..` and an empty string
contain nothing to encode, so a value from a user needs a constraint in its schema, such as
`Schema.TemplateLiteral` or a pattern. `encodeURIComponent` also leaves `'` alone, so a value inside
`` `Customers('${customer}')` `` can close the quote.

A base URL is an origin plus a path prefix. The default join is a string join, so a query string in
the base URL ends up before the joined path. Put parameters that every request needs in a shared
transform:

```ts
import { Request } from "viell-effect-schema-http";

const service = <I, E, R>(request: Request.Request<I, E, R>) =>
  request.pipe(
    Request.setQuery("key", "abc"),
    Request.baseUrl("https://api.test/v1"),
  );

// GET https://api.test/v1/users?key=abc
const users = service(Request.get("/users"));
```

A query string in a URL passed to `Request.make` or a method helper such as `Request.get` is passed
to the client as written until something edits that entry or a schema covers it:

| Written                                            | The client receives      |
| -------------------------------------------------- | ------------------------ |
| `/x?a=1;b=2`                                       | `/x?a=1;b=2`             |
| `/x?a=1&&b=2`                                      | `/x?a=1&&b=2`            |
| `/x?`                                              | `/x?`                    |
| `/x?q=a+b`                                         | `/x?q=a+b`               |
| `/x?a=%41&wsdl`                                    | `/x?a=%41&wsdl`          |
| `/x?a=%41&b=1;2` with `setQuery("a", "new value")` | `/x?a=new%20value&b=1;2` |
| `/x?` with `setQuery("b", "1")`                    | `/x?b=1`                 |
| `/x?a=1&` with `setQuery("b", "1")`                | `/x?a=1&&b=1`            |
| `/things?page=02&&tail=1` under a schema for both  | `/things?&page=2&tail=1` |

Each segment between `&` signs is also an entry with a form-decoded name and value, so `setQuery`,
`appendQuery` and `removeQuery` can edit one entry and leave the others alone. Decoding reads `+` as
a space and decodes percent escapes. It keeps a bare key (`?wsdl`) distinct from an empty value
(`?wsdl=`), and semicolons and further equals signs are data. It decides what an entry is called,
not what the client receives. A written empty segment is text like any other, so `&&` survives an
addition; its decoded name is the empty string. A lone `?` holds no entries and only records that
the marker was written, so an added field reads `/x?b=1`.

A value from `setQuery`, `appendQuery` or a schema goes through `UrlEncoding.query`, because it is
data and not written URL text. A custom `UrlEncoding.query` receives only the entries that are not
kept as written, in order. Written text standing between them splits them into separate calls, so
the query keeps its order. Written text is what the author wrote, so the library neither re-encodes
nor validates it, until a query schema covers the entry. [A schema states the
shape](#a-schema-states-the-shape-of-its-group) of its group, so a written entry goes through a
schema that allows it, and one no schema allows is an incompatible shape. A lone `?` holds no
entries, so a schema has nothing to say about it, and it stays until something writes an entry.

A written empty segment is not a field, so a schema leaves it in place, and what a schema writes
goes after every entry it leaves in place. An empty segment between two entries a schema covers
therefore ends up leading, as the last row of the table shows.

A URL that cannot be rendered or encoded fails with `Request.InvalidRequest`.

### A base URL can be known late

`Request.baseUrl` also takes an `Effect`, so a service or a `Config` value can supply a location
that is not known when the request is defined. That is Effect's own mechanism, so the library gains
no configuration system, and a definition stays a plain value. Forgetting the location is a compile
error, where a relative request sent with no base would fail or reach the wrong server at run time.

- **The types carry it.** The Effect's failures and services join the request's. A later
  `Request.baseUrl` replaces the Effect, so it never runs, but the types keep what it added, as they
  do for `Request.unbind`.
- **It runs once per evaluation,** after computed fields, input encoding and `Request.mapEffect`,
  and before the first attempt. Refused input therefore costs no lookup, and every retry uses the
  same base.
- **Its failure is its own.** It stays the Effect's typed failure rather than
  `Request.InvalidRequest`, and nothing is sent. A policy does not retry it, and an `attemptTimeout`
  does not limit it, because both apply to attempts.
- **What it supplies is a base like any other.** It goes through `UrlEncoding.join`, and a fragment
  or query in it behaves as it does in text. The Effect runs even when an absolute request URL
  bypasses the base, because the join decides that.

`Request.mapBaseUrl` changes a base in either form, so a variant can extend a prefix it cannot read,
or one that is not known yet. Its function runs during preparation in both, as constructing a
request evaluates nothing, and an exception from it is `Request.InvalidRequest`. It receives the
whole text as it stands at that step, so a later `Request.baseUrl` replaces the result, and text
added after a fragment stays in the fragment. `declaration.baseUrl` is text or an Effect, and after
`Request.mapBaseUrl` it is always an Effect, so reading it is no way to extend a base.

A location that must change between attempts belongs in client middleware, through
[`transformClient`](#preparation-and-attempt-lifetime). A base resolved here cannot move during
retries.

### Fragments stay on the request

A fragment ends a URL, so the query always goes before it. The compiled request keeps the fragment
out of its URL text, in Effect's native `hash` field, exactly as written. Effect keeps a fragment
there too, and client middleware can use `HttpClientRequest.setHash` and `removeHash` on it. A path
that renders `/users/1#top` with the query `f=xml` compiles to the URL `/users/1?f=xml` and the hash
`top`.

A fragment written in the constructor survives `Request.path` and query edits, as a constructor
query does. `Request.mapEffect` sees it in `request.hash`, and `HttpClientRequest.removeHash` there
removes it.

Compilation takes any fragment off the base URL and off the request's URL before joining them, so a
custom `UrlEncoding.join` receives neither. When several places supply a fragment, the first of
these wins:

1. the native `hash`, which the constructor or `HttpClientRequest.setHash` sets;
2. the request's URL, such as `Request.path` output;
3. the base URL, even when an absolute request URL bypassed it;
4. text that a custom `UrlEncoding.join` returned.

What happens to a fragment afterwards is a property of the client. `HttpClient.make` puts it back on
the `URL` it gives its runner, which percent-encodes some characters. A provider built with
`HttpClient.makeWith` reads `request.url` directly, so it has to read `request.hash` as well.
`fetch` does not send a fragment.

### A query value can be a `Date`

Query fields can encode to text, numbers, booleans, bigints, `Date`s, `null`, or flat lists of those
values. `undefined` omits an entry. An unsupported value fails with `InvalidRequest` naming the
field. A `Date` is written with `toISOString()`. A request carries a schema's encoded side, and the
caller gives its decoded side:

| Schema                                                                             | Caller gives          | Request carries |
| ---------------------------------------------------------------------------------- | --------------------- | --------------- |
| `Schema.Date`                                                                      | A `Date`              | ISO text        |
| `Schema.DateFromString`                                                            | A `Date`, or its text | ISO text        |
| A schema from `Date` to an application's own type, as `Schema.DateTimeUtcFromDate` | Its type, or a `Date` | ISO text        |

An invalid `Date` has no ISO text, so it goes out as the literal `Invalid Date`. A schema such as
`Schema.Date` refuses it before that, with a `SchemaError`. A raw record takes a `Date` too, in the
object form of `Request.setQuery`, which turns it into text when the request is defined, so a later
change to that `Date` changes nothing. As a default it goes through the schema like any other [raw
value](#a-schema-states-the-shape-of-its-group).

Headers stay text. Date headers such as `If-Modified-Since` use the HTTP date format, not ISO, so
`Transport.HeaderInput` has no `Date`, and a header schema writes its own text.

### Wire representations stay distinct

These are different things and the library keeps them different:

- a bare query key (`null`) and an empty value (`""`);
- a repeated query entry or header line and a single one;
- a header value that contains commas and several header lines;
- the order of entries, including across names.

These distinctions describe the request the library materializes. Client middleware can change them
afterwards: Effect appends native URL parameters through
[`URLSearchParams`](https://url.spec.whatwg.org/#interface-urlsearchparams), which serializes the
whole query as form data. Appending `key=abc` to `?wsdl&q=a%20b` that way produces
`?wsdl=&q=a+b&key=abc`. Put parameters in `Request` combinators to use the library's encoding. If
middleware must add a parameter, preserve the existing URL text and encode the new entry explicitly.

Native client middleware sees the normalized `Headers` view: lowercase names, with repeated lines
joined by `, `. The original lines, with their spelling, are available to a provider that can send
them, through `Transport.HeaderLines` and `Transport.headerLines`. Lines changed by middleware
replace the original lines of that field only. On responses, provider-observed lines are an
`Option`, and `None` means the provider supplied none. The library never splits a combined value or
invents lines.

The library does not refuse a carriage return or line feed in a URL, a header name or a header
value, a header name that is not a token, or a NUL in a value. `fetch` and `node:http` keep them off
the wire, and a provider that writes bytes itself [has to refuse
them](./modules/transport.md#refuse-cr-and-lf-in-a-provider-that-writes-bytes).

## Responses

A `Response` selects a decoder from transport metadata only: status, headers, cookies, and the
optional provider lines. Selection happens before any body byte is read.

Use `Response.status(200, decoder)` for one expected status and add alternatives with
`Response.orElse`. A matched response returns the decoder's value, even when the declared status
represents an application-level failure such as 404. The [Response guide](./modules/response.md)
shows how to tag and interpret those outcomes.

### Selection and decoding rules

- Declaration order is priority. `Response.orElse` consults its fallback only when no earlier case
  matches; there is no ranking by specificity.
- A selected decoder's failure is final. It fails with `Response.DecodeError`, which carries the
  metadata and the decoder's typed cause, and never falls through to a later case. Payloads that
  vary under identical metadata are a `Schema.Union` inside one case.
- An unmatched response is drained, then fails with `Response.UnexpectedResponse`, which carries the
  metadata only. If draining itself fails, the result is a `Response.DecodeError`. A consumer that
  needs the payload of other responses declares a final case that reads it.
- No live response crosses a failure boundary: the attempt's scope closes, releasing the response's
  transport resources, before the outcome is returned or classified. Errors are not stripped,
  though. A `DecodeError` keeps the decoder's cause, and an Effect client error there, or one from
  middleware that rejected the response, includes the response object with any body it already read.
  Treat such errors as possibly containing response content.

The media types of the declared decoders form the operation's automatic `Accept` header. As with the
[body fields](#bodies), a request's own declaration wins, an optional schema field left out counts
as nothing declared, and `Request.removeHeader("accept")` stops the automatic value.

### Cases and keys

A contract is an ordered list of cases, available as `cases`, and `select` and `accepts` are
computed from it. Each case has a key. A status case is keyed by its status, and a `Response.when`
case by its `key` option, or by nothing without one. Tags stay labels on results, because they are
optional and can repeat.

- **`Response.replace(key, decoder)`** changes one case's decoder. The case keeps its position and
  its match rule, because order is priority. If a key appears twice, the first position stays and
  the others go.
- **`Response.remove(key)`** removes every case with that key, so a matching response falls through
  to a later case or to `UnexpectedResponse`.
- **Adding a case** is `Response.orElse`, or placing the new case first. Replacing never adds one,
  so a typo cannot leave the old case in place.
- **The type follows the cases.** A contract's fourth type parameter records each case, so a
  replaced or removed case leaves the result, failure and service types.
- **A key is one literal the contract declares.** A key that is absent, widened to `number` or
  `string`, or a union is a compile error, whether it is passed in or is the case's own key. A union
  is refused because the type would drop every member while only the value passed is touched at run
  time. A key that gets past the types throws when the contract is built, so nothing fails silently.
- **An annotation drops the keys.** `Response.Response<A, E, R>` has no keys to address, which is one
  way to seal a contract.

Because keys are part of the type, two contracts with different cases are different types. A `let`
cannot hold one and then the other, and `Operation.make` refuses a conditional between them.

### In a browser

The HTTP provider and browser determine which response facts are visible. In a Fetch-backed browser
client:

- `Set-Cookie` is hidden from response metadata even if CORS lists it as exposed. The browser
  manages cookies according to its credentials and cookie policy; a hand-set `Cookie` request header
  is dropped.
- A cross-origin header that CORS does not expose is absent. A response rule cannot select on a
  hidden value. A custom decoder that requires it can fail with `Response.DecodeError`.
- With `redirect: "manual"`, a redirect becomes an opaque redirect response with status 0 and no
  visible headers. A declared 301 case cannot match the original status.
- A refused preflight and a request whose answer is withheld by CORS both surface as transport
  failures. The latter may already have changed server state, so retrying can repeat an action.
- Effect's client adds `b3` and `traceparent` headers by default, which forces a preflight on a
  cross-origin request. A server that does not allow them refuses it, so a working server looks down.
  `HttpClient.TracerPropagationEnabled` [turns them
  off](./recipes.md#browser-requests-to-another-origin).

These are [Fetch platform limits](https://fetch.spec.whatwg.org/), outside the library. A schema or
response rule cannot recover hidden metadata. Do not infer browser cookie, redirect, header or CORS
behavior from a Node run.

## Execution

`Operation.make` pairs a request with a response contract. Construction is pure, and executing it
returns an ordinary cold `Effect`.

By default an evaluation makes one attempt. The application supplies `HttpClient` and decides when
to run the Effect. See [Operation](./modules/operation.md) for execution and error handling, then
[Policy](./modules/policy.md) for retries and timeouts.

### Preparation and attempt lifetime

Each evaluation materializes the request once: computed fields run, input is encoded and a base URL
Effect runs a single time, so credentials stay the same across retries. Anything that must differ
per attempt, such as a nonce or a signature over the attempt, belongs in client middleware through
the `transformClient` option. Its second argument is the attempt number, which starts at `1` for
each evaluation, counts every attempt, including one that timed out, and matches the `http.attempt`
log annotation. A function with an optional second parameter of its own receives the number there.

Each attempt owns a `Scope` that covers dispatch and decoding. The scope closes, aborting the
attempt's request if it is still in flight, before the outcome is classified or a retry delay
begins. After `HttpClient.followRedirects` the scope does not release the last hop's response,
because of how Effect ties its abort signal to the first request
([#142](https://github.com/viell-dev/slop-effect-schema-http/issues/142)). A response nobody reads
then stays open until garbage collection. A timeout or an interruption still ends it.

### Retry rules

Retries follow a `Policy`:

- The default, `Policy.none`, makes one attempt. That is one attempt by the library, not one send.
- `Policy.make` takes a schedule and options. One schedule owns the retry budget across every
  reason, and a failing schedule fails the operation with the schedule's error.
- The `while` option replaces the default classification, `Policy.transient`: timeouts, transport
  errors, and the statuses 408, 429, 500, 502, 503, and 504. It sees every completed outcome, so
  `while: () => true` also repeats a 200 that decoded successfully until the schedule ends.
- Interruption and defects never retry.
- `Retry-After`, as delay seconds or an HTTP date, is a minimum delay. It also applies when client
  middleware turned the response into an error, such as `HttpClient.filterStatusOk`. Malformed or
  unrepresentable values request no delay.
- `attemptTimeout` limits each attempt; a timed-out attempt is transient. A limit on the whole
  operation is an ordinary `Effect.timeout` applied by the caller. `Policy.timeout` is one attempt
  with this limit and no retries. It excludes preparation and result mapping, as any attempt timeout
  does.

The transient classifier checks status or failure alone. It does not check the request method or
idempotency, and even a declared response that decoded successfully is retried when its status is
transient. A POST that returns a declared HTTP 500 can therefore run several times when retries are
enabled. A transport error can also follow a request the server already acted on; it does not prove
that nothing was sent. Use `Policy.none` for a single attempt by the library, or supply a `while`
classifier suited to the operation's repeat semantics. Its `Reason` contains metadata and failures,
not the request method or decoded result; the method can be captured from the operation's known
configuration. Decisions that need the decoded value belong in the consumer's composition outside
this classifier.

The client can repeat a request too, and its answer decides what a classifier sees. Both are the
client's, within [what the library promises](#principles), and [Limits and
recovery](./limits.md#what-a-client-does-with-a-request) records what was measured:

- When a reused connection ends with no response, Chromium sends the request again by itself, a POST
  included, so one attempt can make two commits. Node's clients do not. An idempotency key goes out
  with both sendings, so the browser's second sending replays.
- A body cut off after the headers is a `Response.DecodeError` through `fetch` and through Effect's
  `NodeHttpClient` layers, which hand a response over at its headers, not retried, and a classifier
  has nothing portable to tell it from malformed JSON by. Through a provider that reads the whole
  response before handing it over, it is a transport error, retried. So one cut POST can duplicate
  through one provider and not another. `Policy.transient` stays as it is, because it matches
  Effect's classification.

### Variants

`Operation.make` keeps what it was built from in `parts`, as `request`, `response`, `options` and
`step`. `Operation.mapRequest`, `Operation.mapResponse` and `Operation.mapOptions` each take the
current part and return a new one. A plan stays a plan: each builds a new operation through
`Operation.make`, so the automatic `Accept` follows the response, and the original never changes.

The library adds no limit of its own on what a variant can change. An author who wants to offer less
exports a function with the parameters they choose, or seals a definition with
`Operation.fromEffect(operation.execute)`, which keeps the same types and has no parts, at compile
time or at run time. Annotating a value as a plain `Operation<I, A, E, R>` hides its parts from the
compiler only. Deriving from a value with no parts is a compile error, and one that gets past the
types throws.

A generic transform needs a `pipe` around it to learn its types. Hold the `Request` or `Response`
transform in a variable rather than the `Operation.mapRequest` call, which on its own has no
operation to infer from. For the same reason, `flow` over `Operation.mapRequest`,
`Operation.mapResponse`, `Operation.mapOptions` and `Operation.unmap` is a compile error unless its
first function names the operation, as `identity<typeof getThings>` does. A type cannot apply a
generic function, and the key and fit rules depend on an operation a composed function does not have
yet. Moving those rules into the result type would let `flow` compile, but a refused change would
then compile and run with no error where it was written.

A function given to `Operation.mapResponse` has to take the response's whole type, including its
cases, because the response slot is invariant, mapped or not. Make it generic, or type it as
`typeof contract`. `Response.Response<A, E, R>` is refused even with the operation's exact `A`, `E`
and `R`, because it does not say which cases there are. A function generic in the cases cannot
address one, because a key needs a known contract.

`Operation.map` and `Operation.mapEffect` wrap the operation's own `execute`, so a value whose
`execute` was replaced keeps that replacement. `Operation.mapRequest`, `Operation.mapResponse`,
`Operation.mapOptions` and `Operation.unmap` build from the parts, so they drop it.

### Recorded result steps

`Operation.map` and `Operation.mapEffect` keep the parts and record a **step**, the conversion to
run after them. Two maps combine into one step, so the type does not grow. A value with no parts has
nothing to record, so it is wrapped as an ordinary function.

- **A step runs once, after the retries.** It is outside the attempt's scope and timeout. Its
  failure arrives as itself, never triggers a retry, and is not wrapped in `Response.DecodeError`. A
  resource it opens belongs to the caller's scope.
- **A step's failures and services stay through a variant** and leave with `Operation.unmap`.
- **`mapRequest` and `mapOptions` always work on a mapped operation**, because they cannot change
  what the step receives.
- **`mapResponse` works when the new result fits.** The new result type must be assignable to the
  current response's result type, and not `any`, which proves nothing. So a same-shape replace, a
  removal or a stricter schema for the same shape compiles, and the step keeps running. That is what
  keeps a recognized outcome a failure: a `mapEffect` that fails on a 404 still fails after that
  case is replaced with the same shape.
- **Anything else is a compile error**, whose last line starts with the instruction to use
  `Operation.unmap`. That covers a new shape and a new case whose result does not fit. The check
  compares with the current response, so widening back after narrowing needs `Operation.unmap` as
  well. It stands aside when the function given to `mapResponse` does not compile, so a key the
  contract lacks gets its own error alone: nothing is known about that function's result.
- **`Operation.unmap` removes every step**, and the operation returns what its response decodes.
  Together with `Operation.map` it reaches any response, so the fit check blocks nothing.

The check is compile-time only. A cast gets past it, and the step then receives a shape it was not
written for, as with any cast. A step applies to the whole result: a conversion that belongs to one
case goes in that case's decoder with `Body.map`, and a replace takes it with the case.

### Error and service types

Failures and services are typed and kept separate. Input schema errors, `InvalidRequest`, a base URL
Effect's failure, transport errors, `DecodeError`, `UnexpectedResponse`, `TimeoutError`, and the
schedule's error are distinct members of the operation's error type. A request schema contributes
its encoding and decoding services, because an encoded input or a raw default goes through the
decoder, a base URL Effect contributes its own, and a response schema contributes its decoding
services. A decoder's or client transform's `Scope` is provided by the attempt and does not reach
the caller.

## Diagnostics

Operations emit Debug-level log events inside the `schema-http.operation` log span: when an attempt
starts and completes, when a retry begins or the budget is exhausted, and when the operation
completes. The annotations are the method, the attempt number, the numeric status, and an outcome
category (`success`, `failure`, `interrupted`, or `defect`). Nothing from URLs, headers, cookies,
bodies, decoded values, or error causes is recorded, because any of them can contain credentials or
personal data. At Effect's default minimum log level, nothing is emitted.

## Interactions

An `Interaction` serves one user-facing interaction, such as a search box, with at most one active
execution and one retained success.

Acquire it with `Interaction.make(execute)` inside a scope, then call `run(input)`. The [Interaction
guide](./modules/interaction.md) starts with sequential reuse before covering refresh and
cancellation.

### Reuse, replacement and lifetime rules

- Equal input joins the active execution or reuses the retained success. Input is compared with
  `Equal.equals` by default, which compares plain objects and arrays structurally.
- Different input interrupts the active execution.
- `force` starts fresh work, superseding the active execution and bypassing the retained success.
- `retain` decides whether a success is kept for reuse; it never changes the returned value. A
  rejected success drops an earlier retained success for equal input, which it replaces.
- Failures, defects, and interruptions leave the retained success in place.
- Each execution belongs to the interaction, not to a caller, and runs in its own child scope.
  Interrupting one waiter never cancels work another waiter shares.
- Every execution publishes its result, even when it was superseded before it started.
- Services are captured when the interaction is acquired, like a layer.
- `close` is permanent and idempotent, and runs when the acquiring scope closes. Every caller waits
  for the finalizers of all owned work, including superseded executions.

Presentation state, such as what a UI shows while work is pending, belongs to the application.

## Not provided

- A transport. Requests run through whichever `HttpClient` the application provides.
- Server or client code generation.
- Streaming bodies (deferred, see above).
- Caching beyond an interaction's single retained success, and configuration or logging facilities
  of its own.
