import {
  type Context,
  Data,
  Effect,
  Option,
  Pipeable,
  Predicate,
  Redacted,
  Schema,
  type SchemaAST,
} from "effect";
import {
  Headers,
  HttpClientRequest,
  type HttpMethod,
  UrlParams,
} from "effect/http";
import type * as Body from "./Body.js";
import * as FieldPairs from "./internal/field-pairs.js";
import { checked as checkGroup } from "./internal/writer-error.js";
import * as Fields from "./internal/fields.js";
import * as GroupEncoding from "./internal/group-encoding.js";
import * as Inputs from "./internal/input.js";
import * as InputOptions from "./internal/parse-options.js";
import * as Transport from "./Transport.js";
import * as UrlEncoding from "./UrlEncoding.js";

/**
 * Request preparation failed before dispatch.
 *
 * @remarks
 * Covers computed-field failures, URL-rendering and {@link mapBaseUrl} exceptions, a path value
 * that does not encode to one value, a second schema for a query or header group, a raw value or a
 * removal with no raw value to take out in a group that a schema states, and group schema output
 * the group cannot write. Schema failures of the caller's input remain separate `SchemaError`
 * values. A refusal of a field, a group or a schema's output names fields and leaves out their
 * values, which may be credentials. When code the request runs throws, such as a computed raw value
 * or a {@link mapBaseUrl} function, the thrown error is kept in `cause`, and its message may hold a
 * value.
 */
export class InvalidRequest extends Data.TaggedError("InvalidRequest")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * A fixed header or query value, or a function that supplies it during preparation.
 *
 * @remarks
 * A function runs once each time the request is compiled, not once per retry. `undefined` omits
 * the field. Query fields also accept `null` for a bare key.
 */
export type FieldValue<A = string> = Fields.Value<A>;

/**
 * Headers declared together: a name's value, or `undefined` to remove its declarations.
 *
 * @remarks
 * Use with {@link setHeader}. A value is text or a function that supplies it, as in
 * {@link FieldValue}.
 */
export type HeaderFields = Readonly<Record<string, FieldValue | undefined>>;

/**
 * Query fields declared together: what a query schema may encode to, or a function.
 *
 * @remarks
 * Use with {@link setQuery}. Numbers, bigints and booleans become text, a `Date` becomes ISO text,
 * `null` is a bare key, an array repeats the name, and `undefined` removes the name's declarations.
 * A function supplies one such value during preparation, written the same way, and `undefined`
 * from it omits the field, as in {@link FieldValue}. Fields apply in the object's key order, in
 * which JavaScript puts integer-like keys first.
 */
export type QueryFields = Readonly<
  Record<
    string,
    | UrlEncoding.QueryValue
    | ReadonlyArray<UrlEncoding.QueryValue>
    | (() => UrlEncoding.QueryValue)
  >
>;

/**
 * What a schema-backed input takes: one whole value, in the schema's application form or its wire
 * form.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { Request } from "viell-effect-schema-http";
 * const Person = Schema.Struct({ name: Schema.String, age: Schema.FiniteFromString });
 * const application: Request.Input<typeof Person> = { name: "Ada", age: 36 };
 * const wire: Request.Input<typeof Person> = { name: "Ada", age: "36" };
 * // Both send { name: "Ada", age: "36" }.
 * ```
 *
 * @remarks
 * The application form is what the schema's constructor takes, and a field with a constructor
 * default can be left out. At run time a plain object works for a `Schema.Class` or a branded
 * field. TypeScript follows Effect's constructor types, which keep a field's brand: beside a field
 * whose two forms differ, a branded field takes a value built with the brand's `make`, or the whole
 * value is given in the wire form. The wire form is the schema's encoded side. The library passes
 * the value through the schema once and sends what the schema writes; it does not take the value
 * apart. A value that fits the application form is read as that. Anything else is decoded as the
 * wire form. Either way the schema then encodes it, so a wire-form value is validated and written
 * in the schema's own spelling. Mixing the two forms field by field is not supported.
 *
 * Input goes through the schema with the parse options in {@link ParseOptions}, which by default
 * make Effect refuse a key that a struct with declared fields does not state. Effect's own default
 * leaves such a key out. A value that fits neither form is a `SchemaError` before dispatch that
 * holds both reasons, the application form's first, each at its own path.
 *
 * Under a schema whose two forms have the same type, such as `Schema.StringFromBase64`, a value
 * that is already in the wire form fits the application form too, so it is encoded again. Pass the
 * application form there.
 */
export type Input<S extends Schema.Top> =
  Identical<S["~type.make.in"], S["Encoded"]> extends true
    ? S["~type.make.in"]
    : S["~type.make.in"] | S["Encoded"];

/**
 * Tell identical types apart from types that are only assignable to each other, so different forms
 * that are assignable to each other stay a union and neither loses a nominal identity or a nested
 * name to the other.
 */
type Identical<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

/**
 * The Effect parse options that request input goes through its schema with.
 *
 * @example
 * ```ts
 * import { Effect, Schema } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const search = Request.get("https://api.example.test/users").pipe(
 *   Request.query(Schema.Struct({ page: Schema.FiniteFromString })),
 * );
 * const lenient = Request.compile(search, { query: { page: 2 } }).pipe(
 *   Effect.provideService(Request.ParseOptions, { onExcessProperty: "ignore" }),
 * );
 * ```
 *
 * @remarks
 * The default is `{ onExcessProperty: "error" }`, which makes Effect refuse a key that a struct
 * with declared fields does not state. **This differs from Effect's own default**, which leaves
 * such a key out. `Schema.Struct({})` still takes any object, and a union can pass a value its
 * struct members refuse to a member that takes it, such as `Schema.Void`. Provide another value
 * around a request's compilation or an operation's execution to choose Effect's options for its
 * path values, query, headers and body. Options that leave `onExcessProperty` out stay strict, so
 * `{ errors: "all" }` reports every issue and still refuses such a key; pass
 * `{ onExcessProperty: "ignore" }` for Effect's own behavior. Responses are decoded with Effect's
 * own defaults, so a field a service adds does not fail the response.
 */
export const ParseOptions: Context.Reference<SchemaAST.ParseOptions> =
  InputOptions.ParseOptions;

/**
 * The whole input of a request: the object its call takes, assembled from its bindings.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const listThings = Request.get("https://api.example.test/things").pipe(
 *   Request.query(Schema.Struct({ sort: Schema.String })),
 *   Request.headers(Schema.Struct({ authorization: Schema.String })),
 * );
 * type ListInput = Request.InputOf<typeof listThings>;
 * const withToken = listThings.pipe(
 *   Request.mapInput(
 *     (input: Omit<ListInput, "headers">): ListInput => ({
 *       ...input,
 *       headers: { authorization: "Bearer token" },
 *     }),
 *   ),
 * );
 * // Input: { query: { sort: "name" } }
 * ```
 *
 * @remarks
 * This takes a request, and {@link Input} takes a schema. `Input` is what one binding takes, such
 * as the value under `query`, and this is the object that holds them all, which is what
 * {@link mapInput} has to return. A query or header key is optional when that binding's `Input`
 * accepts `{}`. `Operation.InputOf` gives the same for an operation.
 */
export type InputOf<R> =
  R extends Request<infer I, unknown, unknown> ? I : never;

/**
 * The method, URL and raw fields from which request preparation starts.
 *
 * @remarks
 * This is a low-level extension type. Prefer {@link make} and the request combinators.
 */
export interface Declaration {
  /** The HTTP method, passed on as written. */
  readonly method: string;
  /** The constructor's path or URL, without its query and fragment. */
  readonly url: string;
  /** The fragment written in the constructor, without its `#`. */
  readonly hash: string | undefined;
  /**
   * The base URL as text, or an Effect that supplies it during preparation. The request's own error
   * and service types carry what that Effect needs. {@link mapBaseUrl} always leaves an Effect.
   */
  readonly baseUrl: string | Effect.Effect<string, unknown, unknown>;
  /** The raw header declarations, in order. */
  readonly headers: Fields.Fields;
  /** The raw query declarations, in order, including entries written in the constructor. */
  readonly query: Fields.Fields<string | null>;
  /** The constructor wrote a `?` with nothing after it, which holds no entries. */
  readonly emptyQuery: boolean;
  /** Lowercase header names the request removed, so the library adds no automatic value. */
  readonly removedHeaders: ReadonlySet<string>;
  /**
   * How many {@link query} or {@link headers} schemas state each group since its last
   * {@link unbind}. A group a schema states holds no raw values, and only one schema may state it.
   */
  readonly boundGroups: ReadonlyMap<SchemaGroup, number>;
  /**
   * Names a removal addressed in a group a schema stated, where no raw value held them. Only the
   * schema writes such a name, so preparation refuses the removal. {@link unbind} clears a group's
   * names with its schema.
   */
  readonly refusedRemovals: ReadonlyMap<SchemaGroup, ReadonlyArray<string>>;
}

