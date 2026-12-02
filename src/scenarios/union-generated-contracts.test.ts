/**
 * EXT-37: consumer-authored coverage of generated fields through closed unions.
 * Acceptance: https://github.com/viell-dev/slop-effect-schema-http/issues/143#issuecomment-6727350120
 * Uses only the public API, the README's echo contract and observed physical wire records.
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { headerValues, type Recorded } from "../harness/lane.js";

type Group = "query" | "headers";
type GroupSchema = Schema.Top &
  Schema.ConstraintCodec<
    unknown,
    Readonly<Record<string, string>>,
    never,
    never
  >;
const secret = "hidden-edit";
const empty = function* (): Generator<readonly [string, string]> {};
const at = (origin: string) => Request.get(`${origin}/x`);
const wireName = (group: Group) =>
  group === "query" ? "page_size" : "X-Page-Size";
const fields = () => ({
  limit: Schema.optionalKey(Schema.String).pipe(
    Schema.withConstructorDefault(Effect.succeed("25")),
  ),
  other: Schema.optionalKey(Schema.String),
});
const renamed = (group: Group) =>
  Schema.Struct(fields()).pipe(Schema.encodeKeys({ limit: wireName(group) }));
const bind =
  (group: Group, schema: GroupSchema) =>
  <I, E, R>(
    self: Request.Request<I, E, R>,
  ): Request.Request<
    never,
    E | Schema.SchemaError | Request.InvalidRequest,
    R
  > =>
    group === "query"
      ? Request.query(schema)(self)
      : Request.headers(schema)(self);
const edit = (
  group: Group,
  kind: "set" | "append" | "remove",
  name = wireName(group),
) => {
  if (group === "query") {
    return kind === "set"
      ? Request.setQuery(name, secret)
      : kind === "append"
        ? Request.appendQuery(name, secret)
        : Request.removeQuery(name);
  }
  return kind === "set"
    ? Request.setHeader(name, secret)
    : kind === "append"
      ? Request.appendHeader(name, secret)
      : Request.removeHeader(name);
};
const run = <E>(
  build: (origin: string) => Request.Request<never, E>,
  value: unknown,
) =>
  Effect.gen(function* () {
    const backend = yield* lane.backend("echo", undefined, {
      listener: "socket",
    });
    const result = yield* Operation.make(
      build(backend.origin),
      Response.status(404, Body.text),
    )
      .execute(value as never)
      .pipe(
        Effect.provide(lane.fetchClient),
        Effect.match({
          onFailure: (error) => ({ error }),
          onSuccess: (response) => ({ response }),
        }),
      );
    return { result, ledger: yield* backend.ledger };
  });
type Result = {
  readonly result: { readonly error: unknown } | { readonly response: string };
  readonly ledger: ReadonlyArray<Recorded>;
};
const sent = (
  result: Result,
  group: Group,
  entries: ReadonlyArray<readonly [string, string]>,
) => {
  expect(result.result).toEqual({ response: "Not Found" });
  expect(result.ledger).toHaveLength(1);
  const record = result.ledger[0]!;
  const target =
    group === "query" && entries.length
      ? `/x?${entries.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join("&")}`
      : "/x";
  expect(record.method).toBe("GET");
  expect(record.target).toBe(target);
  expect(record.head).toContain(`GET ${target} HTTP/1.1\r\n`);
  expect(record.body.byteLength).toBe(0);
  expect(headerValues(record.lines, "accept")).toEqual(["text/plain"]);
  if (group === "headers") {
    const names = new Set(["limit", "other", "x-page-size", "page_size"]);
    expect(
      record.lines.filter(([name]) => names.has(name.toLowerCase())).length,
    ).toBe(entries.length);
    for (const [name, value] of entries)
      expect(headerValues(record.lines, name)).toEqual([value]);
  }
};

describe(`generated fields through request unions (${lane.name})`, () => {
  for (const group of ["query", "headers"] as const) {
    it.live(
      `[EXT-37d] control: ${group} unbind leaves the earlier raw declaration available`,
      () =>
        Effect.gen(function* () {
          const choice = Schema.Union([renamed(group)]);
          const before = yield* run(
            (origin) => at(origin).pipe(bind(group, choice)),
            {},
          );
          sent(before, group, [[wireName(group), "25"]]);
          const unbound = yield* run(
            (origin) =>
              at(origin).pipe(
                edit(group, "set"),
                bind(group, choice),
                Request.unbind(group),
              ),
            {},
          );
          sent(unbound, group, [[wireName(group), secret]]);
        }),
    );

    it.live(
      `[EXT-37g] control: ${group} an iterable group result sends its entries`,
      () =>
        Effect.gen(function* () {
          const iterator = Schema.declare(
            (value): value is typeof empty => typeof value === "function",
          );
          const iterable = Schema.Struct({
            ...fields(),
            [Symbol.iterator]: iterator.pipe(
              Schema.withConstructorDefault(Effect.succeed(empty)),
            ),
          }).pipe(Schema.encodeKeys({ limit: wireName(group) }));
          const result = yield* run(
            (origin) =>
              at(origin).pipe(
                bind(group, Schema.Union([iterable])),
                edit(group, "remove"),
              ),
            {},
          );
          sent(result, group, []);
        }),
    );
  }
});

it.live(
  "[EXT-37i] raw query names keep case while header set replaces across spellings",
  () =>
    Effect.gen(function* () {
      const query = yield* run(
        (origin) =>
          at(origin).pipe(
            Request.setQuery("page_size", "25"),
            Request.setQuery("PAGE_SIZE", secret),
          ),
        undefined,
      );
      sent(query, "query", [
        ["page_size", "25"],
        ["PAGE_SIZE", secret],
      ]);
      const headers = yield* run(
        (origin) =>
          at(origin).pipe(
            Request.setHeader("X-Page-Size", "25"),
            Request.setHeader("X-PAGE-SIZE", secret),
          ),
        undefined,
      );
      sent(headers, "headers", [["X-PAGE-SIZE", secret]]);
    }),
);
