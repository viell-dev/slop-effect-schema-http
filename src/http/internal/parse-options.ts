import { Context, Effect, type SchemaAST } from "effect";

/** The parse options request input goes through its schema with, as the consumer provided them. */
export const ParseOptions: Context.Reference<SchemaAST.ParseOptions> =
  Context.Reference<SchemaAST.ParseOptions>(
    "viell-effect-schema-http/ParseOptions",
    { defaultValue: () => ({ onExcessProperty: "error" }) },
  );

/**
 * The options a request reads its input with: the provided ones, refusing a key the schema does
 * not state unless they say otherwise. Effect's own default leaves such a key out.
 */
export const current: Effect.Effect<SchemaAST.ParseOptions> = Effect.map(
  ParseOptions,
  (options) =>
    options.onExcessProperty === undefined
      ? { ...options, onExcessProperty: "error" }
      : options,
);