/** A group that one schema can state as a whole, so it holds raw values or that schema's output. */
export type SchemaGroup = "query" | "headers";

/** A part of a request that a binding can supply, and that {@link unbind} can clear. */
export type Group = "path" | "query" | "headers" | "body";

/**
 * One entry in Effect's native query collection.
 *
 * @remarks
 * Drafts use entry identity to distinguish bare keys from empty values, and to keep the text a
 * constructor entry was written with.
 */
export type UrlParam = UrlParams.UrlParams["params"][number];

/**
 * The native request and representation details available during input preparation.
 *
 * @remarks
 * The base URL and final query text are applied after preparation. Prefer public combinators
 * unless implementing a low-level extension.
 */
export interface Draft {
  /** Method, path or URL, query parameters, normalized headers and body. */
  readonly request: HttpClientRequest.HttpClientRequest;
  /** The authoritative header lines; compilation reconciles them with the native headers. */
  readonly headerLines: Transport.Lines;
  /** Native query entries that render as bare keys. Replacing an entry loses its identity marker. */
  readonly bareKeys: ReadonlySet<UrlParam>;
  /** Native query entries that keep their written text. Replacing an entry loses that text. */
  readonly queryText: ReadonlyMap<UrlParam, string>;
  /** Lowercase header names the request removed, so the library adds no automatic value. */
  readonly removedHeaders: ReadonlySet<string>;
  /** The groups a later {@link unbind} or binding cleared, so their earlier bindings skip themselves. */
  readonly unbound: ReadonlySet<Group>;
}

/**
 * An immutable HTTP request description with typed application input.
 *
 * @remarks
 * Construction sends nothing. {@link compile} prepares it; `Operation.make` prepares and sends it.
 * `I` is the complete input, `E` its preparation errors, and `R` its required services.
 * `declaration` and `prepare` are low-level extension points.
 */
export interface Request<in I, out E = never, out R = never>
  extends Pipeable.Pipeable {
  /** What preparation starts from. */
  readonly declaration: Declaration;
  /** Apply the request's bindings and transforms to a draft, with the call's input. */
  readonly prepare: (input: I, draft: Draft) => Effect.Effect<Draft, E, R>;
}

const construct = <I, E, R>(
  declaration: Declaration,
  prepare: (input: I, draft: Draft) => Effect.Effect<Draft, E, R>,
): Request<I, E, R> => ({ ...Pipeable.Prototype, declaration, prepare });

/** Split URL text at its first `#`, which ends the path and query. */
const splitFragment = (url: string): readonly [string, string | undefined] => {
  const position = url.indexOf("#");
  return position < 0
    ? [url, undefined]
    : [url.slice(0, position), url.slice(position + 1)];
};

/** Read one written query segment as an entry that keeps its text. */
const readSegment = (segment: string): Fields.Field<string | null> => {
  // URLSearchParams strips one leading query marker; a marker in the key is data. An empty segment
  // yields no pair, so its name is the empty string.
  const [[key, value] = ["", ""]] = new URLSearchParams(`?${segment}`);
  return [key, segment.includes("=") ? value : null, segment];
};

/**
 * Describe a request with a method and URL, without sending it.
 *
 * @remarks
 * Its input is `undefined` until a binding adds to it, so another value, such as an object left
 * over from an earlier definition, is a compile error. A relative path can be combined with
 * {@link baseUrl}, and {@link path} adds to it, so `""` starts a path written whole in a template.
 * Custom method strings pass through unchanged.
 *
 * A constructor query is passed to the client as written until something edits that entry, so
 * `?a=1;b=2`, `?q=a+b` and `?a=%41` keep their spelling, as do empty `&` segments and a lone `?`.
 * Each entry also has a form-decoded name and value, which {@link setQuery} and {@link removeQuery}
 * compare against. An entry that is edited, or added, is rendered through `UrlEncoding.query`. A
 * constructor query is raw values, so a {@link query} schema cannot be bound beside it. A written
 * empty segment has no name, so it is not a field, and it stays as written.
 *
 * A fragment stays on the request, exactly as written, in the native request's `hash` field. It
 * survives {@link path} and query edits, and wins over a fragment in path output or a base URL.
 * Whether it goes out is up to the client; `fetch` does not send one.
 */
export const make = (method: string, url: string): Request<undefined> => {
  const [withoutHash, hash] = splitFragment(url);
  const start = withoutHash.indexOf("?");
  const written = start < 0 ? "" : withoutHash.slice(start + 1);
  return construct(
    {
      method,
      url: start < 0 ? withoutHash : withoutHash.slice(0, start),
      hash,
      baseUrl: "",
      headers: [],
      query: written === "" ? [] : written.split("&").map(readSegment),
      emptyQuery: start >= 0 && written === "",
      removedHeaders: new Set(),
      boundGroups: new Map(),
      refusedRemovals: new Map(),
    },
    (_, draft) => Effect.succeed(draft),
  );
};

/**
 * Describe a GET request. Use {@link baseUrl} for a shared origin or path prefix.
 *
 * @example
 * ```ts
 * import { Request } from "viell-effect-schema-http";
 * const users = Request.get("/users").pipe(
 *   Request.baseUrl("https://api.example.test/api/v1"),
 * );
 * ```
 */
export const get = (url: string): Request<undefined> => make("GET", url);
/**
 * Describe a POST request. Add typed input with {@link body}, {@link path} or other bindings.
 */
export const post = (url: string): Request<undefined> => make("POST", url);
/**
 * Describe a PUT request. Add an outgoing representation with {@link body}.
 */
export const put = (url: string): Request<undefined> => make("PUT", url);
/**
 * Describe a PATCH request. Add an outgoing representation with {@link body}.
 */
export const patch = (url: string): Request<undefined> => make("PATCH", url);
/**
 * Describe a DELETE request. A response contract decides which deletion outcomes to accept.
 */
export const del = (url: string): Request<undefined> => make("DELETE", url);
/**
 * Describe a HEAD request. A {@link body} is passed on as for any method; the client may refuse it.
 */
export const head = (url: string): Request<undefined> => make("HEAD", url);
/**
 * Describe an OPTIONS request. The HTTP provider still controls browser preflight behavior.
 */
export const options = (url: string): Request<undefined> =>
  make("OPTIONS", url);

/**
 * Set the shared origin and fixed path prefix for a request, as text or from an Effect.
 *
 * @example
 * ```ts
 * import { Request } from "viell-effect-schema-http";
 * const api = Request.baseUrl("https://api.example.test/api/v1");
 * const users = Request.get("/users").pipe(api);
 * const teams = Request.get("/teams").pipe(api);
 * ```
 *
 * @example
 * ```ts
 * import { Context, Effect } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * class ApiHost extends Context.Service<ApiHost, string>()("app/ApiHost") {}
 * const discovered = Effect.gen(function* () {
 *   const host = yield* ApiHost;
 *   return `https://${host}/api/v1`;
 * });
 * const users = Request.get("/users").pipe(Request.baseUrl(discovered));
 * // The request needs ApiHost, as it would need any other service.
 * ```
 *
 * @remarks
 * The base is joined after path preparation. With the default URL policy, an absolute request
 * URL bypasses it; a leading `/` on a relative path keeps the base's prefix. Calling this again
 * replaces the base, rather than appending to it, and {@link mapBaseUrl} extends it. Keep query
 * fields in request combinators. A fragment in the base is taken off before joining and used if the
 * request has none of its own.
 *
 * An Effect supplies a location that is not known when the request is defined, from a service or a
 * `Config` value, say. Its failures and services join the request's type, so leaving out a service
 * is a compile error. It runs once per evaluation, after the input is encoded and before any
 * attempt, so every retry uses the same base. Its failure is returned as it is, before anything is
 * sent, and a retry policy does not repeat it. What it supplies is treated exactly as text would
 * be, including by a replaced `UrlEncoding.join`.
 *
 * A location that must change between attempts belongs in `Operation.make`'s `transformClient`. A
 * base that is replaced never runs, though the request's types keep what it added.
 */
