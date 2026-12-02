# Change history

## Unreleased

- **Breaking:** inside a `Some` read through an unwrapping codec, give a payload of keys no member
  states the result of `Some({})` beside a Void too
  ([#310](https://github.com/viell-dev/slop-effect-schema-http/issues/310)). Under
  `OptionFromNullOr(Union([Filter, Void], { mode: "oneOf" }))`, `Some({ extra: 1 })` sent `null`; it
  now refuses as ambiguous, as `Some({})` does. Under `OptionFromNullOr(Union([Filter, Void]))` it
  sent `null` and now sends `{}`, as `Some({})` and Effect's own encoding do. Such keys were already
  left out beside members that state fields, but a Void member, which reads any payload, kept the
  payload as given. Code that received `null` for these values now receives `{}` or a `SchemaError`.
  A payload with a key a member states, set or not, is read as before: `Some({ limit: undefined })`
  keeps 0.20.1's result ([#340](https://github.com/viell-dev/slop-effect-schema-http/issues/340)),
  and `Some({ limit: 5, extra: 1 })` is still sent as `null`
  ([#341](https://github.com/viell-dev/slop-effect-schema-http/issues/341)). Under the `anyOf` form,
  beside a stray key in an opaque sibling, `Some({ extra: 1 })` still refuses where `Some({})` sends
  `{}` ([#340](https://github.com/viell-dev/slop-effect-schema-http/issues/340)).

- **Breaking:** refuse a stated field that the relaxed read loses through an Option codec only the
  writer follows ([#334](https://github.com/viell-dev/slop-effect-schema-http/issues/334)). That is
  a hand-written codec whose encoder is a plain `SchemaTransformation.transform` writing a value in
  the field's place, as one over `NullOr` or `UndefinedOr` does, a built-in one behind middleware,
  or an explicit `Schema.toCodecJson` of a built-in codec where it rebuilds the payload, as it does
  for a payload with a `Date` or `BigInt` field or a suspended payload. With
  `Filter = Union([Struct({ owner }), Struct({ owner, limit })])` and a codec such as
  `NullOr(P).pipe(decodeTo(Option(toType(P)), transform({ decode: Option.fromNullOr, encode: (o) => Option.getOrElse(o, () => null) })))`,
  `Some({ owner, limit, stray })` under a same-tag union, a list of `Filter` or a `Filter` inside
  another `Some` sent `limit` nowhere in 0.20.1. It now fails naming `limit`, as it already did
  under `Filter` itself. A stray key in the codec's own `Some` is one trigger; whatever makes the
  strict attempt fail does the same, such as a stray key only in a sibling `Schema.Option`, a
  `limit` the wider member refuses, or a constructor-defaulted field the `Some` leaves out.
  `OptionFromNullOr` refuses those three as well. Where the relaxed read keeps every stated field,
  the request sends as before, and an encoder that writes fewer fields still writes what it writes.
  Preparation cannot tell what these encoders write, so it leaves no key out of their `Some`: leave
  unstated keys out, or use the built-in codec itself, without middleware or an explicit
  `Schema.toCodecJson`, which `Body.jsonSchema` applies on its own. The built-in codec leaves a
  stray key out and keeps `limit`. Under `Filter` itself the refusal also names the unstated key,
  and refuses it even where nothing stated is lost
  ([#346](https://github.com/viell-dev/slop-effect-schema-http/issues/346)).

- **Breaking:** the same refusal reaches a hand-written Option codec whatever its encoder writes or
  leaves out ([#364](https://github.com/viell-dev/slop-effect-schema-http/issues/364)), unless its
  wire side hides the payload's union, as a codec that writes its payload as text does
  ([#379](https://github.com/viell-dev/slop-effect-schema-http/issues/379)). With
  `OptionalKey(P) = optional(P).pipe(decodeTo(Option(toType(P)), transformOptional({ decode: …, encode: (o) => Option.flatMap(o, (v) => v) })))`,
  `Some({ owner, limit, stray })` under a same-tag union, a list of `Filter` or a `Filter` inside
  another `Some` sent `limit` nowhere in 0.20.1, and so did a codec with an effectful encoder. They
  now fail naming `limit`, as `Schema.OptionFromOptional` does. The read is compared, never what the
  encoder writes, so this includes a codec that writes none of its payload, such as a flag that
  writes `true` for a `Some`: beside a stray key, where the schema shows a choice such as a renamed
  sibling, a `limit` its read lost is now refused, although the flag sent the same `true` with it on
  0.20.1. Where the relaxed read keeps every stated field, the request sends as before.

- **Breaking:** an Option codec nested in such a codec's payload, built-in or hand-written, is
  compared too ([#347](https://github.com/viell-dev/slop-effect-schema-http/issues/347)). Inside
  `HandWritten(Struct({ inner: OptionFromNullOr(Filter) }))`,
  `Some({ inner: Some({ owner, limit, stray }) })`, or the same without `stray` beside a sibling
  `Schema.Option` holding one, sent `limit` nowhere, and now fails naming
  `["held"]["value"]["inner"]["value"]["limit"]`. The nested codec is found as `Schema.toType` of a
  codec in the outer codec's own schema, so declare the outer decoded side from the same payload
  schema. A `Schema.Option` nested there keeps Effect's own reading, and so does a codec's decoded
  side given as a schema of its own, except beside that codec in the same payload, where the two are
  one schema and both are compared. A renamed payload there is compared under its decoded names, so
  a wire name given inside the nested `Some` is left out, as before.

- A struct with renamed keys, such as one from `Schema.encodeKeys`, that holds a hand-written codec
  that can omit its key is now checked as one holding `Schema.OptionFromOptional` is: the check
  pairs its decoded and wire names and compares its fields, so the refusals above reach a codec it
  holds ([#364](https://github.com/viell-dev/slop-effect-schema-http/issues/364)). With
  `held: OptionalKey(P)` in `Struct({ held, n }).pipe(encodeKeys({ n: "wire_n" }))`,
  `Some({ _tag: "A", owner, limit, stray })` under a same-tag union sent `limit` nowhere in 0.20.1
  and now fails naming it. Preparation still leaves no stray key out below such a struct, as in
  0.20.1: the strict read of the value without it could send what a Void takes as nothing, where the
  relaxed read refuses it ([#392](https://github.com/viell-dev/slop-effect-schema-http/issues/392)).
  So beside `other: OptionFromNullOr(Filter)` in that struct, `other: Some({ owner, limit, stray })`
  is still refused at `["other"]["value"]["limit"]` and `["other"]["value"]["stray"]`, where with
  `held: OptionFromOptional(P)` it sends `limit` and leaves the stray key out.

- **Message change:** under its own renamed field, a hand-written codec that can omit its key
  refuses an invalid `Some` as `OptionFromOptional` does, naming a field the `Some` holds where it
  named the missing one with `Missing key`
  ([#380](https://github.com/viell-dev/slop-effect-schema-http/issues/380)).

- The loose writer now follows a hand-written codec that can omit its key into its payload, as it
  follows one that writes a value. Where a field beside it fails its strict write, such a codec
  keeps `limit` where 0.20.1 sent it nowhere or refused. The entry below extends this to every codec
  that reads a payload ([#378](https://github.com/viell-dev/slop-effect-schema-http/issues/378)).
  Through a followed codec, a union member in the payload whose strict write fails runs its encoder
  as often as it does through the other followed codecs and at a plain field: four times for one
  request, where it ran three through a codec that can omit its key
  ([#385](https://github.com/viell-dev/slop-effect-schema-http/issues/385)).

- Inside a `Some` written loosely, as beside a field whose strict write fails, a hand-written codec
  that leaves its key out, for a `None` or for a `Some` its encoder writes as nothing, was refused
  naming its field. It now sends what the codec writes, as it does without that field and as
  `Schema.OptionFromOptional` does
  ([#386](https://github.com/viell-dev/slop-effect-schema-http/issues/386)). In a union payload,
  that holds for a `Some` only where every member states the field: a member that does not, such as
  `Struct({ n })` before `Struct({ n, inner })`, may have written the struct without running the
  codec, so a `Some` the codec writes as nothing is still refused there, as on 0.20.1, while its
  `None` sends ([#400](https://github.com/viell-dev/slop-effect-schema-http/issues/400)).

- **Breaking:** refuse a native `Option` given on the encoded side below fields that an integer-like
  `Schema.encodeKeys` rename cannot tell apart, where any of those fields holds an Option codec at
  that position ([#328](https://github.com/viell-dev/slop-effect-schema-http/issues/328)). Two
  fields with the same wire schema, such as `left: Box` and `right: Schema.toEncoded(Box)` renamed
  to `"1"` and `"0"`, can each be the one written under either name. 0.20.0 refused a wrapper at
  such a name, but with `Box = Struct({ held: OptionFromNullOr(P) })` a `None` given at `held` below
  `"1"` was sent as `{"held":{}}`. Each field's schema is now followed below the name, so that
  refuses, also through a list, tuple, record, union, nested rename, suspension or renamed class,
  and below a suspended field, which 0.20.0 took as one it could not tell apart from the others
  ([#361](https://github.com/viell-dev/slop-effect-schema-http/issues/361)). Where none of the
  fields holds an Option codec at the position, an `Option` keeps the schema's own reading. Give the
  field on its decoded side, as `left`, or its encoded payload.
- **Breaking:** refuse a native `Option` in a suspended field of a renamed struct whose wire side
  Effect builds again ([#344](https://github.com/viell-dev/slop-effect-schema-http/issues/344)), as
  it does below a renamed ancestor and below the first level of a recursive renamed struct. With
  `held: suspend(() => OptionFromNullOr(P))` in a struct renamed below a renamed ancestor, a `None`
  given at `held` on the encoded side was sent as `{"held":{}}`. With
  `Node = Struct({ held: OptionFromNullOr(P), kids: Array(suspend(() => Node)) })` renamed by
  `encodeKeys({ held: "h" })`, a `None` at `h` two or more levels down, as in
  `{ h: null, kids: [{ h: null, kids: [{ h: Option.none(), kids: [] }] }] }`, was sent as `"h":{}`,
  with no ancestor rename. Both now refuse, as a `None` one level down already did. Give the field
  on its decoded side or its encoded payload.

  Inside a union in such a wire side, a member is followed where it is the decoded member's own wire
  side at the same index, or, where Effect or `Schema.toCodecJson` builds it again, where it stands
  in its place for the decoded union's only member that can take an object, as in
  `next: optional(suspend(() => Node))`, whose `None` two or more levels down was sent as `{}` and
  now refuses. A union reads a value with the first member that takes it on each side, and a
  member's reading can rebuild the object it reads so that a member listed before it on the other
  side takes the result, so no other member is followed. A `None` that a codec's wire member reads
  is still sent as `{}` in a union that `Schema.toCodecJson` reorders, in a hand-written wire union
  that lists the members in another order, and where a codec member without identity sits beside
  another member that can take an object
  ([#406](https://github.com/viell-dev/slop-effect-schema-http/issues/406)).
- **Message change:** a `Some` given on the encoded side in those positions was refused already,
  naming the caller's field, as in
  `The schema cannot keep this field with the rest of the value at ["row"]["1"]`. It now reports the
  first failure of the decoded reading, made with the request's own options, as a wrapper given at a
  renamed key does ([#328](https://github.com/viell-dev/slop-effect-schema-http/issues/328),
  [#344](https://github.com/viell-dev/slop-effect-schema-http/issues/344)). That failure can name
  the decoded field, as in `Missing key at ["row"]["left"]`, or another field the reading reaches
  first, such as `Missing key at ["n"]` where `n` is listed before `row`, or a field of the root for
  a `Some` deep inside a recursive struct
  ([#313](https://github.com/viell-dev/slop-effect-schema-http/issues/313)). Code that matches the
  text of these refusals needs updating.
- Pair each suspended field of a struct renamed to integer-like names with its own wire field
  ([#361](https://github.com/viell-dev/slop-effect-schema-http/issues/361)). 0.20.0 took every
  suspended field as one that could have been written under any such name. With
  `left: suspend(() => Any)` and `right: suspend(() => OptionFromNullOr(P))` renamed to `"1"` and
  `"0"`, `{ "1": Option.some(1), "0": null }` refused with `Expected no excess property at ["0"]`;
  it now sends the `Option` as `Any` reads it, as 0.19.0 did. So does one `suspend(() => Any)` given
  as both fields, or beside its own `Schema.toEncoded`. A key that only the other field's decoded
  side states is left out, as beside a field that is not suspended, where 0.20.0 refused with
  `The schema cannot keep this field with the rest of the value`. Preparing a recursive schema
  through such fields took time exponential in the value's depth on 0.20.0, about 4 s at depth 20
  for a tree with keys `"0"` and `"1"`; since 0.20.1's change for
  [#355](https://github.com/viell-dev/slop-effect-schema-http/issues/355), it takes tens of
  milliseconds there, as on 0.19.0. A wrapper where the field written there holds an Option codec
  still refuses. A suspension that is no decoded field's wire side, as in a contract derived with
  `Schema.toCodecJson` or a hand-written rename spelled as `Schema.encodeKeys` spells it, is paired
  as on 0.20.0, so a wrapper at such a name refuses as it did. So is every suspension of a
  hand-written rename whose wire struct holds the own wire suspensions of some decoded suspensions
  but not of others, which neither `Schema.encodeKeys` nor a derivation builds.

  Where the suspended field written at such a name is a plain struct, a native `Option` given there
  now takes that struct's reading and can be sent as `{}`, as it is without the suspension. With
  `held: suspend(() => OptionFromNullOr(P))` and `other: suspend(() => NullOr(P))` renamed to `"1"`
  and `"0"`, `{ "1": null, "0": Option.some({ a: "a", b: "keep" }) }` refused on 0.20.0 with
  `Missing key at ["held"]` and now sends `{"0":{},"1":null}`, as 0.19.0 did. That loss is
  [#330](https://github.com/viell-dev/slop-effect-schema-http/issues/330)'s. A hand-written rename
  whose wire struct holds each such field's own wire side at a name its mapping gives the other
  field cannot be told from `Schema.encodeKeys` with that other mapping
  ([#390](https://github.com/viell-dev/slop-effect-schema-http/issues/390)). There a wrapper given
  where it writes the Option codec, which 0.20.0 refused, is now sent as `{}`, as it is without the
  suspensions.
- Keep the schema's own reading below a suspension that a custom transformation writes, as 0.19.0
  did and as without the suspension
  ([#344](https://github.com/viell-dev/slop-effect-schema-http/issues/344)). With
  `Row = Struct({ held: OptionFromNullOr(P), n: String }).pipe(encodeKeys({ held: "h" }))`, a
  transformation from `suspend(() => W)` to `suspend(() => D)` whose `D` holds
  `rec: suspend(() => Row)` and whose `W` holds `rec: suspend(() => toEncoded(Row))` refused
  `{ tag: "1", rec: { h: Option.none(), n: "x" } }` on 0.20.0. It now sends
  `{"tag":"1","rec":{"h":{},"n":"x"}}`, as it does without the suspensions: the transformation's
  callback alone decides which field it writes where, so a field it writes keeps the schema's own
  reading, as the input reference states. A `Some` there still refuses, with
  `The schema cannot keep this field with the rest of the value at ["rec"]["h"]` where 0.20.0 read
  `Expected number at ["tag"]`.

- **Breaking:** refuse a built-in that a struct rebuilds from its own fields wherever the struct
  reads it, not only where the struct is read on its own
  ([#330](https://github.com/viell-dev/slop-effect-schema-http/issues/330)). Beside a union anywhere
  in the schema, in a union of structs, below a rename, through a suspension, with a constructor
  default, under `Schema.TaggedStruct`, in a recursive schema, and as the payload of a `Some` given
  to `OptionFromNullOr` or another unwrapping Option codec, `{ held: new Date(0) }` sent `{}` or the
  struct's defaults, as on 0.19.0. It now fails with
  `The schema cannot keep this Date as an object at ["held"]`, at the path the caller used, also for
  a field given under its wire name, and under the wrapper's `value` inside a `Some`, as
  `["held"]["value"]`, as every other refusal there names it. A `Map`, a `Set`, an `Option.none()`
  and the other values the plain struct refuses are refused too, and so is a `URLSearchParams`,
  `Map` or `Headers` given to a renamed query or header group. A struct that reads a field the value
  holds without listing it, such as an `Error`'s `message`, now refuses beside or in a union as it
  already did on its own. Where another schema at that place may take the value as its own, the
  struct's reading is sent as on 0.20.1: a class whose own instance it is, in either member order,
  and a declaration Effect tries before the struct, which writes it as it chooses, as Effect writes
  the first member that accepts the value. That includes a declaration in a nested union, in
  `Schema.NullOr`, behind `Schema.suspend` or in an earlier member of an enclosing union
  ([#396](https://github.com/viell-dev/slop-effect-schema-http/issues/396) records where it would
  write something else). Effect's built-in declarations, such as `Schema.Date` and `Schema.URL`, and
  Effect's classes are asked whether they take the value, so a struct after one that does not, such
  as `Schema.Date` given an `Error`, now refuses too. Any other declaration, such as one
  `Schema.instanceOf` or `Schema.declare` makes, is taken to accept it, and there the struct's
  reading is still sent ([#399](https://github.com/viell-dev/slop-effect-schema-http/issues/399)). A
  record in such a `Some` now also refuses a built-in or a symbol field it would drop, as it already
  did for a value given on the codec's encoded side. In a `Some`, a class's own instance is left to
  the class wherever the class is at that place, as on 0.20.1, even where a struct or record before
  it reads it: in the union, behind `Schema.suspend`, in `Schema.NullOr` or a nested union, or in
  another member of an enclosing union at the same field. Class instances with fields, typed arrays,
  an `Option.some`, a `Result` and plain objects are read by their own fields as before. A struct
  that reads a name the value only inherits, such as a `URL`'s `href` or a `Map`'s `size`, still
  sends it, a codec that reads the built-in itself writes it as on 0.20.1
  ([#374](https://github.com/viell-dev/slop-effect-schema-http/issues/374) records where it does
  not), and an empty struct keeps the value as given. Every request that 0.20.1 sent and that does
  not refuse sends the same bytes. Convert the value to plain data first. `ObjectKeyword`'s JSON
  codec below a rename, a field below an integer-like rename, a struct with a default in a union
  beside a class, another codec, `Schema.Unknown` or `Schema.Void`, or in a field of a union member,
  a `Schema.StructWithRest` with a default, and a union of tagged structs with a member behind
  `Schema.suspend` can still send a built-in as `{}` or as the struct's defaults
  ([#337](https://github.com/viell-dev/slop-effect-schema-http/issues/337)), and so can a
  `Schema.Class` with fields
  ([#375](https://github.com/viell-dev/slop-effect-schema-http/issues/375)).

- The rebuild comparison reads a caller's value that is not plain data more often on the routes it
  now covers: once per comparison, it reads the value's kind with `Object.prototype.toString`, which
  runs a `Symbol.toStringTag` getter, and its `toJSON` where the value has no own enumerable field,
  as the plain struct route already did. A value whose getter throws there now fails preparation
  with a defect on those routes too. Where a struct would refuse a value preparation copied, the
  comparison also asks each Effect class there whether the value is its own instance, and each of
  Effect's built-in declarations before the struct whether it takes the value. In the payload of a
  `Some` given on the decoded side, where a struct or record would refuse a value, the comparison
  finds the schemas at its place from the payload's schema, reading the members' tags on the
  caller's values on the way and resolving a suspension there, and asks each Effect class among
  them. Each class asks once per value. These tests use `instanceof`, which runs a Proxy's
  `getPrototypeOf` trap, and `Schema.Date`'s calls the value's `getTime`. The comparison no longer
  resolves a `Schema.suspend` at a field the read left out, such as one only a union member the read
  did not take states, where 0.20.1 ran its thunk.

- **Fixed:** a union whose member holds a step that reads the parse options, such as a filter that
  checks `onExcessProperty`, no longer refuses a value that member writes with the request's own
  options ([#335](https://github.com/viell-dev/slop-effect-schema-http/issues/335)). With `keyed`, a
  `Record(String, Number)` whose key filter refuses only under `onExcessProperty: "error"`,
  `Union([keyed, Struct({ other: String })])` given `{ foo: 1 }` refused with that filter's
  strict-only failure and `Missing key at ["other"]`; it now sends `{"foo":1}`, as Effect's own
  write does, and so does the member as a struct's field, renamed or not, and the union in a field,
  a list or a record. With `whole = Struct({ a, b })`, `b` checked that way, and
  `narrow = Struct({ a })`, `Union([whole, narrow])` and, as the body or a query,
  `Union([narrow, whole])` and either order under `oneOf` now send `{ a: "x", b: "y" }` as given, as
  they do with the check passing strictly. Where `b`'s step reads the options only on its encoded
  side, so that only the strict write fails, either order sends the value in a field or a list too.
  Under `oneOf`, a value that Effect's own construction finds in two members can now send through
  the one member that writes it with the request's options, where 0.20.1 refused it
  ([#358](https://github.com/viell-dev/slop-effect-schema-http/issues/358)). Preparation writes a
  value strictly first, and a member whose strict attempt failed for another reason than a key it
  would strip was never tried with the request's options. Now, where the member written as Effect
  writes drops a field the caller gave, a member that states every key the value holds is tried that
  way in its place, and every such member is tried before the write fails. Under `oneOf` a member
  that would drop a field does not count against it, as in the strict attempt. A field the written
  value loses is still refused: where two or more members hold a `oneOf` value and another drops a
  field, the field is refused with `Expected exactly one member to match`, as Effect's own write
  refuses the value. Such a member never writes a constructor default under a name the caller gave
  another field; that field is refused. A refusal takes its message from the request's own reading
  where the step fails the strict read, but a step that fails only the strict write can still give
  it that step's strict-only failure, as on 0.20.1. This follows what the caller gave, so a value
  that is not plain data, such as a class instance, and what it holds are written as on 0.20.1 and
  still refuse where they did. So is a union whose value cannot be matched with a place in the
  caller's, as inside text the caller gave as text, wherever the caller's value holds something that
  is not plain data, even beside the union, such as a `Date` field. Nor is a member tried that way
  where its write would take a `Some` holding an object or list, through any Option codec: Effect
  reads such a payload as it writes it and takes the first member that fits, and what that drops is
  compared afterwards only where the codec has a source
  ([#378](https://github.com/viell-dev/slop-effect-schema-http/issues/378)) and nothing else at that
  place reads the `Some` another way
  ([#312](https://github.com/viell-dev/slop-effect-schema-http/issues/312)). With
  `Filter = Union([Struct({ owner }), Struct({ owner, limit })])`,
  `Union([Struct({ n }), Struct({ n, inner: OptionFromNullOr(Filter), b })])`, `b` checked that way,
  still refuses `{ n, inner: Some({ owner, limit }), b }`, as on 0.20.1, and now sends it with
  `inner: None`. So does a member whose encoding link, or a field's, leads to a schema that could
  take such a `Some`, whatever the value holds, since the link's transformation can build it: as
  `Struct({ n, inner: Any }).pipe(encodeTo(Struct({ n, inner: codec }), passthrough()))` does, a
  link that makes the `Some`, a declaration's link or type parameter, a class's included, whose
  parser can change the value first, or a hand-written codec's own link, which can make one from
  text or from a `None`. Where such a member comes first in an any-of union, a later member that
  holds the value can write it instead, with its own encoding: with `Schema.Option(Filter)` behind a
  link to another `Option` in the first and `OptionFromNullOr(Filter)` in the second, a `None` goes
  out as `null`, not as the first member's tagged `None`, and Effect's own write takes the narrower
  member. Below a parent, where the reading takes `narrow` first, for a value given under a wire
  name, and under `oneOf` where the member that holds the value first fails its strict write in a
  union below it, as in a recursive union whose list comes before such a step, the step still
  refuses, as the input reference's limits describe.
  `Request.query(Union([Struct({ a: keyed }), other]))` given `{ a: { foo: 1 } }` refused with a
  `SchemaError`; the query writer now refuses its nested object with `InvalidRequest`.
- **Breaking:** such a union now writes the value through the member that holds it in three places
  where 0.20.1 wrote it through another member that dropped a field: beside a stacked query or
  header schema that took the field, inside text the caller gave as text, and inside a `Some` where
  the field dropped held a `None`
  ([#335](https://github.com/viell-dev/slop-effect-schema-http/issues/335)). Each such request sends
  what the same schemas send with the check passing strictly. With `{ a: "x", b: "y" }`, check a
  server that reads:
  - a field under the name only the dropping member wrote: `Request.query(Union([whole, renamed]))`,
    with `renamed = Struct({ a }).pipe(encodeKeys({ a: "A" }))`, stacked with
    `Request.query(Struct({ b }))` sent `?A=x&b=y` and now sends `?a=x&b=y`, as Effect's own write
    does;
  - a field the stacked schema writes under another name, which now goes out under both names:
    `Union([whole, narrow])` stacked with `Struct({ b }).pipe(encodeKeys({ b: "B2" }))` sent
    `?a=x&B2=y` and now sends `?a=x&b=y&B2=y`, in either binding order, so a server that refuses
    unknown parameters refuses it;
  - a field the stacked schema encodes itself, where that schema is bound first: as a [schema bound
    later writes a field the two share in the earlier one's
    place](https://viell-dev.github.io/slop-effect-schema-http/schema-groups#declarations-and-defaults),
    the union's encoding now replaces the stacked schema's. With `Struct({ b })` writing `b` in
    upper case, bound before `Union([whole, narrow])`, the query `?b=Y&a=x` is now `?a=x&b=y` and
    the headers `b: Y`, `a: x` are now `a: x`, `b: y`. Bind the union first to keep the stacked
    schema's encoding;
  - the parameters or headers in order: bound after `Struct({ b })`, `Union([whole, narrow])` sent
    `?b=y&a=x` and now sends `?a=x&b=y`;
  - a field inside text, which now holds it: with `wholeW = Struct({ a, b })` and `b` checked only
    on its encoded side, `Struct({ j: fromJsonString(Union([narrow, wholeW])) })` given
    `{ j: '{"a":"x","b":"y"}' }` sent `{"j":"{\"a\":\"x\"}"}`, as Effect's own write does, and now
    sends `{"j":"{\"a\":\"x\",\"b\":\"y\"}"}`, and so does the union at the root and in a query
    parameter. Where the caller's value holds something that is not plain data, such as a `Date`
    beside `j`, the request sends as on 0.20.1;
  - a `None` inside a `Some`, which now goes out as the member that holds it writes it: under
    `OptionFromNullOr(Union([Struct({ n, inner: OptionFromNullOr(Filter), b }), Struct({ n, b })]))`,
    `Some({ n: "n", inner: None, b: "b" })` sent `{"n":"n","b":"b"}` and now sends
    `{"n":"n","inner":null,"b":"b"}`.

  Every request that sent still sends, where no step's result depends on how often or in what order
  it runs. Where the member written drops a field the caller gave, or preparation cannot tell what
  the caller gave there, the members holding the value are tried, and where no member writes, every
  holding member is, so their steps run once more in each such loose write, and a union below them
  is written again. That also happens on requests that send what they sent before: where the stacked
  schema then takes the field, which is settled only after the union's write, and where the loose
  write fails either way and another route writes the value. With
  `Union([Struct({ title, code }), Struct({ title })])`, where `code`'s encoded side refuses `"x"`
  and no step reads the options, stacked with `Struct({ code })`, `{ title: "a", code: "x" }` sends
  `?title=a&code=x` as before and `title`'s encoder runs 6 times where it ran 4. The holding members
  can now run before the member that writes, so a step whose result depends on how often or in what
  order it runs can see another count: where `title` appends the number of its run, the request sent
  `?title=a-4&code=x` and now sends `?title=a-5&code=x`, and where `title` refuses its fifth run,
  the request now refuses. Where every other member the loose write could take would drop such a
  field, the holding members are tried first, so no write is made only to be set aside and a
  recursive union writes each level once: for
  `Union([Struct({ v, kids }), Struct({ v, kids, x })])`, `kids` a list of the union and `x` written
  through such a step, a 13-level chain holding `x` at every level runs `v`'s encoder 24,586 times,
  where 0.20.1 ran it 49,146 times before refusing, as its strict attempts already double the work
  with each level, and with `x` declared before `kids` it runs 28 times, where 0.20.1 ran it 54
  times before refusing. Under `oneOf`, with `kids` first, the chain still refuses after 622,644
  runs, as on 0.20.1 ([#370](https://github.com/viell-dev/slop-effect-schema-http/issues/370)). A
  dropped field the reading made, such as a constructor default, is not the caller's, so it adds no
  run and changes no bytes, and nor does a value that is not plain data.

- **Breaking:** the loose writer follows every Option codec that reads a payload into that payload,
  so a stated field the read kept is written or refused
  ([#378](https://github.com/viell-dev/slop-effect-schema-http/issues/378)). Effect reads a `Some`'s
  payload against the codec's decoded side, taking the first member that fits, before the codec's
  encoder runs. Where a field beside it fails its strict write, as one whose encoder adds a key its
  wire struct does not state, `Some({ owner, limit })` therefore sent `limit` nowhere in 0.20.1
  through a hand-written codec with an effectful encoder, with a
  `transformOptional`/`transformOptionalEffect` pair or followed by a second transformation, and
  through one over a payload `Body.jsonSchema` rebuilds, such as one holding a `Number`, `Date`,
  `Schema.Unknown` or `Schema.Option` field, a codec that writes `undefined`, or a suspension. It
  now keeps `limit`, as `OptionFromNullOr` does, also through a codec nested in that payload below a
  suspension, and where such a codec sits in a union with a scalar inside another `Some`. A union on
  either side of such a codec, which the writer reaches only now, is tried as Effect tries it, each
  member at most once, so a one-of union refuses where 0.20.1 refused it, and every encoder and
  check there runs as often as in 0.20.1 where Effect's own write kept the whole value. A later
  member that states every key is tried only after an earlier member's write left one out, and where
  no member that states every key can write the value, the union refuses: through an effectful codec
  over a payload whose wider member's encoder refuses `limit`, `Some({ owner, limit })` sent only
  `owner` in 0.20.1 and is now refused, as through `OptionFromNullOr`. A union with a member whose
  encoded side can leave its key out, such as `OptionFromOptionalKey` beside a scalar or any codec
  beside `optionalKey(Number)`, stays Effect's own there and still loses `limit` inside such a
  codec, as in 0.20.1 ([#416](https://github.com/viell-dev/slop-effect-schema-http/issues/416)).
  That keeps a `None` that leaves the key out, but the writer does not resolve a `Schema.suspend`
  member to find out whether it can: through a suspended one, in an optional union field inside a
  codec with an effectful encoder, a `None` sent without the key in 0.20.1 beside a field whose
  strict write fails, and is now refused with `Expected a valid value`, as a union the writer
  already followed refuses it
  ([#415](https://github.com/viell-dev/slop-effect-schema-http/issues/415)). A codec whose own
  encoder refuses what the read kept, such as an effectful one that refuses a `Some` holding
  `limit: "l"`, sent the value without `limit` in 0.20.1, even with no failing field beside it. It
  now fails naming the field, as `["inner"]["value"]["limit"]` for `Struct({ inner: codec })`, so
  such a request now fails with a `SchemaError`. Given that codec's encoded payload, the request was
  refused naming `limit`; it is now refused with the encoder's own message, or with
  `Expected Option` where the codec is the whole value
  ([#413](https://github.com/viell-dev/slop-effect-schema-http/issues/413)). Through a codec whose
  payload is found on the wire, a payload member that cannot write the value at all still loses
  `limit`, as before ([#411](https://github.com/viell-dev/slop-effect-schema-http/issues/411)).

## 0.20.1 — 2026-11-28

[What's in
0.20](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.20#send-a-schema-error-body-again)
gives the compatible fixes, with a checked example of a `Schema.Error` body that sends again.

- Correct which clients retry a body cut off after its headers
  ([#369](https://github.com/viell-dev/slop-effect-schema-http/issues/369)). The Limits page and the
  design named "a provider on Node's `http`" as one that reports a `TransportError`, which
  `Policy.transient` retries. Effect's own `NodeHttpClient` layers, on `node:http` and on undici,
  hand a response over at its headers as `fetch` does, so a cut body reaches the library as a
  `Response.DecodeError` and is not retried. Only a client that reads the whole response before
  handing it over reports a `TransportError`.

- Prepare a recursive struct with a renamed key without repeating work at each level of the value
  ([#355](https://github.com/viell-dev/slop-effect-schema-http/issues/355)). On 0.20.0, each level
  below a renamed field read the schemas there twice as often as the level above it. With `held`
  renamed to `wire_held` beside `child: NullOr(suspend(() => Row))`, 20 levels took about 2 seconds
  and each further level doubled that, on either side, with an `Option` codec field, through a list
  of children and in a union of rows. Each level now reads each of its schemas once: 200 levels take
  about 0.1 seconds, where 0.19.0 took about 1 second. Every request sends the same bytes or refuses
  with the same error as on 0.20.0, and a schema's decoders, checks and defaults run as often. The
  time still grows faster than the depth
  ([#366](https://github.com/viell-dev/slop-effect-schema-http/issues/366)).
- **Message change:** a required renamed field given under its wire name no longer reports
  `Missing key` at its decoded name where a field beside it, given under its decoded name, cannot be
  read either. That field's own error names it instead
  ([#313](https://github.com/viell-dev/slop-effect-schema-http/issues/313)). With `limit` written as
  `page_size` beside a string field `term`, `{ page_size: "5", term: 1 }` read
  `Missing key at ["limit"]`; it now reads `Expected string at ["term"]`, as `{ limit: 5, term: 1 }`
  does, and a parent read field by field keeps the path, as in `["f"]["term"]`. Beside a field
  `extra: Union([Void, Struct({ a: Number })])`, `{ page_size: "5", extra: { a: "x" } }` named both
  `["page_size"]` and `["extra"]` with the generic message; it now reads
  `Expected number at ["extra"]["a"]` only. The error comes from the request's own reading of that
  field, with its own parse options, and nothing is read again. It describes the field's decoded
  side: with a codec field such as `count: FiniteFromString`, `{ page_size: "5", count: "x" }` reads
  `Expected number at ["count"]`, and the encoded form, `count: "3"`, is the one that sends beside
  `page_size`. This applies where the renamed struct is the value or a field of a struct; below
  `Schema.optional`, `NullOr`, a union, a list, a tuple or a record, `Missing key` stays. Every
  request that refused still refuses before dispatch with the same error class, every request that
  sent sends the same bytes, and this change does not alter how often a schema's decoders, checks
  and defaults run. Without such a field, a wire-named value the encoded side refuses keeps
  `Missing key at ["limit"]` for a required field and
  `The schema cannot keep this field with the rest of the value` for an optional one. Code that
  matches the text of these refusals, such as `Missing key at ["limit"]`, needs updating.
- Run a schema's checks and constructor defaults beside a key the schema does not state, or a key
  set to `undefined`, only in reads that can decide whether the value is kept or refused, as 0.19.0
  did ([#331](https://github.com/viell-dev/slop-effect-schema-http/issues/331)). 0.20.0 built two
  constructor reads that no route used, and building one runs the constructor's checks and defaults:
  the strict read of the value as given, even where the strict read of the value without those keys
  had kept it, and, under a schema with a `oneOf` union or a suspended schema, the construction of
  the value without those keys before its construction as given. Neither read ran a decoder. A check
  therefore ran once more on requests that were sent. With
  `Struct({ c: Number.check(…), b: Struct({ owner: String }) })`, `owner` written as `OWNER_w` and
  the body `{ c: 1, b: { OWNER_w: "x", zz: 1 } }`, the check ran 3 times on 0.19.0, 4 on 0.20.0, and
  runs 3 again. Over 60,000 generated requests, the runs removed were 787 checks and 121 constructor
  defaults, and no decoder or decoding default. The reads that can decide stay, as the [input
  reference](https://viell-dev.github.io/slop-effect-schema-http/schema-input#a-key-no-member-states-is-stripped-as-a-struct-strips-it)
  describes, so such a key can still run a schema's steps more often than its absence: the strict
  pass reads the value as given where the read without those keys fails, a reading that fails is
  tried again without them, and under such a schema a value that holds an object or list with no
  fields at any depth once those keys are left out, or bytes such as a `Uint8Array`, is still
  constructed both ways. This changes no request's outcome or message unless a check or default
  depends on how often it runs. In the example above, a check that throws on its fourth run ended
  preparation with a defect on 0.20.0 and lets the request send again, as on 0.19.0. Under a `oneOf`
  query group, a constructor default that returns `id-${runs}` sent `id=id-2` on 0.20.0 and sends
  `id=id-1` again.
- Send a `Schema.Error` or `Schema.TaggedError` body again, in most schemas
  ([#350](https://github.com/viell-dev/slop-effect-schema-http/issues/350)). Since 0.20.0 such a
  body was refused with `The schema cannot keep this Error as an object`, whether the caller gave
  the class's instance or plain data that fits it; 0.19.0 sent it. With
  `class Failed extends Schema.Error<Failed>("Failed")({ id: Schema.Number }) {}`,
  `{ held: { id: 1 } }` and `{ held: new Failed({ id: 1 }) }` under `held: Failed` send
  `{"held":{"id":1}}` again. That holds at the root, in a field, a list, a nested struct or another
  class's field, through a suspension, beside a union of structs, and in a union whose other members
  could not have built what the class writes. The class's codec writes its fields, not what an
  `Error` holds besides them. The same fix sends a class encoded on to a record, and a
  `Schema.Class` whose instance holds no field and writes itself with `toJSON`, which was refused
  with `The schema cannot keep the content of this value as an object`. It also sends plain data a
  codec reads into its own value, such as `{}` for a codec that writes a `Set` as a struct or a
  `Map` as a record. 0.19.0 refused the `Map` case too.

  Still refused as on 0.20.0, because something the caller gave would be lost:
  - a built-in or another class's instance that the class's fields read, such as
    `{ held: new Date(0) }` under an Error class whose fields are all optional, or
    `Object.assign(new Error("x"), { id: 1 })` under `held: Failed`, also where decoding returns one
    shared object for that position and another;
  - a value built to pass the class's check, such as a `Date` given the class's prototype, or a
    `Map`, an `Error` or a proxy that carries the class's marker. A value built from the class's own
    prototype that holds what its instances hold, such as an `Error` given an Error class's
    prototype, cannot be told from an instance and is sent as the class writes its fields;
  - a built-in that a declaration takes as its own and passes on to a struct;
  - a codec's own built-in where its struct or record could have rebuilt the object it writes, such
    as a `Date` holding a field `a` under a codec that writes `{ a: date.toISOString() }`
    ([#374](https://github.com/viell-dev/slop-effect-schema-http/issues/374));
  - an Error class's instance that holds a field its class does not state, in a union after a struct
    that reads it first, such as an instance of a class made with `Failed.extend` under
    `Union([Struct({ zz: optionalKey(String) }), Failed])`. 0.19.0 refused it too.

  The class is still refused, as on 0.20.0, in a union with a struct, a record or another class that
  could have built what it writes, such as `Union([Failed, Struct({ id: Number })])`. So is a value
  where the request's reading does not reach it: the class's instance inside another instance kept
  as given, as in a recursive class's instance, and the class's instance or plain data below a
  hand-written transformation, such as one that reads a `Set` as a list of the class.
- **Message change:** some requests the fix for
  [#350](https://github.com/viell-dev/slop-effect-schema-http/issues/350) leaves refused now name a
  different reason, or fewer fields. Only requests that refused change; every request that sent
  sends the same bytes.
  - A refusal names only the positions where the class's fields, or a codec, read a value that was
    not plain data or the class's own instance. With an Error class `Soft` whose fields are all
    optional, `{ a: new Date(0), b: {} }` under `Struct({ a: Soft, b: Soft })` names `["a"]`, where
    0.20.0 also named `["b"]`.
  - Beside `Record(String, Number)`, `{ held: { id: 1 } }` under
    `held: Union([Failed, Record(String, Number)])` now reads
    `The schema cannot keep this Error as a record`, not `as an object`.
  - Under a union of a codec that writes a `Map` as a record and a struct, some plain data that is
    refused anyway, such as an object holding a symbol field in a field, now reads
    `The schema cannot keep this Map as an object`, not `as a record`.
  - A `Schema.Error` or `Schema.TaggedError` body that holds what its writer cannot write now
    refuses with the writer's own error in place of that `SchemaError`. Examples are a symbol field
    or a `Map` in a field of `Schema.Unknown` (`HttpBodyError`), and a nested object in a query or
    header field (`InvalidRequest`).
- **Message change:** a native `Option` refused because the whole value is read on its encoded side,
  where an open payload such as `Schema.Any` would take the wrapper itself, is now named at the
  wrapper with the library's own message
  ([#351](https://github.com/viell-dev/slop-effect-schema-http/issues/351)). With `n` written as
  `wire_n`, `Struct({ held: OptionFromNullOr(Schema.Any), n: String })` given
  `{ held: Option.some({ a: 1 }), wire_n: "x" }` read `Expected no excess property at ["wire_n"]`,
  which calls the caller's own wire name excess; it now reads
  `The schema cannot keep this field with the rest of the value at ["held"]`. The same holds for a
  wrapper under a renamed field's wire name, below a renamed parent, and in a parent, a list, a
  record or a union, at the wrapper's own path. Where a field's own read refuses a wrapper, as a
  list of `OptionFromNullOr(Schema.Any)` given `[Option.none(), null]` does, only that field's
  wrappers are named, and another refused wrapper such as `held` is named once that field is fixed
  ([#387](https://github.com/viell-dev/slop-effect-schema-http/issues/387)). Another error in such a
  value, such as `Missing key` for a required field left out, is reported once the wrappers are
  fixed. A valid `None` elsewhere in the value, such as in a `Schema.Option` field, is not named,
  and a wrapper held behind an accessor, which the library does not run to find it, names the whole
  value. The earlier text came from the library's strict read, whose options Effect also gives the
  schema's own steps, and no reading with the request's own options reads such a value, so the
  wrapper is named without reading anything again. Where the encoded payload cannot take the
  wrapper, as with `OptionFromNullOr(Struct({ a: Number }))`, the request's own reading still
  reports `Missing key at ["n"]`. Every request that refused still refuses before dispatch with the
  same error class, every request that sent sends the same bytes, and this change does not alter how
  often a schema's decoders, checks and defaults run. Code that matches the text of these refusals
  needs updating.

## 0.20.0 — 2026-11-27

[What's in 0.20](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.20) gives each
breaking change with its migration.

- **Breaking:** read a `Some` through a configured `OptionFromOptionalNullOr`, such as
  `{ onNoneEncoding: null }`, and through codecs competing at one position that share one payload
  schema, such as `Union([OptionFromNullOr(Filter), OptionFromUndefinedOr(Filter)])` or
  `OptionFromOptionalKey(Filter)` beside `OptionFromNullOr(Filter)` where the payload has no
  encoding of its own, as `OptionFromNullOr` reads it
  ([#312](https://github.com/viell-dev/slop-effect-schema-http/issues/312)). With
  `Filter = Union([Struct({ owner }), Struct({ owner, limit })])`, `Some({ owner, limit, stray })`
  under a same-tag union, a list or another `Some` sent `limit` nowhere in 0.19.0, and elsewhere
  refused; it now sends `{ owner, limit }`. A key no member states is left out, so a key `a` beside
  a field `value` and a field only a member ruled out by a literal tag states are now left out, as
  through `OptionFromNullOr`, where a development build refused them; 0.19.0 sent the outer `a` in
  their place. A payload a check changes after the clean is still refused. Codecs competing with
  different payload schemas keep 0.19.0's reading, which can still leave out `limit` beside a stray
  key, and so can a configured codec inside another `Some` where the strict attempt fails for
  another reason. When the cleaned attempt fails, a configured codec's checks now run as often as a
  built-in codec's.
- **Breaking:** refuse a built-in that a struct rebuilds from its own fields
  ([#316](https://github.com/viell-dev/slop-effect-schema-http/issues/316)), as 0.19.0 does for
  records. For example, `{ held: new Date(0) }` under `held: Struct({ a: optionalKey(String) })`,
  `NullOr` of it or `OptionFromNullOr` of it sent `{"held":{}}`. It now fails with
  `The schema cannot keep this Date as an object at ["held"]`. Under a plain struct Effect's own
  encoding also sends `{}`, so this refuses what Effect would send; under an Option codec Effect
  refuses too. A `Map`, `Set`, `RegExp`, `Error`, `URL` and the other values the record check
  refuses are refused the same way. Class instances with fields, typed arrays, an `Option.some`, a
  `Result` and plain objects are read as before, by their own fields, and an empty struct keeps the
  value as given. Convert the value to plain data first. The refusal applies where the struct is
  read on its own. Beside a union of structs, below a rename, through a suspension, with a
  constructor default, or as an `Option.some` payload, the built-in can still be sent as `{}` or as
  the struct's defaults, as on 0.19.0
  ([#330](https://github.com/viell-dev/slop-effect-schema-http/issues/330)).
- Run a schema's decoders and checks as often as before the message change below
  ([#317](https://github.com/viell-dev/slop-effect-schema-http/issues/317)). That change decoded the
  value an extra time wherever the constructor could not keep all of it, even where no route used
  that read. A field or union member read field by field, a list in one, and a union beside another
  query or header group ran an effectful decoder or check more often as a result, including where
  the request was sent. Defaults ran as often as before, and the change's messages stay as they are.
  No release carried the extra runs. A value that holds a key the schema does not state can still
  run a check once more than on 0.19.0
  ([#331](https://github.com/viell-dev/slop-effect-schema-http/issues/331)).
- **Message change:** say why a refused field cannot be kept, and name the field at fault, where the
  field's names or place, or a reading with the request's own parse options, shows why
  ([#275](https://github.com/viell-dev/slop-effect-schema-http/issues/275)). Every request that
  refused still refuses before dispatch with the same error class, every request that sent sends the
  same bytes, and a schema's decoders, checks and defaults run as often as before, apart from
  [#331](https://github.com/viell-dev/slop-effect-schema-http/issues/331); only the messages and
  paths below change, and every other refusal reads as before. Code that matches the text of these
  refusals, such as `The schema cannot keep this field with the rest of the value` or
  `Missing key at ["limit"]`, needs updating. With `limit` written as `page_size`,
  `{ limit: 5, page_size: "6" }` now reads
  `This field is given under both "limit" and "page_size"; give it under one name`. Items of a list,
  tuple or record on different sides read
  `The items of this field's list or record use different sides; give every item on one side`, and a
  built-in such as a `Map` where a record would rebuild it reads
  `The schema cannot keep this Map as a record`. A decoded-named value the decoded side refuses,
  such as `{ limit: "x" }`, reads that side's own error, `Expected number at ["limit"]`. Beside a
  Void, `{ extra: { a: "x" }, filter: { page_size: "05" } }` under
  `extra: Union([Void, Struct({ a: Number })])` names only `["extra"]["a"]`, with `Expected number`,
  and no longer the valid `["filter"]["page_size"]`, which the reading read under `limit`. Where the
  value also holds a key the schema does not state, the request's own reading, which strips that
  key, can name a wire-named value it refuses: `{ page_size: "many", stray: "1" }` reads
  `Expected a finite number at ["page_size"]`. Otherwise a wire-named value the encoded side refuses
  keeps its earlier message, `Missing key at ["limit"]` for a required field and
  `The schema cannot keep this field with the rest of the value` for an optional one, and every
  other field a refusal cannot keep is still named, with the generic message where nothing more is
  known. A refusal stores no value the caller gave and adds none to its messages, including Effect's
  `got …` text; a message the schema's author wrote is shown as written, as on any other schema
  failure, so a refusal can now show text such as `Rejected <value>` where the generic message
  stood.
- **Breaking:** refuse a native `Option` wrapper when an unwrapping codec would otherwise read it as
  the encoded payload. For example, `Some({ a: 5, b: "keep" })` now reports `["held"]["value"]["a"]`
  when `held` wraps a struct with optional string fields `a` and `b`. Previously it could send
  `{"held":{}}`. This also covers hand-written codecs and open payload schemas such as `Any` and
  `ObjectKeyword` ([#309](https://github.com/viell-dev/slop-effect-schema-http/issues/309),
  [#319](https://github.com/viell-dev/slop-effect-schema-http/issues/319)). Beside an encoded
  sibling, a struct now reads its fields one by one, so a valid `Some` or `None` keeps its value:
  `{ held: Some({ a: "a", b: "keep" }), count: "2" }` under `count: FiniteFromString` sends
  `{"held":{"a":"a","b":"keep"},"count":"2"}`, where 0.19.0 sent `{"held":{},"count":"2"}`, and a
  hand-written `Struct({ value: optionalKey(P) })` codec decoded to `Option(P)` sends what it writes
  ([#318](https://github.com/viell-dev/slop-effect-schema-http/issues/318)). A union of whole
  structs can still refuse there, and under a `oneOf` that lists the Option's struct before one that
  reads `held` as a plain struct, a `None` now refuses as ambiguous where 0.19.0 sent `{"held":{}}`;
  in the other order it refuses because the plain struct cannot keep it. Under a `Schema.Class`, and
  as an item of a list, tuple or record, the fields are not read one by one, so the encoded sibling
  is refused, naming it, where 0.19.0 sent `{"held":{}}`. Reading field by field runs the fields'
  decoders and checks again after the whole read, as the other recovery routes do. Supply the
  enclosing value and its siblings on their decoded side, or give the encoded payload or absence
  directly at the Option's wire position. The #309 refusal also holds below a struct with renamed
  keys: with `held` renamed to `wire_held`, a `Some` or `None` given at `wire_held`, or beside a
  renamed sibling or below a renamed ancestor on the encoded side, including through a suspension, a
  recursive schema, a nested rename, a renamed class, or a list or union below that ancestor, with
  the exceptions the [active
  limits](https://viell-dev.github.io/slop-effect-schema-http/schema-input#active-limits-and-recovery)
  list ([#327](https://github.com/viell-dev/slop-effect-schema-http/issues/327),
  [#328](https://github.com/viell-dev/slop-effect-schema-http/issues/328)), now refuses where 0.19.0
  sent `{"wire_held":{}}`, and a record payload there refuses where 0.19.0 sent
  `{"wire_held":{"value":{...}}}`. The refusal can read `Missing key` at the decoded name
  ([#313](https://github.com/viell-dev/slop-effect-schema-http/issues/313)); give the field on its
  decoded side, as `held`, or its encoded payload at `wire_held`
  ([#321](https://github.com/viell-dev/slop-effect-schema-http/issues/321)).
- Tell the author of a provider that writes bytes to refuse a header name that is not a token, and a
  NUL in a header value, as well as a carriage return or line feed
  ([#302](https://github.com/viell-dev/slop-effect-schema-http/issues/302)). A colon in a name such
  as `x:a` ends it early, so the server reads the field `x` with the value `a: b`. `fetch` and
  `node:http` already keep these off the wire. The library itself still passes them on. This is
  documentation only.
- **Breaking:** refuse a fieldless plain object or list when multiple members of its `oneOf` read it
  ([#276](https://github.com/viell-dev/slop-effect-schema-http/issues/276)). For example, `{}` fails
  with `Expected exactly one member to match` beside Void and an optional-field struct, or beside
  two optional-field structs, even if one has a constructor default. An enclosing `anyOf` or `oneOf`
  can read the whole input through a different member. In these cases, the wire can now contain `{}`
  or `[]` where 0.19.0 sent a defaulted object or `null`, or a field containing `{}` where 0.19.0
  omitted it. The writer still makes its own member choice. An enclosing `oneOf` can also refuse at
  its own position if its writer finds multiple matches. Supply a value only the intended member
  accepts, or use `anyOf` for first fit. Ambiguity can raise `SchemaError` where callers previously
  handled `InvalidRequest` or `HttpBodyError`, including for an omitted or stacked query or header
  group. For objects with an undefined-valued key, enclosing `oneOf` order or a stray key in an
  opaque sibling can still affect whether a JSON field is sent as `null` or `{}`
  ([#310](https://github.com/viell-dev/slop-effect-schema-http/issues/310)).
- Prepare an all-undefined field the same way when an opaque neighbour has an unstated key
  ([#307](https://github.com/viell-dev/slop-effect-schema-http/issues/307)).
- Leave out unstated keys in a plain `Some` payload where one built-in unwrapping codec exposes it
  and the whole strict read and write succeed
  ([#292](https://github.com/viell-dev/slop-effect-schema-http/issues/292)). This includes scalar
  alternatives, suspensions, renamed struct parents and plain inputs to a stated class. See [schema
  input
  limits](https://viell-dev.github.io/slop-effect-schema-http/schema-input#active-limits-and-recovery)
  for opaque or ambiguous positions and custom writers.
- **Breaking:** keep a visible payload's own `value` separate from the `Some` wrapper
  ([#299](https://github.com/viell-dev/slop-effect-schema-http/issues/299)). For example,
  `Some({ value: { a: "inner" }, a: "outer" })` keeps `value.a` as `"inner"` where a union member
  states it. An opaque or ambiguous unwrapping position now refuses the collision at the overlapping
  path where it used to send a replacement. Remove the unstated outer key or supply the encoded
  value at the Option's position.
- **Breaking:** an opaque or ambiguous Option position can now refuse an unstated payload key when
  the payload schema states a field called `value`, even if the previous body kept `value` intact.
  This includes a native `Some` supplied as a struct beside an Option alternative. Remove the
  unstated key, rename the payload's `value` field, or use a visible `OptionFromNullOr`. For the
  struct case, supply a plain object.
- **Breaking:** preserve wider members inside unwrapping Option codecs on a loose write
  ([#308](https://github.com/viell-dev/slop-effect-schema-http/issues/308)). A class instance
  elsewhere in the body can force a loose write. The payload writer can now keep wider fields in
  nested Options and renamed payloads, including configured `OptionFromOptionalNullOr` with a
  renamed parent and a same-tag or list payload. A union member that writes one field under
  another's name no longer wins those cases. The loose read comparison also checks codecs that
  expose the same payload directly or in a single field, and unwrapping codecs followed by encoding
  middleware. A wider field in an exposed payload that used to cause a refusal or be dropped can now
  be sent. Preparation can also refuse naming a field the read could not keep.
- **Breaking:** a request that 0.19.0 refused at a class instance beside a struct
  ([#274](https://github.com/viell-dev/slop-effect-schema-http/issues/274)) or at a field in an
  unwrapping codec can now be sent. Elsewhere in that request, `Schema.Option(X)` still uses
  Effect's first-fit member selection, which can leave out a field held by a wider member. Bind the
  intended member of `X` directly or validate the resulting representation when that field is
  required ([#312](https://github.com/viell-dev/slop-effect-schema-http/issues/312)).
- Checking visible payloads in unwrapping codecs adds preparation work. The 20,000-row measurements
  cover strict and loose writes, tagged Option payloads on the loose route, and controls without
  Options. [#298](https://github.com/viell-dev/slop-effect-schema-http/pull/298) records the medians
  on Effect 4.1.5 and 4.0.7.
- **Breaking:** preserve a stated payload field such as `limit` where a narrower choice used to drop
  it in a tagged, nested or list payload
  ([#305](https://github.com/viell-dev/slop-effect-schema-http/issues/305)). If an unrelated strict
  failure forces a relaxed route that loses the field, preparation can now refuse naming it. It can
  also refuse a same-tag payload when no member holds every stated field, even without another
  strict failure. Remove the keys that prevent the strict attempt, or bind the intended union member
  directly.
- **Breaking:** a visible `Some` leaves out a field stated only by a member ruled out by a literal
  discriminator such as `kind` or `version`, as a bare payload does. This used to refuse naming that
  field. Validate the intended variant explicitly if you require that refusal.
- A refusal can name different fields. When the strict attempt on a cleaned `Some` fails, the
  original reading supplies the diagnostic.
- **Breaking:** a wire name such as `page_size` inside a nested `Some` can now be refused at
  `["held"]["value"]["inner"]["value"]["page_size"]` where it was silently dropped. Give the decoded
  name `limit` inside the `Some`, or supply the encoded value at the Option's position.
- Write a class instance through its class beside a struct that would strip it
  ([#274](https://github.com/viell-dev/slop-effect-schema-http/issues/274)). Under
  `Schema.Union([Filter, Counted])`, where `Filter` is a struct and `Counted` a `Schema.Class` whose
  instances hold a member of their own, a `Counted` instance refused with `SchemaError` and now
  sends `{"a":"item"}`, as it already did with `Counted` first. So does a class with renamed fields:
  under `Schema.Union([Filter, Counted.pipe(Schema.encodeKeys({ a: "A" }))])` the instance sends
  `{"A":"item"}` at the root, in a field or a list item and under a field its parent renames, and
  renamed fields inside an instance are written under their wire names too. It still refuses where
  the class cannot write the instance whole, as where a field is invalid or the instance holds a
  field only `Filter` states, and where any other field there, renamed or not, is written under the
  same wire name, as a field with an encoding default can be. The instance is written strictly once
  rather than twice. See the breaking entry above for requests that also contain `Schema.Option(X)`.
- Wait up to eight minutes, not five, for npm to show a published version and its attestations
  before publication verification fails
  ([#288](https://github.com/viell-dev/slop-effect-schema-http/issues/288)). 0.19.0's upload needed
  about 250 seconds before its version appeared. The publication and read-only verification jobs
  allow 12 and 10 minutes. This is release tooling and does not change the package.

## 0.19.0 — 2026-11-26

[What's in 0.19](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.19) gives each
breaking change with its migration.

- `Body.urlEncoded` takes a record of fields, field pairs and `URLSearchParams` in its type, as it
  already did at run time, so `Body.urlEncoded.pipe(Body.encodeSchema(schema))` type-checks for a
  schema whose encoded side is such a record. New types `UrlEncodedInput`, `UrlEncodedRecord` and
  `UrlEncodedValue` describe it.
- `Response.UnexpectedResponse` and `Response.DecodeError` have messages that give the status, so an
  uncaught failure no longer prints only its tag. Neither repeats a header, the body or anything
  from the cause. A query or header refusal for an output that is not a field record or pairs adds
  what is wrong with it, such as the position of a malformed pair.
- **Breaking:** read query and header arrays of pairs by position through name collection, declared
  defaults and serialization
  ([#242](https://github.com/viell-dev/slop-effect-schema-http/issues/242)). For example, a
  null-prototype `[["k", "v"]]` kept by `Schema.Struct({})` now writes `?k=v` instead of `?0=k&0=v`.
  Repeated value arrays also use their positions. An array with a custom iterator or mapping method
  now writes its positional values. One-shot iterators such as `new Map([["k", "v"]]).entries()` are
  read once and now write their fields. A non-callable iterator property leaves a record readable.
- **Breaking:** refuse malformed field pairs with a typed `InvalidRequest` before dispatch
  ([#236](https://github.com/viell-dev/slop-effect-schema-http/issues/236)). A cast-only pair array
  must have length two and a string name. Iterable groups must also yield arrays of that form.
  `UrlEncoding.queryEntries` and `Transport.entries` now throw `TypeError` on `[["k", "v", "x"]]`
  and `["ab"]`. The query helper also refuses `[["k"]]` and `[[1, "v"]]`. Malformed iterator
  protocol results follow the same error rules. A refusal names the pair's position, and one of a
  header value that is not text names its field. Bindings report invalid field values as
  `InvalidRequest` with their validation cause. Caller exceptions during schema field writing
  propagate as defects.
- **Breaking:** refuse unsupported encoded query values before dispatch
  ([#255](https://github.com/viell-dev/slop-effect-schema-http/issues/255)). For example,
  `{ b: { x: 1 } }` used to send `[object Object]`. Query fields accept scalars and flat lists of
  scalars. A binding reports `InvalidRequest` naming the field for an unsupported value, including
  an object other than a `Date`, a function, a symbol, or a nested list. The direct
  `UrlEncoding.queryEntries` helper throws `TypeError`. Both forms of `Request.setQuery` and
  `Request.appendQuery` throw `TypeError` when applying an edit with an unsupported fixed value. A
  computed value that returns a list fails with `InvalidRequest` during preparation.
- **Breaking:** write `Date`s using their native timestamp. Dates from another realm now use ISO
  text. Own formatting methods have no effect, and invalid dates write the literal `Invalid Date`.
- **Breaking:** JSON request bodies refuse lossy representations with a field path
  ([#256](https://github.com/viell-dev/slop-effect-schema-http/issues/256)). For example,
  `{ v: NaN }` no longer writes `{"v":null}`, `{ v: [undefined] }` no longer writes `{"v":[null]}`,
  and `{ v: new Map([["k", "v"]]) }` no longer writes `{"v":{}}`, through `Body.json` or an open
  schema. The writer also refuses functions, symbols, defined enumerable symbol fields, an array's
  own fields beside its positions, and objects whose content is not in their own fields: built-in
  collections, binary data, `RegExp`, `Error`, `URLSearchParams`, `FormData`, `Headers`, `Blob`,
  `File` and boxed symbols, and a box's own fields, so
  `Object.assign(new Number(5), { unit: "kg" })` no longer writes `5`. Plain objects, class
  instances and values with `toJSON`, such as `Option` and `DateTime`, write as before, and an
  invalid `Date` still writes `null`. The checks use the result of `toJSON` and report
  `HttpBodyError`, as nesting beyond the engine's own `JSON.stringify` limit still does; they add no
  nesting limit of their own. A schema can still refuse first with `SchemaError`. Exceptions from
  caller getters, proxies and `toJSON` now propagate as defects. The writer now reads enumerable
  symbol-keyed fields, including getters, to see whether they supply a value. It does more work than
  `HttpBody.json`. On Node 24 a large body takes about three to four times 0.18.0's encoding time.
  On Node 26, whose native JSON is much faster, it takes about six to eight times as long: 10,000
  rows take 0.9 ms on 0.18.0 and 5.75 ms here. Many empty objects or arrays cost more, as the cost
  table in [#260](https://github.com/viell-dev/slop-effect-schema-http/pull/260) records.
- **Breaking:** refuse a built-in that an open schema rebuilds from its own fields
  ([#261](https://github.com/viell-dev/slop-effect-schema-http/issues/261)). For example, a `Map` or
  a `Date` as the body of `Schema.Record(Schema.String, Schema.Unknown)` or `Schema.ObjectKeyword`
  wrote `{}`. It now fails with `SchemaError`, as does an instance with no fields of its own that
  writes itself with `toJSON`, such as a `URL`. Typed arrays, boxed strings and class instances with
  fields are written as before. Records in query and header groups refuse the same values.
- **Breaking:** form writers refuse values they would silently skip, with `HttpBodyError` naming the
  field ([#256](https://github.com/viell-dev/slop-effect-schema-http/issues/256)). For example,
  multipart no longer sends only `extra=keep` for `{ v: 1, extra: "keep" }` through an open
  `Schema.fromFormData`. Use text or a schema that encodes values to text. The refused values
  include numbers, `null`, a `Date`, an `undefined` list item, symbol fields, a list's own fields
  beside its positions, and objects whose content is not in their fields, such as a `Redacted`
  value. Circular form data used to exhaust the stack as a defect and is now refused too. An empty
  list or plain object still writes no entries. `Body.formData` refuses a value that is not a form,
  recognizing one by its `FormData` tag and `append` method, so a form from another realm or
  implementation is sent as it is. `Body.urlEncoded` still reads a plain record, field pairs or
  `URLSearchParams` passed from JavaScript as Effect's `UrlParams.fromInput` does. It refuses a
  value that reading would drop or write as something else, such as `{ k: null }`, which wrote
  `k=null`, a `Date`, which wrote nothing, an object in a list, which wrote `[object Object]`, or
  `undefined` in a list, which was skipped while the rest was written, and malformed pairs. A
  number, bigint or boolean in `UrlParams` pairs, which used to fail as a defect, writes its text.
  `Body.formData`, `Body.urlEncoded` and every `Body.encodeSchema` encoder now have `HttpBodyError`
  in their error type.
- **Breaking:** `Body.text`, `Body.bytes` and `Body.empty` refuse what they cannot write, with
  `HttpBodyError` ([#256](https://github.com/viell-dev/slop-effect-schema-http/issues/256)). A value
  that is not a string, such as an object passed through `Body.encodeSchema(Schema.Any)`, used to
  write `[object Object]`. A value that is not a `Uint8Array` reached the client as it was, and a
  value given to `Body.empty` was dropped. These codecs, and requests and operations that use them,
  now have `HttpBodyError` in their error type.
- **Breaking:** query and header writers refuse own enumerable symbol fields with defined values,
  and own fields beside the positions of a value list, a pair list or a pair
  ([#256](https://github.com/viell-dev/slop-effect-schema-http/issues/256)). For example,
  `{ k: Object.assign(["a"], { extra: "keep" }) }` no longer writes `?k=a`. A record whose defined
  enumerable `Symbol.iterator` field cannot be called is refused instead of being read as a record.
  Bindings report `InvalidRequest` when the writer refuses and `SchemaError` when a string-indexed
  schema loses a supplied symbol, whether it constructs or decodes the group. The public entry
  helpers and object forms of `Request.setQuery` and `Request.setHeader` throw `TypeError`. Iterable
  group outputs still write their pairs.
- **Breaking:** a supplied symbol field that Effect's own schema reading drops from a body is
  refused with `SchemaError`
  ([#256](https://github.com/viell-dev/slop-effect-schema-http/issues/256)). A string-indexed record
  drops one whether it constructs or decodes the value, including such a record inside a class's
  fields, and so does a link whose encoded end is such a record. A symbol key the schema declares is
  written as the schema chooses, and one at a class's root is stripped as a struct strips any
  undeclared key, as before. `Body.jsonSchema` of `Schema.ObjectKeyword` drops symbol fields from
  the top-level object and an array's own fields beside its positions, because its canonical JSON
  codec copies only string fields and positions.
- **Breaking:** make each field account for what it was given when preparation reads a value field
  by field ([#241](https://github.com/viell-dev/slop-effect-schema-http/issues/241)). Under
  `Schema.Struct({ n: Schema.FiniteFromString, items: Schema.Array(Filter) })`, where `Filter` maps
  `limit` with a constructor default of 25 to `page_size`, `{ n: 1, items: [{ limit: "x" }] }` sent
  `{"n":"1","items":[{"page_size":"25"}]}`. The parent's constructor filled the default for the
  field the list's reading dropped. Such a field now refuses with `SchemaError`, naming it as the
  same value at the root does, in bodies and paths and at any depth: struct, list, tuple, record and
  union fields. The all-encoded `{ n: "1", items: [{ page_size: "many" }] }` refuses too, and so
  does `{ page_size: "many" }` in a field `Union([Filter, Cursor])` whose `Cursor` would read it as
  an empty object. A field whose own constructor would drop a supplied name is read by its decoder
  strictly, then field by field, so `{ page_size: "05" }` beside a value that the strict pass
  refuses now writes `5`, where 0.18.0 wrote `25`. A decoding default no longer stands in for a
  field that a field's loose decoder stripped, and a field given under both its names, such as
  `{ page_size: "3", limit: 5 }`, now refuses there; 0.18.0 sent `5`. A key a field's decoder adds
  is not counted as the caller's. A union field takes its first member reading that keeps
  everything, and the parent is built strictly first, so it keeps that member. Under
  `Union([Filter, Word])`, where `Word` reads `page_size` as text, `{ page_size: "05" }` beside a
  sibling that only the relaxed write can send now writes `5`, and `"many"` is sent as the word it
  is; 0.18.0 wrote `25` for both. These checks apply where a field's value is plain data: a list, or
  an object of no class, holding only own data properties, none named after an `Object.prototype`
  member, under a schema that names no such field or wire name. A value held behind an accessor, a
  class instance, and a schema that uses such a name read as before.
- **Breaking:** stop the write fallback from taking a later union member that drops a supplied field
  ([#250](https://github.com/viell-dev/slop-effect-schema-http/issues/250)). With
  `Note = Schema.Struct({ title: Schema.String, meta: Schema.Unknown })` and
  `Title = Schema.Struct({ title: Schema.String })`, `Union([Note, Title])` sent
  `{ title: "a", meta: new Date(0) }` as `{"title":"a"}` in a JSON body. It now fails with `Note`'s
  own `Expected JSON value at ["meta"]`, as `Note` alone does. The same holds with Void before or
  after `Title`, inside a field or list, through grouped and suspended unions, with a decoding
  default on `meta`, beside a member that writes another field under the name `meta`, and for a
  member whose encoded check fails in query, header, form and path bindings. It also holds through
  enclosing structs, lists and records, elements after a rest, suspended members, a nested union
  that fails its own check or one-of rule, and one object given to two fields. The fallback write
  selects members by kind and literal tags as the installed Effect does, so a member Effect rules
  out never runs. It notes which member wrote each value and never decodes what it sends, and checks
  only plain data, as for #241; elsewhere a value is written as before. A struct that states no
  field keeps every key. A field another stacked schema takes is still not lost, and a refusal names
  the field none took. A choice Effect makes after middleware or a transformation on the union
  itself is still the schema's own, as is a union whose only other member is an opaque declaration.
- **Breaking:** keep the keys an empty struct member holds beside members that state fields, in
  either order and at any depth (#249). `Union([A, Schema.Struct({})])` with
  `A = Schema.Struct({ a: Schema.String })` now sends `{ a: "x", z: 1 }` as `{"a":"x","z":1}`, where
  0.18.0 sent `{"a":"x"}`, and `Union([Filter, Schema.Struct({})])` sends `?tag=a` for
  `{ tag: "a" }` instead of the stated member's default `?page_size=25`. When both members keep the
  value, member order still decides: `Union([Schema.Struct({}), Filter])` sends `{ limit: 5 }` as
  `?limit=5`. `Schema.Unknown`, `Schema.Any` and `Schema.Object` keep a key below a stated member in
  the same way (#143), and an empty `Schema.Class` does for a value that is not a list.
  `Union([Schema.Struct({ b: A }), Schema.Unknown])` sent `{"b":{"a":"x"}}` for
  `{ b: { a: "x", z: 1 } }` and now keeps `z`. A value middleware reads keeps 0.18.0's reading. A
  class instance the empty struct keeps reaches a path renderer as the same instance, except that an
  inherited accessor a stated member names makes it a plain copy, and so does a key set to
  `undefined` beside fields those members all state
  ([#264](https://github.com/viell-dev/slop-effect-schema-http/issues/264)). What the empty struct
  keeps goes to the writer as given, and the writers refuse a kept value they would leave out or
  replace, as for any value: a symbol key, `NaN` or a BigInt in a JSON body is `HttpBodyError`, and
  a header value that is not text or an object in a query is `InvalidRequest`. In a stacked query or
  header group, such a union bound after a schema that states the field writes the caller's value in
  its place: `Count = Schema.Struct({ z: Schema.FiniteFromString })` stacked before
  `Union([A, Struct({})])` sends `{ a: "x", z: "05" }` as `?a=x&z=05`, where 0.18.0 sent `?z=5&a=x`.
  Bind the stated member directly, or bind the union first, to keep its reading. See the [migration
  note](https://viell-dev.github.io/slop-effect-schema-http/schema-input#a-union-keeps-what-the-caller-gave).
- **Breaking:** count only members that can read the caller's container during normalization and
  field-loss accounting (#243). A record or a struct that states a field holds none of a list's
  cells, and an array or tuple holds none of an object's keys, including schemas different parent
  members give one field. Beside `Schema.Record(Schema.String, Schema.Unknown)`,
  `[{ page_size: "05" }]` now writes `[{}]`, as the list member alone does, where 0.18.0 refused it.
  A numeric-keyed object beside an array or tuple member is read as its object member alone reads
  it, so beside an empty struct as well, `{ "0": { limit: "x", extra: 1 } }` keeps `extra`, which
  0.18.0 left out. This applies where every alternative at the value is a struct, a record, a list,
  a tuple or a class that states a field, `encodeKeys` renames and other same-shaped struct codecs
  included; a value beside an empty class, a declaration, an open schema, middleware or any other
  codec, and every value inside one, keeps 0.18.0's reading. So does a value beside a Void where
  this rule would leave every field the caller supplied unstated:
  `Union([A, Schema.Void, Schema.Array(A)])` refuses `{ 0: { a: "ok" } }` as 0.18.0 did, rather than
  sending `null`. A query or header schema that only a cast admits, with a list member that writes
  objects, now refuses with `InvalidRequest` from the field-pair check instead of a `SchemaError`.
- **Breaking:** built-in `Schema.Void` takes only `undefined`, `null`, and an object or list that
  holds nothing (#143). A union of any mode now keeps it in a member that can read it: a class, a
  suspended schema, and an empty struct after a Void among them, and in the field of a
  `Schema.Class`. `Union([Schema.Void, Schema.Struct({})])` sent `null` for `{ tag: "a" }` and now
  sends `{"tag":"a"}`, and a one-of union of Void and a struct no longer refuses the struct's own
  value as ambiguous with the struct first, or sends `null` for it with Void first. Where no member
  can, as for a Void of its own, in a field under either of its names, in a union of scalars, or a
  list whose only cell is hidden beside a struct, the request refuses with `SchemaError`, where it
  sent `null`. A scalar or a built-in is not its either: `Union([Schema.Void, Schema.String])` sent
  `null` for `"hello"` and now sends it. Nor is a list with a defined named field of its own: beside
  `Schema.Unknown`, the JSON writer then refuses that field with `HttpBodyError`.
- Keep a hidden or inherited list cell when normalization rebuilds the list beside `Schema.Unknown`,
  `Schema.Any` or `Schema.Object`
  ([#257](https://github.com/viell-dev/slop-effect-schema-http/issues/257)). With a non-enumerable
  first cell and a later cell holding a key set to `undefined`,
  `Union([Schema.Array(A), Schema.Unknown])` passed `[null, …]` to a path renderer; the rebuilt list
  now keeps the cell where the caller put it.
- **Breaking:** account for what every reading loses, so a default never takes the place of a
  supplied field ([#170](https://github.com/viell-dev/slop-effect-schema-http/issues/170),
  [#258](https://github.com/viell-dev/slop-effect-schema-http/issues/258),
  [#259](https://github.com/viell-dev/slop-effect-schema-http/issues/259)). This replaces 0.18.0's
  proofs, which the shape of a schema had to allow, with one check on the values each route made. It
  applies at the root as in a field, at any depth, on plain data:
  - A decoding default no longer stands in for a field the decoder strips. With `Page`, whose
    `limit` is renamed to `page_size` and has a decoding default of 30, `Schema.Array(Page)` sent
    `[{"page_size":"30"}]` for `[{ limit: "x" }]`, and `[{"page_size":"30"},{"page_size":"30"}]` for
    the valid `[{ limit: 5 }, {}]`. Both now refuse, naming `limit`.
  - A constructor default no longer stands in for an encoded alias beside a class, a recursive or
    suspended schema, in a record, or beside a member the schema alone cannot tell apart.
    `Struct({ f: Filter, c: Counted })`, where `Counted` is a `Schema.Class` with a member of its
    own, sent `25` for `f: { page_size: "05" }` and for `f: { page_size: "many" }`. It now sends `5`
    and refuses.
  - A field given under both its names refuses. `{ limit: 5, page_size: "6" }` sent `5`, or `6`
    beside an encoded-only item, and now refuses naming `page_size`.
  - A decoded name below a name the parent writes is no longer stripped. With `f` renamed to `w`,
    `Struct({ f: Filter })` sent `{"w":{"page_size":"25"}}` for `{ w: { limit: 5 } }`, or
    `{"w":{}}`, and now refuses naming `["w"]["limit"]`.
  - Input that 0.18.0 refused beside an `Option`, a `Date` or a class can now be kept, because a
    reading that keeps every visible field is found there too. A write that cannot be strict now
    writes each union, in a class's fields too, through its first member that holds the whole value.
    `Struct({ f: Union([Page, Counted]), c: Counted })` sent `{"f":{}}` for a `Counted` instance.
  - In a stacked group, a field another schema takes is still left to it, but not where this schema
    would send something in its place, under that name or under one the other wrote.

  Defaults, checks, decoders and their services can run more than once when a route loses a field.
  Keep the value unchanged until preparation ends, which nothing detects any more. Supply one side's
  names, one per field, to keep a reading. See [the
  rule](https://viell-dev.github.io/slop-effect-schema-http/schema-input#constructor-default-validation).
- A refusal names the innermost lost fields, so it no longer names a field beside one inside it
  ([#262](https://github.com/viell-dev/slop-effect-schema-http/issues/262)).
- Correct what the guides say about mixing sides, non-finite numbers, undefined fields, binary data
  and refusal messages. A wire name makes the whole object encoded, and list items share one side;
  `Schema.Number` writes `NaN` as `"NaN"`, so the JSON writer's refusal reaches only values a schema
  passes on unconverted; and a required renamed field reports a wrong wire-named value as a missing
  decoded key. The input reference now starts with a table of what each input sends, and Limits
  explains each refusal message.

## 0.18.0 — 2026-11-18

Read [What's in 0.18](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.18) for
the Void member, empty-struct, list and constructor-alias migrations and remaining limits.

- **Breaking:** keep or refuse visible fields that built-in `Schema.Void` would discard beside an
  object or list in a visible any-of request union, including nested any-of alternatives and
  annotated or checked Void (#143). The fallback writer keeps the guard. When a structural member
  cannot encode a supplied object or list, preparation fails with `SchemaError` if no other member
  can take it ([#250](https://github.com/viell-dev/slop-effect-schema-http/issues/250)). A leading
  Void keeps first-fit object reading in a union made up solely of Void and plain empty structs. A
  further kind of member, a check on an empty struct or grouping the union inside an enclosing
  guarded union removes that exception. Objects or lists with fields that decode to `undefined` can
  still use their writer. Populated defaults and objects with only undefined-valued keys can select
  a different member. Some mixed-side inputs refuse. Avoid Void as a standalone schema or beside
  only class-backed or opaque alternatives. Class fields, opaque or suspended values, encoded member
  unions, other union modes and custom discard transformations can still drop fields. See the
  [active
  limits](https://viell-dev.github.io/slop-effect-schema-http/schema-input#active-limits-and-recovery)
  for the exact scope.
- **Breaking:** preserve supplied keys during strict normalization when every candidate object at
  that value has no property or index signatures. This applies at any depth within a chosen union
  member. For example, a field read solely by `Schema.Struct({})` can send `{"e":{"tag":"a"}}` where
  0.17.0 sent `{"e":{}}`. A union mixing empty and stated object candidates at the same value
  retains its existing selection rules
  ([#249](https://github.com/viell-dev/slop-effect-schema-http/issues/249)).
- **Breaking:** stop schema-backed preparation's field-by-field fallback from copying a caller's
  list into an object keyed by its indexes (#237). Beside a record or struct member, as in
  `Union([Schema.Array(Plain), Schema.Record(...)])`, a list whose item its list member refused,
  such as `[{ limit: 5 }]`, went out as `{"0":{"limit":5}}`. Such a list now refuses before dispatch
  in paths, bodies and nested fields, and when a query or header group reads a list of pairs. A list
  given to a record, struct, or class can refuse with `Expected object` when the copy was its only
  successful route; 0.17.0 could send `{}`, a constructor default or a URL with no query for it.
  Beside such a record, `[{ page_size: "05" }]` now refuses too, where the list member alone strips
  the key (#243). Valid lists and objects, including objects with index-like keys, keep their
  results, and Effect's own readings, such as an empty `Schema.Class` building an index-keyed
  instance, are unchanged. A default replacing an invalid item under a parent read field by field
  (#241) and a pairs list with no iterator prototype written under its indexes (#242) remain open.
- **Breaking:** validate constructor aliases beside encoded primitive and array-shaped union
  alternatives (#170). An invalid encoded alias beside `Schema.FiniteFromString`,
  `Schema.NumberFromString` or another codec whose every link is a plain transformation of
  primitives now refuses before dispatch instead of being replaced by an optional constructor
  default. The same holds for an object cell beside an array or tuple member, as in the one-or-many
  `Union([Schema.Array(Filter), Filter])`, and for an array cell that reaches the union's one
  array-reading member while every other member refuses arrays. A guarded `Schema.Void` counts as
  refusing a list with a defined cell, so `Union([Schema.Array(Filter), Schema.Void])` now refuses
  `[{ page_size: "many" }]` where 0.17.0 wrote `null`. A grouped any-of member union reads as its
  flat union, so `Union([Schema.Array(Filter), Schema.Union([Cursor, Schema.Void])])` refuses that
  list too. A member union reused where its Void is unguarded, such as one value also placed under a
  `oneOf` union, gets that grouped proof at neither use, so an invalid alias only it would catch
  keeps the default, as on 0.17; build a separate member union for each use. A list mixing an
  encoded-only item with a decoded-only item there now refuses too; before, the valid alias was
  replaced by the default. An item supplying both names beside an encoded-only item is now read by
  its encoded name, so `[{ limit: 1, page_size: "02" }, { page_size: "25" }]` writes `2` where it
  wrote `1`. Valid values supplied on one side, omissions and the alternatives' own values keep
  their results. The proof stops at middleware-encoded alternatives, and for an array cell at a
  union with `Schema.Struct({})`, a second array-reading member or an encoded array reader; the
  schema's own selection still decides those inputs.
- **Breaking:** return a typed `InvalidRequest` when a query or header schema encodes a non-object
  group or a header record or ordered pair supplies a non-string value (#236). These calls could
  stop with a `TypeError` defect. Two cast-only header inputs that were written with number values
  now refuse too: a list of numbers such as `{ "x-count": [1, 2] }` and a pair such as
  `[["x-count", 1]]`. The input types already rejected both. For JavaScript and casts, direct calls
  to `Transport.entries` throw `TypeError` on those invalid header values.
- Update the development linters to ESLint 10.15.0 and typescript-eslint 8.73.0, whose patched
  `minimatch` requirements let the repository drop its `minimatch` override (#234). This is
  development maintenance; the published package is unaffected.

## 0.17.0 — 2026-11-16

Read [What's in 0.17](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.17) for
the nested primitive alternative migration and remaining limits.

- **Breaking:** treat an unencoded union of primitive alternatives, such as `Schema.Literals([...])`
  or `Schema.NullOr(Schema.String)`, like its flat members when validating constructor aliases,
  including inside a codec's closed object encoding view (#170). An invalid encoded alias beside
  such an alternative now refuses before dispatch instead of being replaced by an optional
  constructor default. A value mixing encoded-only and decoded-only items there now refuses too; on
  0.16 a valid alias in it was replaced by the default. Valid values supplied on one side, omissions
  and the alternative's own scalar values keep their results. Encoded unions and unions with any
  other member stay outside the rule.
- Develop and test against Effect 4.1.4 and its test helper. None of its changes touches the Schema
  or HTTP code the library reads, and the supported 4.0.7 peer floor is unchanged.
- Verify Effect 4.1.3 and its test helpers in development and the hostile suite (#142). Redirected
  responses rejected unread now release before failure classification on that peer; earlier peers
  retain the dependency limit. This is dependency verification and documentation maintenance, with
  no change to the library runtime, public API or supported 4.0.7 peer floor.

## 0.16.1 — 2026-11-10

Read [What's in
0.16](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.16#recover-validated-query-and-header-unions)
for the compatible validated-union recovery correction.

- Retain parent checks, encoding checks and context/default metadata during bounded stacked-union
  field-loss recovery (#143). Eligible query/header calls can recover a member that keeps the
  remaining fields without dropping validation. Read/write errors, group transforms, unsupported
  members and joint backtracking stay outside this search. Existing successes do not retry; newly
  recovered calls can repeat schema validation and effects.

## 0.16.0 — 2026-11-09

Read [What's in 0.16](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.16) for
the grouped constructor-alias repair and checked complete-side/decoded-mapping migration.

- **Breaking:** validate constructor aliases through eligible optional/nullable object alternatives,
  sparse own cells and exact native own iterator data (#170). Invalid aliases refuse before
  dispatch; valid encoded/decoded values and isolated omissions retain their controls. Whole
  decoding can newly refuse mixed-side values or change shared-text/conflicting-name selection.
  Distinct normalized declarations, arbitrary iterators and broader #143/#170 limits remain open.
- Keep unrelated release tooling locked during the full Effect peer-floor check (#193). Save the
  exact floor selections, reject any other manifest/lockfile change, then install the generated
  lockfile with `npm ci`. Exercise the procedure in required CI as well as release qualification.
- Use the repaired hostile-suite result gate during release qualification (#199). Selected skipped
  or failed cases are refused even when a passing control carries the same catalogue ID; dedicated
  lane selection is unchanged, and its regression fixtures run in the required suite check.
- Verify the downloaded release checker as well as the package in the final publication check
  (#197). Require the complete pair of checksum records and reject missing, duplicate, malformed,
  extra or mismatched entries. Describe the npm comparison as registry integrity metadata.
- Honor an empty result from a custom query renderer without calling it again with empty input
  (#196). Truly empty queries still receive one empty-input call; written query text and the order
  of separate generated runs remain unchanged. This is a compatible correction to the documented
  callback contract.

## 0.15.0 — 2026-11-09

Read [What's in 0.15](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.15) for
array-position and symbol-key migration, including newly exposed unsupported defaults.

- **Breaking:** retain actual array keys/length during input normalization. Inner field removal no
  longer compacts holes, drops hidden/inherited numeric cells or appends metadata as a phantom cell
  (#191). Successful sparse/hidden layouts can therefore change their encoded positions.
- Handle symbol and noncanonical index-looking metadata without numeric coercion (#189). Preserve
  ordinary object symbol identities and original string/symbol diagnostic paths; rebuilding does not
  invoke a caller iterator. Unchanged values retain identity.
- Removing accidental refusals/TypeErrors can expose existing #170 constructor-default losses:
  sparse invalid aliases with an inner stray and own-enumerable-iterator invalid aliases can now
  write generated defaults. Keep exact current/goal source/package/wire pins and checked migration;
  use validated decoded mappings for unsupported profiles. The constructor proof is not expanded.
- Preserve constructor/decoder, strict-success/fieldwise/writer-fallback priorities, public types,
  dependencies and opaque reading. Discover hidden/inherited positions only in structural array
  views without open/opaque alternatives; do not speculate from one Array alternative. Mixed views
  keep existing enumerable-child normalization. Broader #170/#143 limits remain active.

## 0.14.0 — 2026-11-09

Read [What's in 0.14](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.14) for
array/tuple validation and complete-side/decoded-mapping migration.

- **Breaking:** validate nested encoded-only fields through eligible dense array and tuple positions
  before an actual initial whole constructor replaces them with defaults. Stable own-data indices,
  unchanged strict-output length and one coherent caller/path/write establish the added whole
  decoding. Invalid covered values refuse before dispatch.
- Whole-array decoding can newly refuse runtime mixed-side input or change shared-text
  interpretation. Checked examples cover complete sides, named decoded mappings and the existing
  distinction between construction defaults and omission during ordinary decoding.
- Whole encoded reading can also change a neighboring dual-name item's winning value. A typed
  nonliteral `[{ limit: 1, page_size: "02" }, { page_size: "25" }]` changes from `1/25` to `2/25`.
  Qualify decoded-name priority by reading route; the broader conflicting-alias limit remains #143.
- Preserve original constructor/root/strict-success/fieldwise and writer-fallback priorities.
  Metadata executes no schema checks/defaults/thunks; construction is not replayed. Add mutation,
  service/interruption, finite-DAG/cycle, cyclic-extra and linear-reflection checks.
- Sparse/accessor/inherited/subclass/custom-iterator/changing arrays, array-shaped parent union
  members, transformed groups and unsupported phases remain under #170, alongside distinct
  declarations. Broader #143 remains separate.

## 0.13.0 — 2026-11-09

Read [What's in 0.13](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.13) for
parent-union nested validation and the whole-side/decoded-mapping migration.

- **Breaking:** validate nested encoded-only fields through finite closed untransformed parent
  unions when each declaring member uses the same field schema. Successful initial whole
  construction, original strict writing and one stable caller/output path establish whole decoding.
  Invalid supplied values fail before dispatch; valid mixed-side calls can newly refuse or acquire
  encoded interpretation for shared-type fields. Checked examples cover both consequences.
- Preserve the original schema, strict-success/root/fieldwise priorities, writer fallback and
  loss/sibling checks. Metadata runs no checks or thunks; whole decoding can repeat schema services
  and effects. Distinct declarations, arrays and other unsupported paths remain under #170.

- **Breaking:** exclude conflicting normalized field declarations inside direct object ancestors
  from the same proof. A 0.12 refusal can become a generated default again in 0.13, including
  numeric `1` / string `"1"` literal-Record declarations. This newly exposed kept-or-refused defect
  remains under #170; use validated decoded values or a validated decoded-name mapping.

- Allow five shared minutes for npm version/attestation visibility after measured propagation
  delays. Only HTTP 404 is retried; request caps, terminal verification failures, provenance guards
  and the one-upload rule are unchanged. Read-only recovery remains available.

## 0.12.0 — 2026-11-09

Read [What's in 0.12](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.12) for
nested encoded-default validation and the decoded-mapping migration.

- **Breaking:** validate an encoded-only field nested through finite closed, untransformed direct
  object ancestors when the original successful initial whole construction and strict writer would
  replace it with a default. A single stable caller path and actual output write establish whole
  decoding; invalid supplied input fails before dispatch. Valid aliases can newly refuse beside
  decoded-only common fields, or change shared-type fields to encoded interpretation when whole
  decoding succeeds. The checked migration covers both consequences.
- Preserve strict successes, existing root/fieldwise priority, writer fallback and loss/sibling
  certificates. Whole decoding can repeat schema checks and services; construction is not replayed.
- Cover deeper paths, terminal child unions, stable null-prototype/frozen/nonenumerable data,
  mutation, services and linear path-evidence validation. Parent unions, arrays and other
  unsupported proof routes remain tracked under #170.

## 0.11.0 — 2026-11-09

Read [What's in 0.11](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.11) for
fieldwise-default refusals and the whole-side/decoded-mapping migration.

- **Breaking:** refuse a supplied encoded-only root field lost to an optional constructor default by
  an actual successful final fieldwise route, including winning root union-member routes, after
  typed strict read failure and successful strict output under the existing stable closed-root
  proof. Retain the original refusal without replaying schema effects or reconstructing input. Valid
  aliases beside mixed common fields can also refuse. Existing whole/member routes, raw defaults,
  writer fallback and sibling coverage retain their behavior; nested and unsupported proof shapes
  remain separate limits ([#170](https://github.com/viell-dev/slop-effect-schema-http/issues/170)).

## 0.10.0 — 2026-11-09

Read [What's in 0.10](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.10) for
nested encoded input and the migration for helpers that assumed decoded nested names.

- **Breaking:** retain the whole encoded input shape when unchanged outer names hide nested renamed
  fields, including through lists, tuples, classes and generic bindings. Helpers using
  `Request.Input` must account for those encoded alternatives. Identical sides keep their existing
  concrete type; constructor input, nominal identity and discriminated alternatives are preserved.
  One-level field mixing, schema reading, validation and request bytes are unchanged
  ([#172](https://github.com/viell-dev/slop-effect-schema-http/issues/172)).
- Report registry verification phase attempts, last HTTP status and shared elapsed/remaining budget
  when visibility or requests fail, preserving the original cause and read-only recovery procedure.
  Verification deadlines, retries and integrity/provenance checks are unchanged
  ([#177](https://github.com/viell-dev/slop-effect-schema-http/pull/177)).

## 0.9.0 — 2026-11-09

Read [What's in 0.9](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.9) for the
encoded-default refusal, retained valid inputs and migration.

- **Breaking:** keep an encoded-only root field from being replaced by an optional constructor
  default after a typed strict read failure. Stable closed root names and actual successful
  constructor output under a successful strict write establish the retry through whole decoding;
  invalid input fails and valid stacked input retains actual sibling coverage. Strict successes and
  decoded/default omission routes keep their behavior. Ambiguous or unsupported shapes remain
  outside this bounded repair
  ([#170](https://github.com/viell-dev/slop-effect-schema-http/issues/170)).

## 0.8.0 — 2026-11-09

Read [What's in 0.8](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.8) for the
encoded-input type repair and the migration for helpers that assumed decoded names only.

- Retain encoded outer-object and union-member names when optional objects share a field but have
  different key sets. Direct and union bindings now accept valid encoded aliases in strict
  TypeScript. Helpers using `Request.Input` must account for that admitted shape; the runtime reader
  and bytes are unchanged ([#169](https://github.com/viell-dev/slop-effect-schema-http/issues/169)).

## 0.7.0 — 2026-11-08

Read [What's in 0.7](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.7) for the
closed-union generated-field refusal and migration.

- Refuse later raw edits replaced by generated fields through finite closed unions. Strictly empty
  input permits the proof across group encodings; unions with no group encoding retain same-name
  omission evidence beside nonempty input. Use the successful output without repeating schema
  callbacks. Explicit input and earlier raw defaults retain their behavior
  ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).

## 0.6.2 — 2026-11-08

Read [What's in 0.6](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.6) for
annotation-preserving union recovery and the earlier `0.6.0` migration.

- Keep the original annotations when trying an otherwise eligible whole-union alternative. Titles,
  descriptions and unfamiliar metadata no longer prevent a stacked selection from keeping its caller
  fields. Existing input priority, actual binding claims and successful evaluation paths remain
  unchanged; union-parent checks, context and encoding remain outside this recovery
  ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).

- Update the development formatter to mdrefine 0.8.1 without document or configuration changes
  ([#164](https://github.com/viell-dev/slop-effect-schema-http/pull/164)).

## 0.6.1 — 2026-11-08

Read [What's in 0.6](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.6) for the
patch's constructor-only recovery and the earlier `0.6.0` migration.

- Recover an otherwise-refused nested visible field beside a direct opaque declaration when all
  supplied fields fit a closed struct's constructor. The ordinary reader still runs first; new
  attempts preserve full input evidence, parent validation and whole-side priority, and accept only
  complete preservation. Existing successes retain their original path. Text and general
  encoded-side recovery remain outside this repair
  ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).

## 0.6.0 — 2026-11-08

Read [What's in 0.6](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.6) for the
consumer introduction, renamed-default migration and stacked-union recovery limits.

- **Breaking:** refuse a later raw query/header edit when strictly empty caller input and actual
  ordinary output prove that a closed object transformation generated the encoded field. Both
  endpoint name sets must be absent through the ordinary/null prototype, and any own key disables
  this additional proof. This covers empty renamed defaults without guessing a field map or
  repeating callbacks ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).
- Recover some previously refused group-level fields under eligible bare unions by retrying the
  whole schema with another member first, preserving the full input and reader priority. Actual
  per-applied-binding certificates must cover the losses and retain all earlier aggregate field
  coverage. Parent metadata, nested losses, transformed/open/iterable groups and joint backtracking
  remain outside this recovery. These new attempts can repeat schema effects on formerly refused
  calls; already successful calls use their original path
  ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).
- Add optional `Request.Taken.certificates` evidence. Normal compilation initializes it; custom
  preparation extensions should preserve received records. Legacy records without it retain the
  previous selection behavior, with no new required field.
- Keep the 0.3 migration program executable with the recovered union behavior, and distinguish the
  historical limitation from the current recovery in its article.

## 0.5.0 — 2026-11-08

Read [What's in 0.5](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.5) for the
consumer introduction and migration from raw edits to invocation input or `Request.mapInput`.

- **Breaking:** refuse later raw query/header edits when successful direct-struct preparation writes
  a field the caller stably omitted. This extends the constructor-default check to handwritten
  decoding defaults, successful fieldwise fallback and encoder-generated fields, without evaluating
  any callback again. The proof uses actual ordinary-record output and per-binding edit provenance;
  group transformations, classes, unions and accessor/inherited input remain outside it
  ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).
- Keep iterable output on its entry-based path. An own generated field beside a generator does not
  prove that the field is sent, so it no longer triggers this particular false refusal.
- Remove constructor-route and decoded-snapshot plumbing made unnecessary by the output proof.
  Error/service types, fallback order and existing schema validation remain unchanged.

## 0.4.0 — 2026-11-08

Read [What's in 0.4](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.4) for the
consumer introduction and migration checks for constructor defaults and transformed union tags.

- Add executable recipes for definition-owned values and defaults, and for effectful credentials in
  client middleware. These use the existing API rather than introducing separate base fields or
  tracking raw setter names in the input type
  ([#111](https://github.com/viell-dev/slop-effect-schema-http/issues/111),
  [#112](https://github.com/viell-dev/slop-effect-schema-http/issues/112)).
- **Breaking for low-level extensions:** `Request.Draft` adds `editedFields`. Preserve it when
  deriving a draft, or initialize it with `new Map()` when constructing one from scratch.

- Fix a false refusal when a union's tag is given by its encoded name. Required literal tags can
  rule a member out on either side, including through a whole-object transformation, so a field only
  an excluded member states is stripped as it is for a decoded tag. Both views must rule a member
  out, and a constructor default is not evaluated to guess a tag
  ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).

- **Breaking:** keep a field beside a tag whose union contains a transformed literal. The old tag
  check could mistake the literal's encoded value for a contradiction, discard the member that held
  the field, and silently send a narrower value. Such a tag now leaves member selection to the
  schema instead of guessing through that inner transformation
  ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).

- **Breaking:** refuse a raw query/header edit after a direct struct binding when this preparation
  actually constructs and encodes a constructor default for the optional field the caller omitted.
  The check uses the successful preparation without running defaults again. Group transformations,
  classes, unions, decoder fallback and accessor/inherited input fields remain outside its proof
  ([#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143)).

- **Breaking for generic input helpers:** allow a query or header group to be omitted when its
  schema input accepts `{}`, including all-optional structs. An absent or `undefined` group is
  validated as `{}`, so constructor defaults and refinements still apply. Stacked schemas keep a
  group required when any binding requires it; path and body inputs stay as before
  ([#135](https://github.com/viell-dev/slop-effect-schema-http/issues/135)). Ordinary calls remain
  compatible, but a helper constrained to a required group can need an optional-group constraint, as
  the hostile suite's Digest helper demonstrated.

## 0.3.0 — 2026-11-07

Read [What's in 0.3](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.3) for the
consumer introduction and migration steps. Start with its section on unions, because a call that
compiles can now fail at run time for some values.

- Test the library's reading of Effect's schema structure, which keeps a field from being lost, in
  CI and on each dependency update. Release qualification also runs the behavior tests on Effect
  4.0.7, the oldest version the peer range allows, and not only the consumer fixture. Nothing checks
  that reading at run time, so on an untested Effect the library can fall back to Effect's own
  reading.

- State what clients do with a request, as the hostile suite measured it, in Limits and recovery and
  on the design page: `Policy.none` is one attempt by the library and not one send, because Chromium
  can send a POST again by itself; a body cut off after its headers has different verdicts by
  provider; truncated gzip can be a partial body and a success; and a redirected response can stay
  open until garbage collection
  ([#142](https://github.com/viell-dev/slop-effect-schema-http/issues/142)).
- Add `Policy.timeout(duration)`, one attempt with a timeout and no retries, for what used to be
  spelled `Policy.make(Schedule.recurs(0), { attemptTimeout })`. It excludes preparation and result
  mapping, as any attempt timeout does
  ([#136](https://github.com/viell-dev/slop-effect-schema-http/issues/136)).
- Correct what the guides say about a declared `Content-Length`. Effect's Fetch client takes a
  non-empty one off before `fetch` sees it, so `fetch` sends the body's real length, and it neither
  fails nor stalls there. On Node.js an empty one is a transport failure.
- **Breaking:** keep a caller's field under a union. A request can now carry a field this code never
  sent before. Effect takes the first member that fits and strips what it does not state, so
  `{ a, b }` under a union of `{ a }` and `{ a, b }` lost `b` with no error, and a raw `?b=1` then
  took the caller's place. A schema with a choice between objects is now read strictly first, on the
  decoded side and again when it encodes, so a member that keeps every field wins, in headers,
  query, path and bodies, at any depth. The order of the members no longer costs a field, and a
  wider member need not go first. A key set to `undefined` is no field under such a schema, so
  `{ a, b: undefined, c }` under a union of `{ a, b? }` and `{ a, c }` now sends `c`, where it used
  to lose it. A key no member states is still stripped, as a struct strips it, and a schema with no
  such choice reads as before. An empty union now fails as a `SchemaError`, where it used to die
  with a defect ([#134](https://github.com/viell-dev/slop-effect-schema-http/issues/134)).
- **Breaking:** keep a field a strict read could not see, so a request can carry a field it lost
  before. Where a schema's two sides state different names, a value on the encoded side could fit
  the decoded side by losing them, with no union involved: `{ A: "x" }` under a struct that renames
  an optional `a` to `A` sent nothing, a constructor default went out in the caller's place, and so
  did a raw value under `A`. Such a schema is now read strictly too, at any depth the library can
  see, so the value goes through the decoder and keeps its field. The same goes for a transformation
  between objects. A struct reads a stated name however a value holds it, so an accessor on a class,
  an inherited field and one that is not enumerable are now fields under such a schema, and a value
  read field by field keeps them on a plain struct too. An ordinary class instance that only a
  struct can read reads as a plain object there, so a key nothing states is stripped. Every renamed
  struct now takes the strict pass, which measured about 14 to 34 µs per request on one Windows
  machine with Node.js 24, as [#145](https://github.com/viell-dev/slop-effect-schema-http/pull/145)
  records.
- **Breaking:** refuse a value that mixes the names of two renamed fields. `{ a, B }` used to lose
  `B`, and it is now a `SchemaError` that names it.
- **Breaking:** refuse a field no union member can keep. `{ a, b }` under a union of `{ a }` and
  `{ b }` used to send `a` and drop `b`, and a value a wider member refused was dropped the same
  way. It is now a `SchemaError` before anything is sent, which names the field and never its value.
  This call compiled and ran, and it now fails at run time, for the values that reach it. Add a
  member that holds both fields, or send one of them. The library cannot see inside text given as
  text, a `Schema.Map`, a `Schema.Option` or a declaration with no struct behind it, so nothing is
  refused for what happens there, and the schema's own reading applies. An object given to a field
  that holds JSON and the value in `Schema.OptionFromNullOr` can be seen, so a union there is
  refused like any other. A field a schema stacked with the union takes is not lost, in headers and
  query, so that call goes on working. `Draft` requires new `takenQuery` and `takenHeaders` members,
  of a new `Request.Taken` type, and `Request.Shape` a new `chooses` member
  ([#134](https://github.com/viell-dev/slop-effect-schema-http/issues/134)).
- Leave a field with the schema that took it. A union stacked after a schema that holds one of its
  fields used to take that value for a default it could not hold, and a raw value under that name
  did the same in either order, so `Request.InvalidRequest` refused a group that lost nothing. Such
  a group now goes out whole, and a raw value the caller leaves out stays with a schema that has no
  union and allows its name
  ([#134](https://github.com/viell-dev/slop-effect-schema-http/issues/134)).
- **Breaking:** refuse a raw edit, after the schema, of a field with a decoding default. A field
  with `Schema.withDecodingDefaultKey` or one of its relatives is optional on the encoded side, so
  `Request.setQuery` and the other raw edits got past the check, although the schema always writes
  that name and the edit never reached the client. It is now `Request.InvalidRequest` on every run,
  as for any field the schema always writes. Remove the edit, make the field optional so the raw
  value is a default, or supply the value with `Request.mapInput`. Moving the edit before the schema
  does not send it. A raw value under a default with the `omit` encoding strategy is still refused,
  as a field that would be lost, and a field a struct renames with `Schema.encodeKeys` is still not
  refused ([#120](https://github.com/viell-dev/slop-effect-schema-http/issues/120)).
- State that a success `retain` rejects drops an earlier retained success for equal input, and what
  a `Request.mapEffect` finds after `Request.unbind` removes the input it reads.
- Show editor help on the members of public types, such as `execute`, `decoder` and `headerLines`.
- State in the compatibility guide why `engines.node` has no upper limit.
- Check more published facts in the ordinary documentation commands: the rendered `library-version`,
  the release status paragraphs, every install command, navigation completeness, the commands and
  workflows the guides name, skipped Markdown fences, docblocks on public interface members and
  `{@link}` targets. Release preparation also compares the tested versions the guides state with the
  files that set them.
- Add `npm run check-live`, a read-only comparison of the published surfaces, as the last step of a
  release.
- Deploy the documentation by itself after a verified stable npm publication, instead of by a
  separate dispatch that could be forgotten. A dry run, a failed run and a prerelease leave the site
  as it is, and manual dispatch stays for corrections and recovery.

## 0.2.0 — 2026-11-07

Read [What's in 0.2](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.2) for the
consumer introduction and migration steps. Start with its section on paths, because one change
compiles and still changes your URLs.

- Wait for npm version/attestation visibility after publication and provide a read-only recovery
  workflow that verifies the original qualification artifact without another upload
  ([#78](https://github.com/viell-dev/slop-effect-schema-http/issues/78)).
- Record the owner's decision that substantial API changes after `0.1.0` get an agent usability
  review instead of a human use pass
  ([#92](https://github.com/viell-dev/slop-effect-schema-http/issues/92)).
- Move to Effect 4.1.2 and Node.js 24.22.2, a Node.js security release, and refresh the development
  tools. Support Node.js 26, test it in CI and release qualification, and add monthly grouped
  dependency updates ([#106](https://github.com/viell-dev/slop-effect-schema-http/issues/106)).
- **Breaking:** let any method carry a body. `Request.compile` no longer refuses a body on GET or
  HEAD, so `fetch` users get a transport failure from the client where they used to get
  `Request.InvalidRequest` ([#96](https://github.com/viell-dev/slop-effect-schema-http/issues/96)).
- Put a query before a fragment. A `#` in a base URL or in `Request.path` output used to take the
  query into the fragment, where it never arrived as a query. The compiled request now keeps the
  fragment in its `hash` field rather than its URL text, and a custom `UrlEncoding.join` receives
  the base and path without fragments. **Breaking for providers:** one built with
  `HttpClient.makeWith` has to read `request.hash`
  ([#83](https://github.com/viell-dev/slop-effect-schema-http/issues/83)).
- Keep a fragment written in the constructor. `Request.make` and its shortcuts used to discard it.
  It now reaches the client in the `hash` field, exactly as written, and wins over a fragment in
  path output or a base URL. `fetch` still does not send a fragment. **Breaking for extensions:**
  `Request.Declaration` requires a new `hash` member
  ([#93](https://github.com/viell-dev/slop-effect-schema-http/issues/93)).
- Keep the spelling of header names. `Request.setHeader` and `Request.appendHeader` used to
  lowercase a name, so a provider that sends header lines could not deliver `X-API-Key`. Lines now
  keep the spelling they were written with, and comparing names still folds case, so `setHeader`
  replaces a line spelled differently and takes the new spelling. Client middleware still sees
  lowercase `Headers`, and `fetch` still sends lowercase names
  ([#101](https://github.com/viell-dev/slop-effect-schema-http/issues/101)).
- **Breaking:** let a request's own headers win over automatic ones. A declared `Content-Type` or
  `Content-Length` now takes effect, as a declared `Accept` already did, from a raw setter or a
  header schema, before or after the body, including on multipart and empty bodies. A declaration
  that used to be ignored now goes out. `Request.removeHeader(name)` now stops the automatic value,
  including `Accept`, and `Request.Compiled`, `Draft` and `Declaration` require a new
  `removedHeaders` member ([#100](https://github.com/viell-dev/slop-effect-schema-http/issues/100)).
- **Breaking:** pass a constructor query to the client as written until something edits that entry.
  The library used to decode it and render it again, so `?a=1;b=2` became `?a=1%3Bb%3D2`, `?q=a+b`
  became `?q=a%20b`, `?a=1&&b=2` lost a segment and a lone `?` disappeared. Each entry keeps its
  text, stays editable by its decoded name, and goes through `UrlEncoding.query` once edited. A
  custom `UrlEncoding.query` no longer receives entries kept as written, and text the library used
  to escape, such as a space, is no longer escaped. `Request.Declaration` requires a new
  `emptyQuery` member and `Draft` a new `queryText` member
  ([#102](https://github.com/viell-dev/slop-effect-schema-http/issues/102)).
- **Breaking:** let a schema state the shape of its group, instead of owning it. A header or query
  schema used to replace every raw value silently and take raw setters out of the request's type. A
  raw value under a name a schema allows is now a default: what the schema writes replaces it, an
  omitted optional field leaves it in place, and it goes through the schema in both directions, so
  the request carries what the schema writes. A raw value under a name no schema allows, including
  one written in the constructor, is `Request.InvalidRequest` before anything is sent, in either
  order, so `Request.get("/x?a=1").pipe(Request.query(schema))` now fails unless the schema allows
  `a`. A raw edit of a required field after the schema is `InvalidRequest` too. These checks run
  when the request is prepared, so a raw setter after a schema now compiles and can fail at run
  time. Schemas now stack, and `Request.unbind` removes a group's bindings, their input and the
  shape. Header and query schemas add `InvalidRequest` to the error type and their decoding services
  to the requirements. `Request<I, E, R, H, Q>` becomes `Request<I, E, R>`, so a five-parameter
  annotation stops compiling, and `Request.Declaration` and `Draft` replace their `headersBound` and
  `queryBound` members with `headerShapes`, `queryShapes`, `conflicts`, `declaredQuery` and
  `unbound` ([#87](https://github.com/viell-dev/slop-effect-schema-http/issues/87)).
- Refuse a group that would lose a field under a union. Effect strips what a union member does not
  state, so a raw default in one member and a caller's field in another lost one of them with no
  error: `?page=1` under `{ page } | { cursor }` sent `page` and dropped the caller's `cursor`. The
  whole group is now matched first, so a later member that holds all of it is used, and otherwise
  the request fails with `Request.InvalidRequest`, naming the field that would be lost and never its
  value.
- Build a schema's value before encoding it, so a plain object works for a `Schema.Class`, including
  a nested one, in `Request.path`, `Request.query`, `Request.headers`, `Body.encodeSchema` and
  `Body.jsonSchema`, and a field with a constructor default can be left out. Such a call used to
  compile and then fail with `Expected User`. **Breaking for generic helpers:** these functions need
  `Schema.Top` rather than `Schema.Constraint`, so a helper written as
  `<S extends Schema.Constraint>(schema: S) => Body.jsonSchema(schema)` stops compiling.
  `Body.Codec` and `Body.make` gain a trailing `In` parameter that defaults to `A`, so existing
  annotations stay valid ([#91](https://github.com/viell-dev/slop-effect-schema-http/issues/91)).
- Take either side of a schema as input. Headers, query, path and bodies accept a schema's decoded
  side, its encoded side, or a mix by field, and the request carries what the schema writes.
  Preparation tries the decoded side, then the decoder as a whole, then field by field, and reports
  the decoded side's error if all fail. A value that fits the decoded side is read as decoded, so
  under a schema whose two sides share a type an already encoded value is encoded again, with no
  error. A string where a number was expected now compiles, and a plain value in a branded field now
  compiles as the encoded side. **Breaking for schemas with services:** a request now needs its
  schema's decoding services as well as its encoding services, so a schema-backed body's
  `EncodeServices` include both. `Request.Input` names the input type
  ([#113](https://github.com/viell-dev/slop-effect-schema-http/issues/113)).
- Add `Request.InputOf` and `Operation.InputOf`, which name the whole input of a request or an
  operation. `Request.mapInput` returns that input, so hiding a field no longer needs
  `Parameters<typeof request.prepare>[0]`. `Request.Input` still names what one schema takes.
- Show a schema-backed input as one object in an editor. A hover used to list the decoded side, the
  encoded side and the mix by field, as
  `{ limit?: number } | { limit?: string } | { limit?: string | number }`, where the last takes
  everything the others do. It now shows only that member. The sides stay where they are needed, for
  a renamed field or a field one side leaves out. What an input accepts and rejects does not change.
- Let `Request.setQuery` and `Request.setHeader` take a plain object, so several fixed fields no
  longer need a call each. Each key replaces its name, in key order. `setQuery` takes what a query
  schema may encode to, so `page: 2` writes `page=2`, `null` is a bare key and an array repeats the
  name, as well as a function that returns one such value, written the same way. `setHeader` takes
  text or a function. `undefined` removes a name's earlier declarations in both
  ([#85](https://github.com/viell-dev/slop-effect-schema-http/issues/85)).
- **Breaking, and silent:** join the constructor's path and `Request.path` exactly. The path is now
  the constructor's path followed by what each `Request.path` adds, in order, with no `/` added or
  removed. `Request.path` used to replace whatever came before it. **Code that relied on that still
  compiles and now asks for a different URL.** `Request.get("/users")` with a renderer returning
  `/users/1` now asks for `/users/users/1`, and a second `Request.path` adds to the first instead of
  replacing it. Find these by reading: check every `Request.path` whose constructor has path text,
  even a placeholder or text that only carries a query or fragment, and every stacked call. A
  `Request.path` after `Request.get("")` is unchanged, and a constructor's query and fragment still
  survive ([#82](https://github.com/viell-dev/slop-effect-schema-http/issues/82)).
- Write a path as a template. `Request.path` also works as a tagged template, with values declared
  by `Request.pathValue(name, schema?)`, so a child endpoint adds to its parent with no schema
  spread or hand-written renderer, and the input is inferred. Each value goes through its own
  schema, always through the active `UrlEncoding` path encoder, and a plain string in a template is
  a compile error. The text is used as written, and a template with no values adds fixed text. The
  renderer form stays for a path whose shape depends on its value. `Request.setPath` replaces the
  constructor's path, and `Request.unbind("path")` also removes a template's text
  ([#80](https://github.com/viell-dev/slop-effect-schema-http/issues/80)).
- Keep response cases as a keyed list, and add `Response.replace` and `Response.remove`. A status
  case is keyed by its status, and a `Response.when` case by a new `key` option. A replaced case
  keeps its position and match rule, and a replaced or removed case leaves the contract's type. A
  key that is absent, not a literal or a union is a compile error, and one that gets past the types
  throws when the contract is built. **Breaking for types:** `Response.Response` gains a fourth
  parameter that records each case, with a default, so `Response.Response<A, E, R>` annotations stay
  valid. A contract's type now names its cases, so a `let` holding `Response.status(200, body)`
  cannot be assigned `Response.status(201, body)`, and `Operation.make` refuses a conditional
  between them. Write `Response.status(legacy ? 200 : 201, body)` instead, or annotate both as
  `Response.Response<A, E, R>`. **Breaking for extensions:** `Response.Response` requires a new
  `cases` member ([#88](https://github.com/viell-dev/slop-effect-schema-http/issues/88)).
- Let a definition be adjusted where it is used. `Operation.make` now keeps its parts in `parts`,
  and `Operation.mapRequest`, `Operation.mapResponse` and `Operation.mapOptions` derive a variant,
  leaving the original unchanged. `Operation.fromEffect(operation.execute)` seals a definition.
  `Operation` gains an optional fifth type parameter for the parts, so existing four-parameter
  annotations stay valid and hide the parts from these functions. An editor hover on such an
  annotation shows a trailing `unknown`
  ([#86](https://github.com/viell-dev/slop-effect-schema-http/issues/86)).
- Keep a mapped operation adjustable. `Operation.map` and `Operation.mapEffect` used to return a
  value with nothing to adjust. They now keep the parts and record a step, which runs as before:
  once, after the retries, outside the attempt's scope and timeout. `Operation.mapRequest` and
  `Operation.mapOptions` always work on a mapped operation, and `Operation.mapResponse` works when
  the new result still fits. Anything else is a compile error that names `Operation.unmap`, which
  removes every step. The inner functions of `Operation.map` and `Operation.mapEffect` gain a type
  parameter for the parts. It has a default, so it only matters to explicit type arguments, which
  give a plain operation ([#105](https://github.com/viell-dev/slop-effect-schema-http/issues/105)).
- State the rules a reader meets first where they meet them: the README and Getting Started now say
  that the constructor's path and `Request.path` add together and that an absolute request URL
  bypasses a base URL, and each introduction of a schema's shape gives its plain reading.
- Report a key the contract lacks as one error on a mapped operation.
  `Operation.mapResponse(Response.replace(500, body))` with no 500 case also said that the response
  no longer fits, and said it first. A real `unknown` or `any` result is still refused.
- Let `Request.baseUrl` also take an `Effect`, so a service or a `Config` value can supply a
  location that is not known when a request is defined. Its failures and services join the request's
  type, so leaving out a service is a compile error. It runs once per evaluation, after the input is
  encoded and before the first attempt, so every retry uses the same base, and what it supplies goes
  through `UrlEncoding.join` like any base. A location that must change between attempts stays with
  `transformClient`. **Breaking for extensions:** `Request.Declaration`'s `baseUrl` is text or an
  `Effect` ([#89](https://github.com/viell-dev/slop-effect-schema-http/issues/89)).
- Add `Request.mapBaseUrl`, which changes a base that is text or an `Effect`, so a variant can
  extend a prefix it cannot read or one that is not known yet. Its function runs during preparation,
  and an exception from it is `Request.InvalidRequest`. Joining two `Request` values stays out: it
  would need a conflict rule for every part of a request
  ([#81](https://github.com/viell-dev/slop-effect-schema-http/issues/81)).
- Tell `transformClient` which attempt is running. It receives the attempt number as a second
  argument, starting at `1` and matching the `http.attempt` log annotation, so a retry can go to
  another server, send a retry count or sign differently. A one-parameter function keeps working. A
  function with an optional second parameter of its own now receives the number there
  ([#99](https://github.com/viell-dev/slop-effect-schema-http/issues/99)).
- Let a query carry a `Date`. A query schema can encode to one, and `Request.setQuery` takes one in
  its object form, directly or from a function, written with `toISOString()`. A default under such a
  field is read from its text. An invalid `Date` has no ISO text, so it goes out as `Invalid Date`,
  and a schema such as `Schema.Date` refuses it before that. Headers stay text, because HTTP date
  headers are not ISO ([#110](https://github.com/viell-dev/slop-effect-schema-http/issues/110)).
- Add a Recipes page for everyday tasks, each compiled and run with its failure cases, and note
  Effect's trace headers in the browser limits
  ([#90](https://github.com/viell-dev/slop-effect-schema-http/issues/90)).
- Show generators and named transforms in the guides, and lead them with the main workflow: define
  once, adjust where it is used
  ([#109](https://github.com/viell-dev/slop-effect-schema-http/issues/109)).
- State where the library's promise stops, with what the default client does to a path, and
  recommend a slash convention
  ([#108](https://github.com/viell-dev/slop-effect-schema-http/issues/108)).
- Write the release instructions as a general procedure, replacing wording tied to `0.1`, and state
  the library's direction in the design page. Add a security policy and a bug report form
  ([#107](https://github.com/viell-dev/slop-effect-schema-http/issues/107)).

## 0.1.0 — 2026-11-04

First stable release, retaining the API and runtime behavior of `0.1.0-rc.1`. Existing candidate
consumers can update without code changes. Read [What's in
0.1](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.1) for the consumer
introduction.

- Give the opening guides distinct GET, POST, PATCH and DELETE examples, separate consumer and
  maintainer documentation, add complete checksum comparisons and introduce a consumer release
  article. Assume an existing Effect project, offer package-manager tabs, and explain named path
  inputs and operation input inference.
- Add module guides with executable examples, a complete installed-package quickstart, clearer
  navigation, and common-use explanations before advanced behavior
  ([#75](https://github.com/viell-dev/slop-effect-schema-http/issues/75)).
- Document every public export in the source and generated declarations; check docblock and Markdown
  TypeScript examples, and align request composition, failure explanations and publication guidance.
- Promote package metadata, unversioned install commands and source/release links together. The
  owner completed the final documentation review in
  [#67](https://github.com/viell-dev/slop-effect-schema-http/issues/67); qualification and
  publication are recorded in [#2](https://github.com/viell-dev/slop-effect-schema-http/issues/2).

## 0.1.0-rc.1 npm availability — 2026-11-03

Published the existing candidate to npm with the same tarball as the GitHub release. Both `rc` and
`latest` identified this prerelease during bootstrap. No API or behavior changes; use the explicit
candidate version when installing that historical release.

## 0.1.0-rc.1 — 2026-11-01

Read [What's in 0.1](https://viell-dev.github.io/slop-effect-schema-http/release-notes/0.1) for an
introduction to the consumer API.

First installable candidate for `0.1.0`, initially distributed through GitHub Releases. This
candidate is intended to become stable with documentation, version and release-metadata updates
after the [publication prerequisites](https://github.com/viell-dev/slop-effect-schema-http/issues/2)
are complete.

- Consumer-owned request and response contracts, finite body codecs, ordered response selection,
  retry policies, header-line interoperability, replaceable URL encoding and scoped interactions.
- Preserve literal question marks at the start of declared query keys, including bare keys
  ([#66](https://github.com/viell-dev/slop-effect-schema-http/issues/66)).
- Installable ESM package with strict declarations, all public subpath exports, MIT license and
  source maps; remove the development-only `private` flag.
- Checksummed tarball and runnable synthetic consumer example, verified in an isolated installation.
  Release qualification covers Windows/Linux, Effect 4.0.7/4.1.1 package consumers, and all four
  hostile-server lanes.
- Published installation, compatibility, recovery and release procedures.
- Refresh Effect, ESLint, mdrefine and compatible transitive dependencies, and qualify TypeScript 7
  consumers. The build/lint toolchain retains TypeScript 6 until typescript-eslint supports 7
  ([#69](https://github.com/viell-dev/slop-effect-schema-http/issues/69)).

The [limits](https://viell-dev.github.io/slop-effect-schema-http/limits) remain part of the
contract: finite bodies, client-owned transport and browser policy, no server generation or general
cache. The remaining [release
review](https://github.com/viell-dev/slop-effect-schema-http/issues/67) is recorded separately from
automated qualification.
