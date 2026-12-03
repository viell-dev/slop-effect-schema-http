# Schema-backed groups

This reference covers how a query or header group's schema relates to the request's other
declarations. For adding a typed query or header, start with
[Request](./modules/request.md#query-parameters-and-headers). For how a value is read, see
[Schema-backed input](./schema-input.md).

## Declarations and defaults

A query or header group is a dictionary of names. Either one schema states it, or raw declarations
do; a group does not mix them. The check looks at the finished declarations, so it does not matter
whether a raw value comes before or after the schema, and it fails with `Request.InvalidRequest`
before anything is sent. It reads the declarations, not their values: a computed field counts
whatever its function would return, and the function does not run. A request is therefore refused on
every call or on none, whatever the input.

These edits compile. A request's type records each binding's input, not which groups have a schema,
so a raw edit of a group a schema states is caught when the request is prepared. Because the check
does not depend on the input, the first run of such a variant, in a test or anywhere else, shows the
error and the way out.

- **A group has one schema.** A second `Request.query` or `Request.headers` for the same group is
  refused. The request's input type then shows only the second schema, so the call compiles, but
  preparation still refuses it. Compose the fields into one schema, as
  `Schema.Struct({ ...Paging.fields, ...Sorting.fields })` does, or use `Request.unbind` to replace
  the schema in a variant.
- **A group a schema states holds no raw values.** A value from `Request.setQuery`,
  `Request.appendQuery`, `Request.setHeader`, `Request.appendHeader` or the query text of the
  constructor's URL is refused beside a schema, including a computed value that returns `undefined`.
  State the field in the schema instead. A value most requests send becomes a constructor default,
  which a caller's defined value replaces, and a flag such as `?wsdl` becomes a `Schema.Null` field
  with a default of `null`; [What's in 0.21](./release-notes/0.21.md) shows both.
- **A removal takes out raw values.** `Request.removeQuery` and `Request.removeHeader` take out raw
  values, so a variant can remove one that a shared transform or the constructor's URL put there,
  before or after binding a schema. Neither removes what the schema writes, and every other name in
  the group is the schema's, so beside a schema a removal that finds no raw value to take out is
  refused. A key set to `undefined` in `setQuery` or `setHeader`, or an empty list in `setQuery`, is
  a removal too. `removeHeader` without a value also stops an automatic header such as `Accept`,
  which it may do beside a schema. To send a field only sometimes, make it optional in the schema;
  to drop it from a variant, use `Request.unbind` and bind a schema without it.
- **A removal applies to what comes before it.** One made while no schema states the group, before
  the schema is bound or after `Request.unbind`, is a raw group's removal, which takes out what it
  finds and refuses nothing.
- **`unbind` removes the schema, not the raw values.** Raw values stay, and go out unchecked while
  no schema states the group. Binding a schema again refuses them until they are removed. A removal
  refused beside the old schema goes with it.
- **The schema's encoded value must suit its writer.** A query schema encodes to
  `UrlEncoding.QueryInput`, a record of fields or a list of name-value pairs, and a header schema to
  `Transport.HeaderInput`. Anything else is refused with a message that names what is malformed.

A group the input leaves out is read as `{}`, and goes through the schema like any other value.

## Limits and deliberate native edits

Some things are outside the check:

- Text in the URL is not a field. A `?` in a base URL or in `Request.path` output is not read.
- `Request.mapEffect` is the deliberate way around a schema, so a native edit is not a declaration.
  A schema's output replaces every entry under the names it writes, so a native edit has to come
  after the schema to survive under such a name. `transformClient` and a client layer work on the
  prepared request, so the check does not see them.
- A schema is only as strict as its own checks. `Schema.NumberFromString` accepts `"two"` as `NaN`.
- A union group is written by the member Effect chooses, as [Unions](./schema-input.md#unions)
  describes.

A failed check names the fields and never includes their values, because a raw value may be a
credential. It carries no `cause`, since a schema's error would repeat the value.

A field a schema states is the caller's to give. `Request.mapInput` hides a field by fixing its
value, and `transformClient` or a client layer keeps a value off the request description altogether.