export const baseUrl =
  <E2 = never, R2 = never>(url: string | Effect.Effect<string, E2, R2>) =>
  <I, E, R>(self: Request<I, E, R>): Request<I, E | E2, R | R2> =>
    construct({ ...self.declaration, baseUrl: url }, self.prepare);

/** A request's base URL as an Effect, whichever form it was declared in. */
const resolveBaseUrl = ({ baseUrl: url }: Declaration) =>
  typeof url === "string" ? Effect.succeed(url) : url;

/**
 * Change the base URL, whether it is text or an Effect, to extend a prefix or swap part of it.
 *
 * @example
 * ```ts
 * import { Request } from "viell-effect-schema-http";
 * const api = Request.baseUrl("https://api.example.test/api/v1");
 * const toAdmin = (url: string) => `${url}/admin`;
 * const admin = Request.mapBaseUrl(toAdmin);
 * const listUsers = Request.get("/users").pipe(api, admin);
 * // https://api.example.test/api/v1/admin/users
 * ```
 *
 * @remarks
 * Use it where a request holds a base you cannot read, as an imported definition does, or one that
 * is not known yet. `f` runs during preparation, once per evaluation, and receives the base as it
 * stands at this step, so `""` where none is set. That is the whole text, including any query or
 * fragment in it, and what `f` returns is joined exactly as a base from {@link baseUrl} would be. A
 * later {@link baseUrl} replaces the result. An exception from `f` is an {@link InvalidRequest}.
 */
export const mapBaseUrl =
  (f: (url: string) => string): Edit =>
  (self) =>
    construct(
      {
        ...self.declaration,
        baseUrl: Effect.flatMap(resolveBaseUrl(self.declaration), (url) =>
          Effect.try({
            try: () => f(url),
            catch: (cause) =>
              new InvalidRequest({
                message: "Failed to map the request's base URL",
                cause,
              }),
          }),
        ),
      },
      self.prepare,
    );

/** Header names compare without case; each line keeps the spelling it was given. */
const foldHeader: Fields.Fold = (name) => name.toLowerCase();

/** Fields a body's encoder supplies unless the request says otherwise. */
const bodyFields = ["content-type", "content-length"] as const;

/** Headers the library supplies by itself: `Accept` from an operation, and the body fields. */
const automaticHeaders: ReadonlySet<string> = new Set([
  "accept",
  ...bodyFields,
]);

/** A raw edit: a request's fields change, and its input, errors and services stay. */
type Edit = <I, E, R>(self: Request<I, E, R>) => Request<I, E, R>;

/** A raw edit's result: a group's declarations, and the names it removed and found none of. */
interface Edited<A> {
  readonly fields: Fields.Fields<A>;
  readonly missed: ReadonlyArray<string>;
}

const unchanged = <A>(fields: Fields.Fields<A>): Edited<A> => ({
  fields,
  missed: [],
});

/** Remove a name's declarations, or only those with a fixed value, noting a name with none. */
const removeFrom = <A>(
  edited: Edited<A>,
  name: string,
  value?: A,
  fold?: Fields.Fold,
): Edited<A> => {
  const fields = Fields.remove(edited.fields, name, value, fold);
  return {
    fields,
    missed:
      fields.length < edited.fields.length
        ? edited.missed
        : [...edited.missed, name],
  };
};

/** Replace a name's declarations, which is a removal when no value is left. */
const replaceIn = <A>(
  edited: Edited<A>,
  name: string,
  values: ReadonlyArray<Fields.Value<A>>,
  fold?: Fields.Fold,
): Edited<A> =>
  values.length === 0
    ? removeFrom(edited, name, undefined, fold)
    : {
        ...edited,
        fields: Fields.replace(edited.fields, name, values, fold),
      };

/**
 * Keep the names a removal found no raw value of, when a schema states the group. Every name in
 * such a group is the schema's, which the removal cannot take out.
 */
const keepMissed = (
  declaration: Declaration,
  group: SchemaGroup,
  missed: ReadonlyArray<string>,
): Declaration["refusedRemovals"] =>
  missed.length === 0 || (declaration.boundGroups.get(group) ?? 0) === 0
    ? declaration.refusedRemovals
    : new Map([
        ...declaration.refusedRemovals,
        [group, [...(declaration.refusedRemovals.get(group) ?? []), ...missed]],
      ]);

const editHeaders =
  (
    edit: (fields: Fields.Fields) => Edited<string>,
    removed: (names: ReadonlySet<string>) => ReadonlySet<string> = (names) =>
      names,
  ): Edit =>
  (self) => {
    const { fields, missed } = edit(self.declaration.headers);
    return construct(
      {
        ...self.declaration,
        headers: fields,
        removedHeaders: removed(self.declaration.removedHeaders),
        refusedRemovals: keepMissed(self.declaration, "headers", missed),
      },
      self.prepare,
    );
  };

const editQuery =
  (
    edit: (fields: Fields.Fields<string | null>) => Edited<string | null>,
  ): Edit =>
  (self) => {
    const { fields, missed } = edit(self.declaration.query);
    return construct(
      {
        ...self.declaration,
        query: fields,
        refusedRemovals: keepMissed(self.declaration, "query", missed),
      },
      self.prepare,
    );
  };

/**
 * Set a raw header, replacing every existing line with that name, or set several from an object.
 *
 * @example
 * ```ts
 * import { Request } from "viell-effect-schema-http";
 * const request = Request.get("https://api.example.test/things").pipe(
 *   Request.setHeader("X-One", "1"),
 *   Request.setHeader({ "X-Two": "2", "X-Three": () => "3" }),
 * );
 * ```
 *
 * @remarks
 * Names compare without case, and the new line keeps the spelling of this call. A declared
 * `Accept`, `Content-Type` or `Content-Length` replaces the automatic value, before or after the
 * body.
 *
 * A raw header cannot sit beside a {@link headers} schema: the group holds raw values or one
 * schema's output, and a request with both fails with {@link InvalidRequest} before anything is
 * read, even when a computed value returns `undefined`. Use {@link unbind} to turn a schema-backed
 * group back into raw values.
 *
 * In the object form each key replaces its name as above, in key order, and other names stay. A key
 * set to `undefined` removes that name's declarations and stops no automatic value, which is what
 * {@link removeHeader} is for. Beside a header schema it is a removal, refused as
 * {@link removeHeader} describes when there is no raw line to take out. A defined enumerable symbol
 * field throws `TypeError`, because no header line can carry it.
 */
export const setHeader: {
  (name: string, value: FieldValue): Edit;
  (fields: HeaderFields): Edit;
} = (first: string | HeaderFields, value?: FieldValue) => {
  if (typeof first !== "string")
    GroupEncoding.checkRecordNames("header", first);
  const entries =
    typeof first === "string"
      ? [[first, value] as const]
      : Object.entries(first);
  return editHeaders((fields) =>
    entries.reduce(
      (edited, [name, entry]) =>
        replaceIn(edited, name, entry === undefined ? [] : [entry], foldHeader),
      unchanged(fields),
    ),
  );
};

/**
 * Add a raw header line after the existing lines, preserving repetition.
 *
 * @remarks
 * Each line keeps the spelling of its call. It is a raw value, so it cannot sit beside a
 * {@link headers} schema, as {@link setHeader} describes. Sending separate lines requires a provider
 * that supports them; Fetch may combine or restrict headers.
 */
export const appendHeader = (name: string, value: FieldValue) =>
  editHeaders((fields) => unchanged(Fields.append(fields, name, value)));

