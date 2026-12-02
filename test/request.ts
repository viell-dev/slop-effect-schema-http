import { Context, Effect, Option, Schema } from "effect";
import * as Request from "../src/http/Request.js";
import * as UrlEncoding from "../src/http/UrlEncoding.js";

/** A lone UTF-16 surrogate: a valid JavaScript string that cannot be percent-encoded. */
export const loneSurrogate = String.fromCharCode(0xd800);

export const compile = <I, E, R>(request: Request.Request<I, E, R>, input: I) =>
  Request.compile(request, input);

export const urlOf = <I, E, R>(request: Request.Request<I, E, R>, input: I) =>
  Effect.map(compile(request, input), (compiled) => compiled.request.url);

/** A compiled request's URL text and fragment, which are separate fields. */
export const targetOf = <I, E, R>(
  request: Request.Request<I, E, R>,
  input: I,
) =>
  Effect.map(compile(request, input), (compiled) => ({
    url: compiled.request.url,
    hash: Option.getOrUndefined(compiled.request.hash),
  }));

/** A binding that renders the fixed text `url` followed by the input. */
export const rendered = (url: string) =>
  Request.path(Schema.String, (value) => `${url}${value}`);

/** A literal passed to the result meets the input directly, so a stray key is an error too. */
export const takes =
  <S extends Schema.Top>(_schema: S) =>
  (_input: Request.Input<S>) =>
    undefined;

/** Read while encoding a header. */
export class Tenant extends Context.Service<Tenant, string>()("test/Tenant") {}

/** The `InvalidRequest` a request fails with. */
export const refusal = <I, E, R>(request: Request.Request<I, E, R>, input: I) =>
  Effect.flatMap(Effect.flip(compile(request, input)), (error) =>
    error instanceof Request.InvalidRequest
      ? Effect.succeed(error)
      : Effect.die(error),
  );

/** What a schema said about a caller's value, which comes before any group check. */
export const schemaFailure = <I, E, R>(
  request: Request.Request<I, E, R>,
  input: I,
) =>
  Effect.flatMap(Effect.flip(compile(request, input)), (error) =>
    error instanceof Schema.SchemaError
      ? Effect.succeed(error.message)
      : Effect.die(error),
  );

/** A request to `/x` with a query schema bound. */
export const queried = <
  S extends Schema.Top &
    Schema.ConstraintCodec<unknown, UrlEncoding.QueryInput, unknown, unknown>,
>(
  schema: S,
) => Request.get("/x").pipe(Request.query(schema));

/** A compiled request's header lines. */
export const linesOf = <I, E, R>(request: Request.Request<I, E, R>, input: I) =>
  Effect.map(compile(request, input), (compiled) => compiled.headerLines);
