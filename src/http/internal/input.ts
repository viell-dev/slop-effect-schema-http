import { Effect, Schema, type SchemaAST, SchemaIssue } from "effect";
import type { Input } from "../Request.js";

/** What a schema's constructor takes, the application form of `Request.Input`. */
type ConstructorInput<S extends Schema.Top> = S["~type.make.in"];

/** What a schema-backed input takes. The public definition is `Request.Input`. */
export type { Input };

/**
 * Read a value in either form into the schema's application type.
 *
 * @remarks
 * A value the constructor takes is read as the application form. Anything else is decoded as the
 * wire form. Each attempt runs once, with the same parse options. When both fail, the error holds
 * both issues, the application form's first, each at its own path, because the library cannot
 * tell which form the caller meant. Where the two read the same, only the first is kept.
 */
export const read =
  <S extends Schema.Top>(contract: S) =>
  (
    input: unknown,
    options: SchemaAST.ParseOptions,
  ): Effect.Effect<S["Type"], Schema.SchemaError, S["DecodingServices"]> =>
    Effect.catch(
      contract.makeEffect(input as ConstructorInput<S>, {
        parseOptions: options,
      }),
      (application) =>
        Effect.mapError(
          Schema.decodeUnknownEffect(contract)(input, options),
          (wire) => {
            const first = new Schema.SchemaError(application);
            const applicationMessage = first.message;
            const wireMessage = wire.message;
            if (applicationMessage === wireMessage) return first;

            const error = new Schema.SchemaError(
              new SchemaIssue.Composite(
                contract.ast,
                [application, wire.issue],
                input,
                options,
              ),
            );
            // Effect's formatter joins Composite children without labels. Keep the issue tree and
            // label the messages Effect rendered for the two readings.
            Object.defineProperty(error, "message", {
              configurable: true,
              value: `Application form:\n${applicationMessage}\nWire form:\n${wireMessage}`,
            });
            return error;
          },
        ),
    );

/**
 * Read a value in either form and write it with `codec`, which encodes the schema's application
 * type, such as the schema itself or its canonical JSON codec.
 */
export const encoder = <S extends Schema.Top, A, R>(
  contract: S,
  codec: Schema.ConstraintCodec<S["Type"], A, unknown, R>,
) => {
  const decoded = read(contract);
  const encode = Schema.encodeEffect(codec);
  return (
    input: Input<S>,
    options: SchemaAST.ParseOptions,
  ): Effect.Effect<A, Schema.SchemaError, R | S["DecodingServices"]> =>
    Effect.flatMap(decoded(input, options), (value) => encode(value, options));
};