/**
 * Remove a raw header, or only its declarations with the supplied fixed value.
 *
 * @remarks
 * Names compare without case. Value functions are never evaluated to compare with `value`.
 *
 * Beside a {@link headers} schema it takes out raw lines, such as those a shared transform set, and
 * leaves what the schema writes. The schema writes every other name in the group, so a removal that
 * finds no raw line to take out fails with {@link InvalidRequest} when the request is prepared,
 * unless it stops an automatic value as below. To send a field only sometimes, make it optional in
 * the schema.
 *
 * Without a value, this also stops the library's automatic value for that name: an operation's
 * `Accept`, or a body's `Content-Type` and `Content-Length`. It stops only that. A value that a
 * later declaration, a header schema or {@link mapEffect} supplies still goes out, and the client
 * may add its own. A computed value that returns `undefined` declares nothing, so the removal stays
 * in force. A removal limited to one value stops nothing, as the name may still be declared.
 */
export const removeHeader = (name: string, value?: string) =>
  editHeaders(
    (fields) => {
      const edited = removeFrom(unchanged(fields), name, value, foldHeader);
      // Stopping the library's own value is an effect of its own, so nothing is missed.
      return value === undefined && automaticHeaders.has(foldHeader(name))
        ? unchanged(edited.fields)
        : edited;
    },
    (names) =>
      value === undefined ? new Set([...names, foldHeader(name)]) : names,
  );

const computedQueryValue =
  (name: string, compute: () => UrlEncoding.QueryValue) => () => {
    const value = compute();
    if (Array.isArray(value))
      throw new TypeError(
        `The computed query field ${JSON.stringify(name)} must return a scalar value`,
      );
    return GroupEncoding.queryScalar(name, value);
  };

/**
 * Set a raw query field, replacing entries with the same case-sensitive name, or set several from
 * an object.
 *
 * @example
 * ```ts
 * import { Request } from "viell-effect-schema-http";
 * const search = Request.get("https://api.example.test/users").pipe(
 *   Request.setQuery({ page: 2, tag: ["a", "b"], preview: null }),
 * );
 * // URL query: ?page=2&tag=a&tag=b&preview
 * ```
 *
 * @remarks
 * `null` produces a bare key, `""` an empty value, and `undefined` omits the entry. Names compare
 * with an entry's decoded name, so this can replace an entry written in the constructor; other
 * entries stay as written.
 *
 * A raw query field cannot sit beside a {@link query} schema: the group holds raw values or one
 * schema's output, and a request with both fails with {@link InvalidRequest} before anything is
 * read, even when a computed value returns `undefined`. Use {@link unbind} to turn a schema-backed
 * group back into raw values. A value that leaves nothing under its name, `undefined` or an empty
 * list, is a removal instead, refused beside a schema as {@link removeQuery} describes when there
 * is no raw entry to take out.
 *
 * The object form takes {@link QueryFields}. Each key replaces its name as above, in key order, and
 * other names stay. Both forms throw `TypeError` when a fixed value cannot be written, as
 * `UrlEncoding.queryEntries` describes, and the object form also for a defined enumerable symbol
 * field. A computed value must return a scalar or `undefined`. Use {@link appendQuery} for exact
 * order across repeated names.
 */
export const setQuery: {
  (name: string, value: FieldValue<string | null>): Edit;
  (fields: QueryFields): Edit;
} = (first: string | QueryFields, value?: FieldValue<string | null>) => {
  if (typeof first !== "string") GroupEncoding.checkRecordNames("query", first);
  const entries: ReadonlyArray<readonly [string, QueryFields[string]]> =
    typeof first === "string" ? [[first, value]] : Object.entries(first);
  return editQuery((fields) =>
    entries.reduce(
      (edited, [name, entry]) =>
        replaceIn(
          edited,
          name,
          typeof entry === "function"
            ? [computedQueryValue(name, entry)]
            : UrlEncoding.queryEntries([[name, entry]]).map(([, text]) => text),
        ),
      unchanged(fields),
    ),
  );
};

/**
 * Append a raw query entry, preserving order and repeated names.
 *
 * @remarks
 * Uses the same value rules as {@link setQuery}. It is a raw value, so it cannot sit beside a
 * {@link query} schema.
 */
export const appendQuery = (name: string, value: FieldValue<string | null>) =>
  editQuery((fields) => {
    const entry =
      typeof value === "function"
        ? computedQueryValue(name, value)
        : GroupEncoding.queryScalar(name, value);
    return unchanged(
      entry === undefined ? fields : Fields.append(fields, name, entry),
    );
  });

/**
 * Remove a raw query field, or only declarations with the supplied fixed value.
 *
 * @remarks
 * Names compare with case, and both names and values compare with an entry's decoded form. Value
 * functions are not evaluated for comparison.
 *
 * Beside a {@link query} schema it takes out raw entries, such as one written in the constructor,
 * and leaves what the schema writes. The schema writes every other name in the group, so a removal
 * that finds no raw entry to take out fails with {@link InvalidRequest} when the request is
 * prepared: removing a field the schema states does not stop the schema writing it. To send a field
 * only sometimes, make it optional in the schema; to drop it, replace the schema with
 * {@link unbind}. A removal while no schema states the group is a raw edit, as before.
 */
export const removeQuery = (name: string, value?: string | null) =>
  editQuery((fields) => removeFrom(unchanged(fields), name, value));

/** Put entries after the existing ones, in place of every entry under the `keys` names. */
const replaceQuery = (
  draft: Draft,
  entries: ReadonlyArray<
    readonly [string, string | null, written?: string | undefined]
  >,
  keys: ReadonlySet<string> = new Set(entries.map(([key]) => key)),
): Draft => {
  const added = entries.map(([key, value]): UrlParam => [key, value ?? ""]);
  const bareKeys = new Set(
    Array.from(draft.bareKeys).filter(([key]) => !keys.has(key)),
  );
  const queryText = new Map(
    Array.from(draft.queryText).filter(([[key]]) => !keys.has(key)),
  );
  entries.forEach(([, value, written], index) => {
    if (value === null) bareKeys.add(added[index]!);
    if (written !== undefined) queryText.set(added[index]!, written);
  });
  const { request } = draft;
  const params = [
    ...request.urlParams.params.filter(([key]) => !keys.has(key)),
    ...added,
  ];
  return {
    ...draft,
    request: HttpClientRequest.makeWith(
      request.method,
      request.url,
      UrlParams.make(params),
      request.hash,
      request.headers,
      request.body,
    ),
    bareKeys,
    queryText,
  };
};

/** What a native query entry holds: text, or `null` for a bare key. */
const queryValue = (draft: Draft, param: UrlParam): string | null =>
  draft.bareKeys.has(param)
    ? null
    : Redacted.isRedacted(param[1])
      ? Redacted.value(param[1])
      : param[1];

const listNames = (names: ReadonlyArray<string>): string =>
  Array.from(new Set(names), (name) => JSON.stringify(name)).join(", ");

const invalidHeaderFields = (cause: TypeError) =>
  new InvalidRequest({
    message: cause.message,
    cause,
  });

/** After an encoder set the body fields, apply what the request itself says about them. */
const applyDeclaredBodyFields = (
  encoded: HttpClientRequest.HttpClientRequest,
  prepared: Draft,
): HttpClientRequest.HttpClientRequest => {
  const declared = Transport.toHeaders(prepared.headerLines);
  return HttpClientRequest.updateHeaders(encoded, (fields) =>
    bodyFields.reduce((result, name) => {
      const value =
        declared[name] ??
        (prepared.removedHeaders.has(name)
          ? prepared.request.headers[name]
          : result[name]);
      return value === undefined
        ? Headers.remove(result, name)
        : Headers.set(result, name, value);
    }, fields),
  );
};

/**
 * A request's input once a binding has added the property `P`: `P` alone for a request that took
 * `undefined`, and both otherwise.
 *
 * @remarks
 * A request with no bindings takes `undefined`, so a binding replaces that input instead of joining
 * it. An impossible input, `never`, stays impossible.
 */
export type Bound<I, P> = [I] extends [never]
  ? never
  : [I] extends [undefined]
    ? P
    : I & P;

/** A query or header binding needs its key only when its input cannot be an empty object. */
type GroupInput<K extends "query" | "headers", A> =
  Record<never, never> extends A
    ? { readonly [P in K]?: A }
    : { readonly [P in K]: A };

