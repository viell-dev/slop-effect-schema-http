/** Request probes shared by the source, packed and bundled-app lanes. */
import { Effect, Schema } from "effect";
import type { HttpClient } from "effect/http";
import { Body, Operation, Request, Response } from "viell-effect-schema-http";

type Send = (
  origin: string,
) => Effect.Effect<unknown, unknown, HttpClient.HttpClient>;

const response = Response.status(404, Body.text);
const body =
  <A, E>(encoder: Body.Encoder<A, E>, input: A): Send =>
  (origin) =>
    Operation.make(
      Request.post(`${origin}/x`).pipe(Request.body(encoder)),
      response,
    ).execute({ body: input });

const Pairs = Schema.Unknown;
const query: Send = (origin) =>
  Operation.make(
    Request.get(`${origin}/x`).pipe(Request.query(Pairs as never)),
    response,
  ).execute({ query: new Map([["x-value", "once"]]).entries() } as never);
const headers =
  (input: () => unknown): Send =>
  (origin) =>
    Operation.make(
      Request.get(`${origin}/x`).pipe(Request.headers(Pairs as never)),
      response,
    ).execute({ headers: input() } as never);

type WireCase = {
  readonly name: string;
  readonly send: Send;
  readonly expected: Wire;
};
export type Wire =
  | {
      readonly method: "GET" | "POST";
      readonly target: string;
      readonly body?: string | ReadonlyArray<number>;
      readonly headers?: ReadonlyArray<readonly [string, string]>;
      readonly multipartFields?: ReadonlyArray<readonly [string, string]>;
    }
  | { readonly tag: "SchemaError"; readonly field: string };

const Form = Body.formData.pipe(
  Body.encodeSchema(
    Schema.fromFormData(Schema.Struct({ k: Schema.Array(Schema.String) })),
  ),
);

export const wireCases = {
  "52a": [
    {
      name: "query consumes a one-shot iterator",
      send: query,
      expected: { method: "GET", target: "/x?x-value=once" },
    },
    {
      name: "headers consume a one-shot iterator",
      send: headers(() => new Map([["x-value", "once"]]).entries()),
      expected: { method: "GET", target: "/x", headers: [["x-value", "once"]] },
    },
    {
      name: "Fetch combines repeated header values into one line",
      send: headers(() => ({ "x-value": ["a", "b"] })),
      expected: { method: "GET", target: "/x", headers: [["x-value", "a, b"]] },
    },
  ],
  "53a": [
    {
      name: "Fetch sends a JSON body with its media type",
      send: body(Body.json, { title: "draft" }),
      expected: {
        method: "POST",
        target: "/x",
        body: '{"title":"draft"}',
        headers: [["content-type", "application/json"]],
      },
    },
  ],
  "53b": [
    {
      name: "Fetch sends a URL-encoded body with its media type",
      send: body(Body.urlEncoded, { v: "a b" }),
      expected: {
        method: "POST",
        target: "/x",
        body: "v=a+b",
        headers: [["content-type", "application/x-www-form-urlencoded"]],
      },
    },
    {
      name: "Fetch frames repeated multipart fields with the advertised boundary",
      send: body(Form, { k: ["a", "b"] }),
      expected: {
        method: "POST",
        target: "/x",
        multipartFields: [
          ["k", "a"],
          ["k", "b"],
        ],
      },
    },
  ],
  "53c": [
    {
      name: "Fetch sends UTF-8 text",
      send: body(Body.text, "räksmörgås"),
      expected: { method: "POST", target: "/x", body: "räksmörgås" },
    },
    {
      name: "Fetch sends binary bytes",
      send: body(Body.bytes, Uint8Array.of(0, 255, 128)),
      expected: { method: "POST", target: "/x", body: [0, 255, 128] },
    },
    {
      name: "Fetch sends an empty POST",
      send: body(Body.empty, undefined),
      expected: { method: "POST", target: "/x", body: "" },
    },
  ],
  "53e": [
    {
      name: "invalid JSON input fails before dispatch",
      send: body(
        Body.jsonSchema(Schema.Struct({ n: Schema.FiniteFromString })),
        { n: "many" },
      ),
      expected: { tag: "SchemaError", field: '["n"]' },
    },
  ],
} satisfies Record<string, ReadonlyArray<WireCase>>;

export const outcome = (send: Send, origin: string) =>
  Effect.result(send(origin)).pipe(
    Effect.map((result) => {
      if (result._tag === "Success") return { tag: "Success" };
      const error = result.failure;
      const cause: unknown = error instanceof Error ? error.cause : undefined;
      return {
        tag: Schema.isSchemaError(error)
          ? "SchemaError"
          : typeof error === "object" && error !== null && "_tag" in error
            ? String(error._tag)
            : "UnknownFailure",
        message: error instanceof Error ? error.message : String(error),
        ...(cause instanceof Error ? { cause: cause.message } : {}),
      };
    }),
  );
