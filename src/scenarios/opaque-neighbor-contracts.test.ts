/**
 * EXT-35: union fields beside opaque values such as a native `Option`, first scoped in #143:
 * https://github.com/viell-dev/slop-effect-schema-http/issues/143#issuecomment-6725100255
 * Under #418 the whole value goes through the schema once, and Effect picks the union member; these
 * pin the bytes that reach the wire, the refusals before dispatch, and pending body encoders.
 * Consumer-authored from the public API and the README's neutral echo contract only.
 * The socket ledger, rather than echo's fixed 404 reply, establishes request composition.
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { lane } from "#lane";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";
import { bodyText, headerValues, type Recorded } from "../harness/lane.js";

const notFound = Response.status(404, Body.text);
const secret = "hidden-neighbor-value";
const Small = Schema.Struct({ a: Schema.String });
const Wide = Schema.Struct({ a: Schema.String, b: Schema.String });
const Choice = Schema.Union([Small, Wide]);
const Opaque = Schema.Option(Small);
const Parent = Schema.Struct({ f: Choice, o: Opaque });
const input = () => ({
  f: { a: "x", b: "y" },
  o: Option.some({ a: "o" }),
});
const optionWire = { _tag: "Some", value: { a: "o" } };
const completeWire = { f: { a: "x", b: "y" }, o: optionWire };
// A path renderer serializes the encoded Option itself; the JSON body codec normalizes it.
const completePathWire = {
  f: { a: "x", b: "y" },
  o: { _id: "Option", ...optionWire },
};

const sent = <I, E>(
  build: (origin: string) => Request.Request<I, E>,
  value: I,
) =>
  Effect.gen(function* () {
    const backend = yield* lane.backend("echo", undefined, {
      listener: "socket",
    });
    const result = yield* Operation.make(build(backend.origin), notFound)
      .execute(value)
      .pipe(
        Effect.provide(lane.fetchClient),
        // Preserve dispatch evidence when an intended success reproduces the baseline refusal.
        Effect.tapError(() =>
          Effect.gen(function* () {
            expect(yield* backend.ledger).toEqual([]);
          }),
        ),
      );
    expect(result).toBe("Not Found");
    return yield* backend.ledger;
  });

const refused = <E>(
  build: (origin: string) => Request.Request<never, E>,
  value: unknown,
) =>
  Effect.gen(function* () {
    const backend = yield* lane.backend("echo", undefined, {
      listener: "socket",
    });
    const result = yield* Operation.make(build(backend.origin), notFound)
      .execute(value as never)
      .pipe(
        Effect.provide(lane.fetchClient),
        Effect.match({
          onFailure: (error) => error,
          onSuccess: (reply) => {
            expect(reply).toBe("Not Found");
            return undefined;
          },
        }),
      );
    // Read and assert the ledger first so a regression records the unexpected wire request.
    const ledger = yield* backend.ledger;
    expect(
      ledger.map((entry) => ({
        method: entry.method,
        target: entry.target,
        lines: entry.lines,
        body: bodyText(entry),
      })),
    ).toEqual([]);
    expect(result).toMatchObject({ _tag: "SchemaError" });
    expect(String(result)).not.toContain(secret);
    return String(result);
  });

const expectWire = (
  ledger: ReadonlyArray<Recorded>,
  target: string,
  body?: unknown,
) => {
  expect(ledger).toHaveLength(1);
  const entry = ledger[0]!;
  expect(entry.method).toBe(body === undefined ? "GET" : "POST");
  expect(entry.target).toBe(target);
  expect(entry.head).toContain(`${entry.method} ${target} HTTP/1.1\r\n`);
  expect(headerValues(entry.lines, "accept")).toEqual(["text/plain"]);
  expect(headerValues(entry.lines, "x-consumer-case")).toEqual(["opaque"]);
  if (body === undefined) {
    expect(entry.body.byteLength).toBe(0);
    expect(headerValues(entry.lines, "content-type")).toEqual([]);
  } else {
    const text = JSON.stringify(body);
    expect(bodyText(entry)).toBe(text);
    expect(Array.from(entry.body)).toEqual(
      Array.from(new TextEncoder().encode(text)),
    );
    expect(headerValues(entry.lines, "content-type")).toEqual([
      "application/json",
    ]);
    expect(headerValues(entry.lines, "content-length")).toEqual([
      String(new TextEncoder().encode(text).byteLength),
    ]);
  }
};
const post = (origin: string) =>
  Request.post(`${origin}/x`).pipe(
    Request.setHeader("X-Consumer-Case", "opaque"),
  );
const get = (origin: string) =>
  Request.get(origin).pipe(Request.setHeader("X-Consumer-Case", "opaque"));

describe(`opaque neighbors and visible request fields (${lane.name})`, () => {
  it.live(
    "[EXT-35b] a ReadonlyMap and wider union member both reach the path renderer",
    () =>
      Effect.gen(function* () {
        const MapParent = Schema.Struct({
          f: Choice,
          o: Schema.ReadonlyMap(Schema.String, Small),
        });
        const ledger = yield* sent(
          (origin) =>
            get(origin).pipe(
              Request.path(
                MapParent,
                (value, encode) =>
                  `/x/${encode(JSON.stringify({ f: value.f, o: Array.from(value.o) }))}`,
              ),
            ),
          {
            path: {
              f: { a: "x", b: "y" },
              o: new Map([["key", { a: "o" }]]),
            },
          },
        );
        expectWire(
          ledger,
          `/x/${encodeURIComponent('{"f":{"a":"x","b":"y"},"o":[["key",{"a":"o"}]]}')}`,
        );
      }),
  );

  it.live(
    "[EXT-35d] control: an existing successful read retains its checks and bytes",
    () =>
      Effect.gen(function* () {
        const trace: string[] = [];
        const Checked = Schema.String.check(
          Schema.makeFilter((value) => {
            trace.push(value);
            return true;
          }),
        );
        const Successful = Schema.Struct({
          f: Schema.Union([Schema.Struct({ a: Checked }), Wide]),
          o: Opaque,
        });
        const ledger = yield* sent(
          (origin) =>
            post(origin).pipe(Request.body(Body.jsonSchema(Successful))),
          { body: { f: { a: "x" }, o: Option.some({ a: "o" }) } },
        );
        expectWire(ledger, "/x", { f: { a: "x" }, o: optionWire });
        expect(trace).toEqual(["x", "x"]);
      }),
  );

  it.live(
    "[EXT-35e] a parent's rejection of the wider member still refuses dispatch",
    () =>
      Effect.gen(function* () {
        const NarrowOnly = Parent.check(
          Schema.makeFilter((value) => !("b" in value.f)),
        );
        yield* refused(
          (origin) =>
            post(origin).pipe(Request.body(Body.jsonSchema(NarrowOnly))),
          {
            body: {
              f: { a: "x", b: secret },
              o: Option.some({ a: "o" }),
            },
          },
        );
      }),
  );

  it.live(
    "[EXT-35e] an omitted parent field takes its constructor default",
    () =>
      Effect.gen(function* () {
        const Defaulted = Schema.Struct({
          f: Choice,
          o: Opaque,
          marker: Schema.optionalKey(Schema.String).pipe(
            Schema.withConstructorDefault(Effect.succeed("generated")),
          ),
        });
        const ledger = yield* sent(
          (origin) =>
            post(origin).pipe(Request.body(Body.jsonSchema(Defaulted))),
          { body: input() },
        );
        expectWire(ledger, "/x", { ...completeWire, marker: "generated" });
      }),
  );

  it.live(
    "[EXT-35f] fields no visible member can hold together still refuse by path without their values",
    () =>
      Effect.gen(function* () {
        const Unholdable = Schema.Struct({
          f: Schema.Union([Small, Schema.Struct({ b: Schema.String })]),
          o: Opaque,
        });
        const error = yield* refused(
          (origin) =>
            post(origin).pipe(Request.body(Body.jsonSchema(Unholdable))),
          {
            body: {
              f: { a: "x", b: secret },
              o: Option.some({ a: "o" }),
            },
          },
        );
        expect(error).toContain('["f"]["b"]');
      }),
  );

  it.live(
    "[EXT-35h] control: a renamed visible sibling already works without opaque excess",
    () =>
      Effect.gen(function* () {
        const Renamed = Schema.Struct({
          f: Wide.pipe(Schema.encodeKeys({ a: "A", b: "B" })),
          o: Opaque,
        });
        const ledger = yield* sent(
          (origin) => post(origin).pipe(Request.body(Body.jsonSchema(Renamed))),
          { body: { f: { a: "x", b: "y" }, o: Option.some({ a: "o" }) } },
        );
        expectWire(ledger, "/x", { f: { A: "x", B: "y" }, o: optionWire });
      }),
  );

  it.live(
    "[EXT-35h] a renamed union sibling reaches the wire in its full form",
    () =>
      Effect.gen(function* () {
        const Renamed = Schema.Struct({
          f: Schema.Union([
            Small.pipe(Schema.encodeKeys({ a: "A" })),
            Wide.pipe(Schema.encodeKeys({ a: "A", b: "B" })),
          ]),
          o: Opaque,
        });
        const ledger = yield* sent(
          (origin) => post(origin).pipe(Request.body(Body.jsonSchema(Renamed))),
          { body: input() },
        );
        expectWire(ledger, "/x", { f: { A: "x", B: "y" }, o: optionWire });
      }),
  );

  it.live(
    "[EXT-35k] control: the original wider member works when its Option neighbor has no excess",
    () =>
      Effect.gen(function* () {
        const ledger = yield* sent(
          (origin) => post(origin).pipe(Request.body(Body.jsonSchema(Parent))),
          { body: { f: { a: "x", b: "y" }, o: Option.some({ a: "o" }) } },
        );
        expectWire(ledger, "/x", completeWire);
        const pathLedger = yield* sent(
          (origin) =>
            get(origin).pipe(
              Request.path(
                Parent,
                (value, encode) => `/x/${encode(JSON.stringify(value))}`,
              ),
            ),
          { path: { f: { a: "x", b: "y" }, o: Option.some({ a: "o" }) } },
        );
        expectWire(
          pathLedger,
          `/x/${encodeURIComponent(JSON.stringify(completePathWire))}`,
        );
      }),
  );

  it.live(
    "[EXT-35l] control: a visible field whose value the wider member rejects remains refused",
    () =>
      Effect.gen(function* () {
        const Rejecting = Schema.Struct({
          f: Schema.Union([
            Small,
            Schema.Struct({ a: Schema.String, b: Schema.FiniteFromString }),
          ]),
          o: Opaque,
        });
        const error = yield* refused(
          (origin) =>
            post(origin).pipe(Request.body(Body.jsonSchema(Rejecting))),
          {
            body: {
              f: { a: "x", b: secret },
              o: Option.some({ a: "o" }),
            },
          },
        );
        expect(error).toContain('["f"]["b"]');
      }),
  );

  it.live(
    "[EXT-35r] a field added before evaluating a pending body is kept",
    () =>
      Effect.gen(function* () {
        // Public pending-input regression, exercised through the Body.encoder extension point:
        // https://github.com/viell-dev/slop-effect-schema-http/issues/143#issuecomment-6726041080
        const value = {
          f: { a: "x" } as { a: string; b?: string },
          o: Option.some({ a: "o" }),
        };
        const pending = Body.jsonSchema(Parent).encode(value);
        value.f.b = "y";
        const ledger = yield* sent(
          (origin) =>
            post(origin).pipe(
              Request.body(Body.encoder((_body: void) => pending)),
            ),
          { body: undefined },
        );
        expectWire(ledger, "/x", completeWire);
        expect(value.f).toEqual({ a: "x", b: "y" });
      }),
  );

  it.live(
    "[EXT-35s] a value changed before evaluating a pending body is kept",
    () =>
      Effect.gen(function* () {
        // https://github.com/viell-dev/slop-effect-schema-http/issues/143#issuecomment-6726041080
        const value = input();
        const pending = Body.jsonSchema(Parent).encode(value);
        value.f.a = "current";
        const ledger = yield* sent(
          (origin) =>
            post(origin).pipe(
              Request.body(Body.encoder((_body: void) => pending)),
            ),
          { body: undefined },
        );
        expectWire(ledger, "/x", {
          ...completeWire,
          f: { a: "current", b: "y" },
        });
        expect(value.f.a).toBe("current");
      }),
  );
});