/** The input a group binding replaces: the request's own, without that group's property. */
type Rebound<I, K extends SchemaGroup, A> = Bound<
  Unbound<I, K>,
  GroupInput<K, A>
>;

/**
 * A group's value in the call's input, own or inherited, as a body or a rendered path is read:
 * `{}` when the input leaves the group out.
 */
const groupInput = (input: unknown, group: SchemaGroup): unknown =>
  Predicate.isObjectKeyword(input) && group in input
    ? (input as Record<SchemaGroup, unknown>)[group]
    : {};

/**
 * Bind one schema to a group and write what the schema writes with `write`. A second binding of the
 * group, with no {@link unbind} between, fails when the request is prepared.
 */
const bindGroup =
  <S extends Schema.Top, K extends SchemaGroup>(
    contract: S,
    group: K,
    write: (
      draft: Draft,
      output: unknown,
    ) => Effect.Effect<Draft, InvalidRequest>,
  ) =>
  <I, E, R>(
    self: Request<I, E, R>,
  ): Request<
    Rebound<I, K, Input<S>>,
    E | Schema.SchemaError | InvalidRequest,
    R | S["EncodingServices"] | S["DecodingServices"]
  > => {
    const encode = Inputs.encoder(contract, contract);
    return construct(
      {
        ...self.declaration,
        boundGroups: new Map([
          ...self.declaration.boundGroups,
          [group, (self.declaration.boundGroups.get(group) ?? 0) + 1],
        ]),
      },
      Effect.fnUntraced(function* (input: never, draft: Draft) {
        if (draft.unbound.has(group)) return yield* self.prepare(input, draft);
        const options = yield* InputOptions.current;
        const output = yield* encode(
          groupInput(input, group) as Input<S>,
          options,
        );
        const prepared = yield* self.prepare(input, {
          ...draft,
          unbound: new Set([...draft.unbound, group]),
        });
        return yield* write(prepared, output);
      }),
    ) as never;
  };

/** Read a group's output as fields, or fail as the schema not encoding a group. */
const groupFields = (group: "header" | "query", output: unknown) => {
  const invalidOutput = (cause?: TypeError) =>
    new InvalidRequest({
      message: `The ${group} schema must encode a field record or field pairs${cause === undefined ? "" : `: ${cause.message}`}`,
      ...(cause === undefined ? {} : { cause }),
    });
  return Predicate.isObjectKeyword(output)
    ? checkGroup(
        () => FieldPairs.read(output),
        FieldPairs.isMalformedPair,
        invalidOutput,
      )
    : Effect.fail(invalidOutput());
};

/**
 * Bind a schema to the call's `{ headers }` input.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const Credentials = Schema.Struct({ authorization: Schema.String });
 * const listThings = Request.get("https://api.example.test/things").pipe(
 *   Request.headers(Credentials),
 * );
 * // Input: { headers: { authorization: "Bearer token" } }
 * ```
 *
 * @remarks
 * The schema states the whole header group. The input is an {@link Input} of the schema, and the
 * schema's output, a record of text values or a list of name and value pairs, becomes the header
 * lines in its order and spelling. A raw header from {@link setHeader} or {@link appendHeader}
 * cannot sit beside it: a request with both fails with {@link InvalidRequest} before anything is
 * read, and so does a {@link removeHeader} with no raw line to take out. One schema states the
 * group, so a second header schema fails the same way until {@link unbind} removes the first. The
 * request's type does not record the schema, so each of these compiles and is refused when it is
 * prepared, on every call. To share headers across requests, compose the schemas with Effect, as in
 * `Schema.Struct({ ...ApiHeaders.fields, ...ThingHeaders.fields })`, and bind the result.
 *
 * When {@link Input} accepts `{}`, the `headers` key is optional, as with an all-optional struct. A
 * group the input leaves out is read as `{}` and still goes through the schema, including its
 * checks and constructor defaults. The invocation object is still required.
 *
 * A header value the schema writes has to be text, and a field pair has to be a two-position array
 * with a string name; anything else fails with {@link InvalidRequest} before dispatch. A field the
 * schema produces wins over an automatic `Accept`, `Content-Type` or `Content-Length`, whether the
 * schema is bound before or after the body. An optional field left out declares nothing, so the
 * automatic value still applies. Header values are text, so a schema writes its own: HTTP date
 * headers are not ISO text, and `Schema.DateTimeUtcFromHttpDate` writes them.
 */
export const headers = <
  S extends Schema.Top &
    Schema.ConstraintCodec<unknown, Transport.HeaderInput, unknown, unknown>,
>(
  contract: S,
) =>
  bindGroup(contract, "headers", (prepared, output) =>
    Effect.gen(function* () {
      const fields = yield* groupFields("header", output);
      const lines = yield* checkGroup(
        () => GroupEncoding.headerEntries(fields),
        GroupEncoding.isInvalidHeaderValue,
        invalidHeaderFields,
      );
      return {
        ...prepared,
        request: HttpClientRequest.setHeaders(
          prepared.request,
          Transport.toHeaders(lines),
        ),
        headerLines: [...prepared.headerLines, ...lines],
      };
    }),
  );

/**
 * Bind a schema to the call's `{ query }` input.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const search = Request.get("https://api.example.test/users").pipe(
 *   Request.query(Schema.Struct({ page: Schema.FiniteFromString })),
 * );
 * // Input: { query: { page: 2 } }; URL query: ?page=2
 * ```
 *
 * @remarks
 * The schema states the whole query group. The input is an {@link Input} of the schema, and the
 * schema encodes to `UrlEncoding.QueryInput`: a record or a list of field pairs. A raw query field,
 * including one written in the constructor, cannot sit beside it: a request with both fails with
 * {@link InvalidRequest} before anything is read, and so does a {@link removeQuery} with no raw
 * entry to take out. One schema states the group, so a second query schema fails the same way. The
 * request's type does not record the schema, so each of these compiles and is refused when it is
 * prepared, on every call. Compose the fields into one schema, or adjust a definition where it is
 * used with {@link unbind} and a new binding. {@link unbind} also turns the group back into raw
 * values.
 *
 * When {@link Input} accepts `{}`, the `query` key is optional, as with an all-optional struct. A
 * group the input leaves out is read as `{}` and still goes through the schema, including its
 * checks and constructor defaults. The invocation object is still required.
 *
 * An encoded field must be a query scalar or a list of query scalars, as `UrlEncoding.QueryValue`
 * describes; a `Date` is written as ISO text and `null` as a bare key. Anything else fails with
 * {@link InvalidRequest} naming the field. A `?` in a base URL or path output is text in the URL,
 * not a field, so it is outside the group.
 */
export const query = <
  S extends Schema.Top &
    Schema.ConstraintCodec<unknown, UrlEncoding.QueryInput, unknown, unknown>,
>(
  contract: S,
) =>
  bindGroup(contract, "query", (prepared, output) =>
    Effect.gen(function* () {
      const fields = yield* groupFields("query", output);
      const entries = yield* checkGroup(
        () => GroupEncoding.queryEntries(fields),
        GroupEncoding.isInvalidQueryValue,
        (cause) => new InvalidRequest({ message: cause.message, cause }),
      );
      return replaceQuery(prepared, entries);
    }),
  );

/** A renderer: what to add to the path, from the encoded value and the path-value encoder. */
type PathRenderer<A> = (
  value: A,
  encode: UrlEncoding.Service["path"],
) => string;

/** Put text after the path so far, exactly as written. */
const extendPath = (draft: Draft, text: string): Draft => ({
  ...draft,
  request: HttpClientRequest.setUrl(
    draft.request,
    `${draft.request.url}${text}`,
  ),
});

/** Add to the path what `render` makes of the encoded `{ path }` input. */
const bindPath =
  <In, A, E2, R2>(
    encode: (
      input: In,
      options: SchemaAST.ParseOptions,
    ) => Effect.Effect<A, E2, R2>,
    render: PathRenderer<A>,
  ) =>
  <I, E, R>(
    self: Request<I, E, R>,
  ): Request<
    Bound<I, { readonly path: In }>,
    E | E2 | InvalidRequest,
    R | R2
  > =>
    construct(
      self.declaration,
      Effect.fnUntraced(function* (
        input: I & { readonly path: In },
        draft: Draft,
      ) {
        if (draft.unbound.has("path")) return yield* self.prepare(input, draft);
        const encoded = yield* encode(input.path, yield* InputOptions.current);
        const encoding = yield* UrlEncoding.UrlEncoding;
        const prepared = yield* self.prepare(input, draft);
        const added = yield* Effect.try({
          try: () => render(encoded, encoding.path),
          catch: (cause) =>
            new InvalidRequest({
              message: "Failed to render the request path",
              cause,
            }),
        });
        return extendPath(prepared, added);
      }),
    ) as never;

