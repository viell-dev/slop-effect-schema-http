import { Effect, Schema, type SchemaAST, SchemaIssue } from "effect";

/** What a schema's constructor takes. This is the one place that names the `~`-prefixed key. */
type ConstructorInput<S extends Schema.Top> = S["~type.make.in"];

/** Tell identical types apart from types that are only assignable to each other. */
type Identical<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

/**
 * What a schema-backed input takes: one whole value, in the schema's application form or its wire
 * form.
 *
 * @remarks
 * Different forms that are assignable to each other stay a union, so a nominal identity or a
 * nested name on either side is not lost to the other.
 */
export type Input<S extends Schema.Top> =
  Identical<ConstructorInput<S>, S["Encoded"]> extends true
    ? ConstructorInput<S>
    : ConstructorInput<S> | S["Encoded"];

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
            return first.message === wire.message
              ? first
              : new Schema.SchemaError(
                  new SchemaIssue.Composite(
                    contract.ast,
                    [application, wire.issue],
                    input,
                    options,
                  ),
                );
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
