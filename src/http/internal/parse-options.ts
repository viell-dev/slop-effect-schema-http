import { Context, type SchemaAST } from "effect";

/** Refuse a key the schema does not state, which Effect's own default leaves out. */
export const strict: SchemaAST.ParseOptions = { onExcessProperty: "error" };

/** The parse options request input goes through the schema with. */
export const ParseOptions: Context.Reference<SchemaAST.ParseOptions> =
  Context.Reference<SchemaAST.ParseOptions>(
    "viell-effect-schema-http/ParseOptions",
    { defaultValue: () => strict },
  );