/** What a {@link PathValue}'s schema may encode to: one value with an obvious URL text. */
export type PathScalar = string | number | bigint | boolean;

/** A schema that encodes to one {@link PathScalar}, so its value fits in a path. */
export type PathSchema = Schema.Top &
  Schema.ConstraintCodec<unknown, PathScalar, unknown, unknown>;

/**
 * A named value for a {@link path} template.
 *
 * @remarks
 * Declare one with {@link pathValue}. `name` is its field under `path` in the input, and `schema` is
 * what checks and encodes it.
 */
export interface PathValue<
  K extends string = string,
  S extends PathSchema = PathSchema,
> {
  /** The value's field under `path` in the input. */
  readonly name: K;
  /** What checks and encodes the value. */
  readonly schema: S;
}

/**
 * Declare a named value for a {@link path} template.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const customer = Request.pathValue("customer");
 * const calendar = Request.pathValue("calendar", Schema.FiniteFromString);
 * const getCalendar = Request.get("").pipe(
 *   Request.path`/customers/${customer}/calendars/${calendar}`,
 * );
 * // Input: { path: { customer: "a/b", calendar: 7 } }
 * ```
 *
 * @remarks
 * The value arrives under its name in `{ path }`, and without a schema it is a string. A schema has
 * to encode to one {@link PathScalar}, and a value that gets past that type, as under `Schema.Any`,
 * is an {@link InvalidRequest}. The input is an {@link Input} of the schema, in either of its forms.
 * Declare a value once and reuse it across templates and definitions.
 */
export const pathValue: {
  <const K extends string>(name: K): PathValue<K, typeof Schema.String>;
  <const K extends string, S extends PathSchema>(
    name: K,
    schema: S,
  ): PathValue<K, S>;
} = (name: string, schema: PathSchema = Schema.String) =>
  ({ name, schema }) as never;

/** Add fixed text, which needs no input and cannot fail. */
const fixedPath =
  (text: string): Edit =>
  (self) =>
    construct(self.declaration, (input, draft) =>
      draft.unbound.has("path")
        ? self.prepare(input, draft)
        : Effect.map(self.prepare(input, draft), (prepared) =>
            extendPath(prepared, text),
          ),
    );

const isPathScalar = (value: unknown): value is PathScalar =>
  ["string", "number", "bigint", "boolean"].includes(typeof value);

/**
 * What a template found in its `path` for one name: the field's value, no field, or the `path`
 * itself when Effect does not read it as an object.
 */
type TemplateField =
  | { readonly value: unknown }
  | { readonly missing: true }
  | { readonly refused: unknown };

/**
 * Read one field from `path` as Effect reads a struct's field: own or inherited, by the rule of the
 * installed version. A getter's defect stays a defect, as in Effect.
 */
const fieldReader = (name: string) => {
  const read = Schema.decodeUnknownEffect(
    Schema.Struct({ [name]: Schema.optionalKey(Schema.Unknown) }),
  );
  return (path: unknown): Effect.Effect<TemplateField> =>
    read(path, { onExcessProperty: "ignore" }).pipe(
      Effect.map((found): TemplateField =>
        Object.hasOwn(found, name)
          ? { value: (found as Record<string, unknown>)[name] }
          : { missing: true },
      ),
      Effect.orElseSucceed((): TemplateField => ({ refused: path })),
    );
};

/**
 * The input a path value's schema reads: its one field, in an object with no prototype, so the
 * schema finds no other field and names this one in an error. A refused `path` is handed on as it
 * is, so the schema refuses it as plain Effect would.
 */
const fieldInput = (field: TemplateField, name: string): unknown => {
  if ("refused" in field) return field.refused;
  const input: Record<string, unknown> = Object.create(null);
  if ("value" in field) input[name] = field.value;
  return input;
};

/**
 * Write one value of a template as text, from the field the template read for it.
 *
 * @remarks
 * The value goes through a struct of its one field, so an error names it. An optional key or
 * `Schema.Any` gets past the type of {@link PathSchema}, so the value is checked here rather than
 * written as `undefined` or `[object Object]`.
 */
const pathValueEncoder = ({ name, schema }: PathValue) => {
  const contract = Schema.Struct({ [name]: schema });
  const encode = Inputs.encoder(contract, contract);
  return (field: TemplateField, options: SchemaAST.ParseOptions) =>
    Effect.flatMap(
      encode(fieldInput(field, name) as never, options),
      ({ [name]: value }) =>
        isPathScalar(value)
          ? Effect.succeed(String(value))
          : Effect.fail(
              new InvalidRequest({
                message: `The path value ${JSON.stringify(name)} did not encode to one value`,
              }),
            ),
    );
};

/** Bind a template: each value goes through its own schema, and its text stays as written. */
const templatePath = (
  text: TemplateStringsArray,
  values: ReadonlyArray<PathValue>,
) => {
  const readers = new Map(values.map(({ name }) => [name, fieldReader(name)]));
  const encoders = values.map((value) => ({
    name: value.name,
    encode: pathValueEncoder(value),
  }));
  return encoders.length === 0
    ? fixedPath(text.raw[0]!)
    : bindPath(
        // Each field is read when its value is written, so the first failure stops the reading as
        // in Effect, and a name the template repeats is read once.
        (input: never, options) =>
          Effect.suspend(() => {
            const read = new Map<string, TemplateField>();
            return Effect.forEach(encoders, ({ name, encode }) =>
              Effect.flatMap(
                read.has(name)
                  ? Effect.succeed(read.get(name)!)
                  : Effect.tap(readers.get(name)!(input), (field) =>
                      Effect.sync(() => read.set(name, field)),
                    ),
                (field) => encode(field, options),
              ),
            );
          }),
        (encoded, encode) =>
          encoded.reduce(
            (added, value, index) =>
              `${added}${encode(value)}${text.raw[index + 1]!}`,
            text.raw[0]!,
          ),
      );
};

const isTemplate = (
  value: TemplateStringsArray | Schema.Top,
): value is TemplateStringsArray => Array.isArray(value);

/** Bind a renderer: it receives its schema's encoded value and the path-value encoder. */
const renderedPath = <S extends Schema.Top>(
  contract: S,
  render: PathRenderer<S["Encoded"]>,
) => bindPath(Inputs.encoder(contract, contract), render);

/**
 * Add to the request's path, from a template or from a renderer.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const customer = Request.pathValue("customer");
 * const calendar = Request.pathValue("calendar", Schema.FiniteFromString);
 * const getCalendar = Request.get("").pipe(
 *   Request.baseUrl("https://api.example.test/v1"),
 *   Request.path`/customers/${customer}/calendars/${calendar}`,
 * );
 * // Input: { path: { customer: "a/b", calendar: 7 } }
 * // URL: https://api.example.test/v1/customers/a%2Fb/calendars/7
 * ```
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const listFolder = Request.get("/files").pipe(
 *   Request.path(Schema.String, (folder, encode) =>
 *     folder === "" ? "/" : `/${folder.split("/").map(encode).join("/")}/`,
 *   ),
 * );
 * // Input: { path: "a b/c" }; URL: /files/a%20b/c/
 * ```
 *
 * @remarks
 * The path is the constructor's path followed by what each `path` call adds, in order, joined
 * exactly as written. The library adds no `/` and removes none, so `/users` and `42` make
 * `/users42`, and `/users/` and `/42` make `/users//42`. The base URL is joined afterwards. A `?` or
 * `#` in the text is URL syntax, so a `#` starts the fragment for all that follows it. A fragment
 * moves to the compiled request's `hash`, so the query still goes before it. The result is passed
 * to the client as written, and the client may rewrite or refuse it.
 *
 * Use a template when the path has a fixed shape. Only a {@link pathValue} can go in one, so each
 * value has its schema and always goes through the active `UrlEncoding` path encoder, and a run-time
 * string is a compile error. A template with no values adds fixed text. The text is used as written
 * and never parsed, so a backslash is a backslash and not an escape. Stacked templates add their
 * fields to one `path` input, and a name used more than once gets the same value.
 *
 * Use a renderer when the shape of the path depends on the value, such as a value holding several
 * segments or a whole URL. It receives the schema-encoded value and the active path-value encoder,
 * and escaping each dynamic value is up to it. The value under `path` is an {@link Input} of the
 * schema, so a scalar schema takes a scalar and a struct takes its fields. A scalar is one value for
 * the whole `path`, so it does not stack with another scalar of a different type or with a template.
 * A struct reads the whole `path` input as one value, so beside a template it has to state the
 * template's fields too: under the strict {@link ParseOptions}, a field it does not state is
 * refused.
 *
 * Encoding does not make a value safe. A `/` in a value cannot add a segment, but `..` and an empty
 * string have nothing to encode, and the client may resolve a dot segment. Constrain a value from a
 * user in its schema.
 *
 * {@link unbind} removes what earlier calls added, and {@link setPath} replaces the constructor's
 * text. Renderer or path-encoding exceptions become {@link InvalidRequest}; schema failures remain
 * `SchemaError` values.
 */
export const path: {
  (text: TemplateStringsArray): Edit;
  <const V extends readonly [PathValue, ...ReadonlyArray<PathValue>]>(
    text: TemplateStringsArray,
    ...values: V
  ): <I, E, R>(
    self: Request<I, E, R>,
  ) => Request<
    Bound<
      I,
      {
        readonly path: {
          readonly [P in V[number] as P["name"]]: Input<P["schema"]>;
        };
      }
    >,
    E | Schema.SchemaError | InvalidRequest,
    | R
    | V[number]["schema"]["EncodingServices"]
    | V[number]["schema"]["DecodingServices"]
  >;
  <S extends Schema.Top>(
    contract: S,
    render: (
      value: S["Encoded"],
      encode: UrlEncoding.Service["path"],
    ) => string,
  ): <I, E, R>(
    self: Request<I, E, R>,
  ) => Request<
    Bound<I, { readonly path: Input<S> }>,
    E | Schema.SchemaError | InvalidRequest,
    R | S["EncodingServices"] | S["DecodingServices"]
  >;
} = (
  first: TemplateStringsArray | Schema.Top,
  ...rest: ReadonlyArray<PathValue> | readonly [PathRenderer<never>]
) =>
  (isTemplate(first)
    ? templatePath(first, rest as ReadonlyArray<PathValue>)
    : renderedPath(first, rest[0] as PathRenderer<unknown>)) as never;

/**
 * Replace the constructor's path, leaving every {@link path} binding in place.
 *
 * @example
 * ```ts
 * import { Request } from "viell-effect-schema-http";
 * const id = Request.pathValue("id");
 * const current = Request.get("/things").pipe(Request.path`/${id}`);
 * const legacy = current.pipe(Request.setPath("/legacy/things"));
 * // Input: { path: { id: "a" } }; URL: /legacy/things/a
 * ```
 *
 * @remarks
 * Only the path changes. A constructor's query and fragment stay, and a `?` or `#` in this text is
 * URL text, as it is in {@link path}. To replace a whole path, use {@link unbind} and this together.
 */
export const setPath =
  (url: string): Edit =>
  (self) =>
    construct({ ...self.declaration, url }, self.prepare);

/**
 * Bind an encoder to the call's `{ body }` input.
 *
 * @remarks
 * The body is encoded once per operation evaluation. Its encoder supplies `Content-Type` and
 * `Content-Length`; multipart metadata is supplied by the transport. A value the request declares
 * for either field wins, before or after this binding, and {@link removeHeader} stops the automatic
 * value. Neither changes the encoded bytes.
 *
 * Any method can carry a body, and the library adds no check of its own. A client can refuse the
 * request: `fetch` does so for GET and HEAD, which surfaces as a transport failure.
 */
export const body =
  <A, E2, R2>(codec: Body.Encoder<A, E2, R2>) =>
  <I, E, R>(
    self: Request<I, E, R>,
  ): Request<Bound<I, { readonly body: A }>, E | E2, R | R2> =>
    construct(
      self.declaration,
      Effect.fnUntraced(function* (
        input: I & { readonly body: A },
        draft: Draft,
      ) {
        if (draft.unbound.has("body")) return yield* self.prepare(input, draft);
        const encoded = yield* codec.encode(input.body);
        const prepared = yield* self.prepare(input, draft);
        return {
          ...prepared,
          request: applyDeclaredBodyFields(
            HttpClientRequest.setBody(prepared.request, encoded),
            prepared,
          ),
        };
      }),
    ) as never;

/**
 * A request's input once {@link unbind} has cleared a group: the same, without that property.
 *
 * @remarks
 * An input left with no properties becomes `undefined`, the input of a request with no bindings,
 * so only `undefined` satisfies it and an object that still names the group is a compile error.
 */
export type Unbound<I, K extends Group> = K extends keyof I
  ? [keyof Omit<I, K>] extends [never]
    ? undefined
    : Omit<I, K>
  : I;

/**
 * Remove a group's earlier bindings, their input and the shape they state.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const paged = Request.get("https://api.example.test/things").pipe(
 *   Request.query(Schema.Struct({ page: Schema.FiniteFromString })),
 * );
 * const sorted = paged.pipe(
 *   Request.unbind("query"),
 *   Request.query(Schema.Struct({ sort: Schema.String })),
 * );
 * // Input: { query: { sort: "name" } }; URL query: ?sort=name
 * ```
 *
 * @remarks
 * Takes `"path"`, `"query"`, `"headers"` or `"body"`, and affects only bindings before it. A
 * {@link query} or {@link headers} schema states its whole group, so use this before binding another
 * one, as above, or to turn the group back into raw values. It also clears a path or body binding.
 * Raw declarations stay, and go out once no schema states the group; a schema bound again refuses
 * them until they are removed. A removal refused beside the schema goes with it. A constructor path
 * and query are declarations, so they stay too.
 * For `"path"`, the text of earlier {@link path} calls goes with their values, and {@link setPath}
 * is what changes the constructor's path.
 *
 * Other steps stay as well. A {@link mapEffect} finds the removed property `undefined`, and where
 * no other input is left the whole input is `undefined`, so reading the property there is a defect.
 * After {@link mapInput}, the binding is skipped, but the mapped input keeps whatever the mapping
 * requires. The request's error and service types keep what the removed bindings added.
 */
export const unbind =
  <K extends Group>(group: K) =>
  <I, E, R>(self: Request<I, E, R>): Request<Unbound<I, K>, E, R> =>
    construct(
      {
        ...self.declaration,
        boundGroups: new Map(
          Array.from(self.declaration.boundGroups).filter(
            ([bound]) => bound !== group,
          ),
        ),
        refusedRemovals: new Map(
          Array.from(self.declaration.refusedRemovals).filter(
            ([removed]) => removed !== group,
          ),
        ),
      },
      (input, draft) =>
        self.prepare(input as I, {
          ...draft,
          unbound: new Set([...draft.unbound, group]),
        }),
    );

/**
 * Adapt your application's argument to this request's required input.
 *
 * @remarks
 * Use it to rename fields or supply defaults while preserving schema validation. The mapping
 * runs during preparation; a thrown exception is a defect. It returns the request's whole input,
 * which {@link InputOf} names.
 */
export const mapInput =
  <I, I2>(f: (input: I2) => I) =>
  <E, R>(self: Request<I, E, R>): Request<I2, E, R> =>
    construct(self.declaration, (input, draft) =>
      Effect.suspend(() => self.prepare(f(input), draft)),
    );

/**
 * Edit the native request with an Effect during preparation.
 *
 * @remarks
 * Runs once per evaluation, before attempts, after preceding preparation steps. The base URL
 * and separate query parameters are not yet rendered. Use `Operation.make`'s `transformClient`
 * for per-attempt credentials or signing the materialized URL. Provider normalization still
 * applies afterwards.
 *
 * A transform can be reused on requests whose input contains what its function reads, and a
 * request that takes `undefined` gains that input. Inline callbacks in `pipe` infer their input
 * from the request. This is the deliberate way around a group's schemas: what it edits on the
 * native request is outside their check.
 */
export const mapEffect =
  <I, E2, R2>(
    f: (
      request: HttpClientRequest.HttpClientRequest,
      input: I,
    ) => Effect.Effect<HttpClientRequest.HttpClientRequest, E2, R2>,
  ) =>
  <E, R, I2 extends I = I>(
    self: Request<I, E, R> | Request<I2, E, R> | Request<undefined, E, R>,
  ): Request<I2, E | E2, R | R2> =>
    // A request that takes `undefined` has no use for its input, so it is handed the transform's.
    construct(self.declaration, (input: I2, draft) =>
      Effect.flatMap(self.prepare(input as never, draft), (prepared) =>
        Effect.map(f(prepared.request, input), (request) => ({
          ...prepared,
          request,
        })),
      ),
    );

/**
 * A prepared native request and the header lines a supporting provider can send.
 *
 * @remarks
 * `request.url` holds the joined URL and its query. A fragment is in `request.hash`, as written.
 */
export interface Compiled {
  /** The native request, with its URL and query joined. */
  readonly request: HttpClientRequest.HttpClientRequest;
  /** The header lines, in the spelling they were written with. */
  readonly headerLines: Transport.Lines;
  /** Lowercase header names the request removed, so the library adds no automatic value. */
  readonly removedHeaders: ReadonlySet<string>;
}

const initialDraft = (declaration: Declaration): Draft => {
  // Custom method strings pass through at runtime; the method union is narrower than the transport.
  const native = HttpClientRequest.make(
    declaration.method as HttpMethod.HttpMethod,
  )(declaration.url);
  const headerLines = Fields.resolve(declaration.headers);
  return replaceQuery(
    {
      request: HttpClientRequest.setHeaders(
        // An empty fragment counts, and the options of `make` would skip it.
        declaration.hash === undefined
          ? native
          : HttpClientRequest.setHash(native, declaration.hash),
        Transport.toHeaders(headerLines),
      ),
      headerLines,
      bareKeys: new Set(),
      queryText: new Map(),
      removedHeaders: declaration.removedHeaders,
      unbound: new Set(),
    },
    declaration.query.flatMap((field) =>
      Fields.resolve([field]).map(
        ([key, value]) => [key, value, field[2]] as const,
      ),
    ),
  );
};

/**
 * Render query entries in order. Written text stays as it is, and each run of entries between it
 * goes through the encoder. With no entries at all, the encoder still has its say.
 */
const renderQuery = (draft: Draft, encoding: UrlEncoding.Service): string => {
  const params = draft.request.urlParams.params;
  if (params.length === 0) return encoding.query([]);
  const parts: Array<string> = [];
  let run: Array<readonly [string, string | null]> = [];
  const endRun = () => {
    const rendered = run.length === 0 ? "" : encoding.query(run);
    if (rendered !== "") parts.push(rendered);
    run = [];
  };
  for (const param of params) {
    const written = draft.queryText.get(param);
    if (written !== undefined) {
      endRun();
      parts.push(written);
    } else {
      run.push([param[0], queryValue(draft, param)]);
    }
  }
  endRun();
  return parts.join("&");
};

const finalize = (
  draft: Draft,
  declaration: Declaration,
  baseText: string,
  encoding: UrlEncoding.Service,
): Compiled => {
  const { request } = draft;
  const [base, baseFragment] = splitFragment(baseText);
  const [target, targetFragment] = splitFragment(request.url);
  const [url, joinFragment] = splitFragment(encoding.join(base, target));
  const search = renderQuery(draft, encoding);
  const separator = url.includes("?") ? "&" : "?";
  const compiled = HttpClientRequest.makeWith(
    request.method,
    search !== ""
      ? `${url}${separator}${search}`
      : declaration.emptyQuery && separator === "?"
        ? `${url}?`
        : url,
    UrlParams.empty,
    Option.orElse(request.hash, () =>
      Option.fromUndefinedOr(targetFragment ?? baseFragment ?? joinFragment),
    ),
    request.headers,
    request.body,
  );
  return {
    request: compiled,
    headerLines: Transport.reconcile(draft.headerLines, compiled.headers),
    removedHeaders: draft.removedHeaders,
  };
};

/**
 * What a group's declarations get wrong: more than one schema, raw values beside one, or a removal
 * of a name only the schema writes. Each is named and never shown by value. A computed value counts
 * as a declaration whatever it returns, so the answer does not depend on the call.
 */
const fieldProblems = (declaration: Declaration): ReadonlyArray<string> =>
  (
    [
      [
        "query",
        // A written empty segment has no name, so it is not a field.
        declaration.query
          .filter(([, , written]) => written !== "")
          .map(([name]) => name),
      ],
      ["headers", declaration.headers.map(([name]) => name)],
    ] as const
  ).flatMap(([group, names]) => {
    const schemas = declaration.boundGroups.get(group) ?? 0;
    const removals = declaration.refusedRemovals.get(group) ?? [];
    return [
      ...(schemas > 1
        ? [
            `The ${group} group has ${schemas} schemas, and one schema states a group. Compose their fields into one schema, or use Request.unbind("${group}") before binding another.`,
          ]
        : []),
      ...(schemas > 0 && names.length > 0
        ? [
            `A schema states the ${group} group, so it cannot also hold raw values: ${listNames(names)}. State them in the schema, remove them with Request.${group === "query" ? "removeQuery" : "removeHeader"}, or use Request.unbind("${group}") to send them without a schema.`,
          ]
        : []),
      ...(removals.length > 0
        ? [
            `A schema states the ${group} group, and only the schema writes it, so a removal has no raw value to take out: ${listNames(removals)}. To send a field only sometimes, make it optional in the schema and leave it out of the input, or use Request.unbind("${group}") to replace the schema.`,
          ]
        : []),
    ];
  });

/**
 * Prepare a request and its header lines without sending it.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { Request } from "viell-effect-schema-http";
 * const result = await Effect.runPromise(
 *   Request.compile(Request.get("https://api.example.test/health"), undefined),
 * );
 * // result.request.url === "https://api.example.test/health"
 * ```
 *
 * @remarks
 * Each evaluation resolves computed fields, encodes input and resolves the base URL once, in that
 * order. The returned Effect requires any services used by the input schemas, preparation or the
 * base URL. Before any of that, a group a schema states is checked against its declarations: a raw
 * field there, or a removal with no raw value to take out, fails here with {@link InvalidRequest}
 * whatever the input. A computed field counts whatever it would return, and does not run. Use
 * {@link materialize} when only the native request is needed.
 */
export const compile = Effect.fnUntraced(function* <I, E, R>(
  self: Request<I, E, R>,
  input: I,
): Effect.fn.Return<Compiled, E | InvalidRequest, R> {
  const encoding = yield* UrlEncoding.UrlEncoding;
  const problems = fieldProblems(self.declaration);
  if (problems.length > 0)
    return yield* new InvalidRequest({ message: problems.join(" ") });
  const initial = yield* Effect.try({
    try: () => initialDraft(self.declaration),
    catch: (cause) =>
      new InvalidRequest({
        message: "Failed to materialize request fields",
        cause,
      }),
  });
  const draft = yield* self.prepare(input, initial);
  // Only `baseUrl` and `mapBaseUrl` set an Effect, and what it needs is already in `E` and `R`.
  const baseText = yield* resolveBaseUrl(self.declaration) as Effect.Effect<
    string,
    E | InvalidRequest,
    R
  >;
  return yield* Effect.try({
    try: () => finalize(draft, self.declaration, baseText, encoding),
    catch: (cause) =>
      new InvalidRequest({ message: "Failed to encode request URL", cause }),
  });
});

/**
 * Prepare only the native request, without sending it.
 *
 * @remarks
 * Use {@link compile} to retain the original header-line representation as well.
 */
export const materialize = <I, E, R>(
  self: Request<I, E, R>,
  input: I,
): Effect.Effect<HttpClientRequest.HttpClientRequest, E | InvalidRequest, R> =>
  Effect.map(compile(self, input), (compiled) => compiled.request);
