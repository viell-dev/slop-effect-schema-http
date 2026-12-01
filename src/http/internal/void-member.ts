/** Rewrite visible schema nodes to guard erasing Void members and to record native Option wrapper reads. */
import {
  Effect,
  Exit,
  Option,
  Predicate,
  Schema,
  SchemaAST,
  SchemaIssue,
  SchemaParser,
  SchemaTransformation,
} from "effect";
import {
  classFields,
  hasDefinedFields,
  hasHiddenContent,
  isOptionDeclaration,
  readsOptionPayload,
  renamedPairs,
} from "./excess.js";
import { isPlainData } from "./plain.js";
import { stageRefuses } from "./primitive.js";
import { replaceEncoding } from "./schema-ast.js";
import { extraArrayField } from "./writer-error.js";

const jsonVoid = Schema.toCodecJson(Schema.Void).ast.encoding?.[0];

const isPlainVoid = (ast: SchemaAST.AST): ast is SchemaAST.Void =>
  ast._tag === "Void" &&
  (ast.encoding === undefined ||
    (ast.encoding.length === 1 && ast.encoding[0] === jsonVoid));

/**
 * Whether a value would be erased as `undefined`: anything but nothing, or an object or list of it.
 * A list's named field counts, as it does for every writer, which refuses it rather than drop it.
 */
const holdsSomething = (value: unknown): boolean =>
  typeof value === "object" && value !== null
    ? hasDefinedFields(value) ||
      (Array.isArray(value) &&
        extraArrayField(value, value.length) !== undefined) ||
      hasHiddenContent(value)
    : value !== undefined && value !== null;

const guardVoid = (member: SchemaAST.Void) => {
  // Declaration.flip swaps checks to the opposite side. Delegate to the original type parser
  // so checks still run on Void's result in both directions.
  const parse = SchemaParser.decodeUnknownEffect(
    Schema.make<Schema.Void>(
      new SchemaAST.Void(member.annotations, member.checks),
    ),
  );
  return new SchemaAST.Declaration(
    [],
    () => (input, _self, options) =>
      holdsSomething(input)
        ? Effect.fail(new SchemaIssue.InvalidType(member, input, options))
        : parse(input, options),
    { expected: "void", ...member.annotations },
    undefined,
    member.encoding,
    member.context,
    undefined,
    () => (input, _self, options) =>
      Predicate.isObjectOrArray(input) || holdsSomething(input)
        ? Effect.fail(new SchemaIssue.InvalidType(member, input, options))
        : parse(input, options),
  );
};

function mapSame<A>(
  items: readonly [A, ...A[]],
  map: (item: A, index: number) => A,
): readonly [A, ...A[]];
function mapSame<A>(
  items: readonly A[],
  map: (item: A, index: number) => A,
): readonly A[];
function mapSame<A>(
  items: readonly A[],
  map: (item: A, index: number) => A,
): readonly A[] {
  const mapped = items.map(map);
  return mapped.every((item, index) => item === items[index]) ? items : mapped;
}

const guardedVoids = new WeakMap<SchemaAST.AST, SchemaAST.AST>();
const guardedReads = new WeakMap<SchemaAST.AST, SchemaAST.AST>();
const guardedOptionSources = new WeakMap<SchemaAST.AST, SchemaAST.AST>();
const guardedOptionRivals = new WeakMap<SchemaAST.AST, SchemaAST.AST>();

const record = Symbol("record Option wrapper reads");

/** The native Options a decode consumed as encoded input, as it met them. */
type WrapperNote = Set<Option.Option<unknown>>;

type ReadOptions = SchemaAST.ParseOptions & {
  readonly [record]?: WrapperNote;
};

/** Parse options that record each native Option a decode consumes as encoded input. */
export const recordingWrapperInto = (
  note: WrapperNote,
  options?: SchemaAST.ParseOptions,
): ReadOptions => ({ ...options, [record]: note });

type Parser = (
  input: unknown,
  options: SchemaAST.ParseOptions,
) => Effect.Effect<unknown, SchemaIssue.Issue, unknown>;
type Compiler = (ast: SchemaAST.AST) => Parser;

const copyAst = (ast: SchemaAST.AST, changes: object): SchemaAST.AST =>
  Object.assign(
    Object.create(Object.getPrototypeOf(ast)) as SchemaAST.AST,
    ast,
    changes,
  );

const noteWrapper = Schema.makeFilter((input, _ast, options: ReadOptions) => {
  const note = options[record];
  if (note !== undefined && Option.isOption(input)) note.add(input);
  return true;
});

/** The guarded nodes that note a native Option they read. */
const notingNodes = new WeakSet<SchemaAST.AST>();

// On a successful wire parse, Effect applies encodingChecks to the original input, where the
// wrapper is still visible. Checked on Effect 4.0.7 and 4.1.5. Revisit when Effect exposes a public
// hook for this input or a peer update changes where these checks run.
const notingWrapper = (ast: SchemaAST.AST): SchemaAST.AST => {
  const noting = copyAst(ast, {
    encodingChecks: [
      ...("encodingChecks" in ast ? (ast.encodingChecks ?? []) : []),
      noteWrapper,
    ],
  });
  notingNodes.add(noting);
  return noting;
};

/**
 * Whether a node of a {@link guardReading} schema can note a native Option it reads: it records the
 * wrappers it takes, and it takes objects, as an open schema or a struct does and text does not.
 */
export const notesWrapper = (ast: SchemaAST.AST): boolean =>
  notingNodes.has(ast) && !stageRefuses(ast, "record");

/** Observe parser success without changing Effect's synchronous parser result. */
const onSuccess = (
  result: ReturnType<Parser>,
  recordSuccess: () => void,
): ReturnType<Parser> => {
  if (!Exit.isExit(result))
    return Effect.tap(result, Effect.sync(recordSuccess));
  if (Exit.isSuccess(result)) recordSuccess();
  return result;
};

/** Each alternative only contributes its notes if it was able to read the value. */
const notingMembers = (ast: SchemaAST.Union): SchemaAST.AST => {
  // Delegate to Effect's internal union parser to preserve its selection and read order while
  // observing each member separately. Checked on Effect 4.0.7 and 4.1.5. Revisit when Effect exposes
  // a public hook for member parsing or a peer update changes the getParser contract.
  const original = ast as SchemaAST.Union & {
    getParser(compile: Compiler, compileField?: Compiler): Parser;
  };
  return copyAst(ast, {
    getParser(compile: Compiler, compileField?: Compiler): Parser {
      return original.getParser((member) => {
        const parse = compile(member);
        return (input, options: ReadOptions) => {
          const parent = options[record];
          if (parent === undefined) return parse(input, options);
          const child: WrapperNote = new Set();
          return onSuccess(
            parse(input, recordingWrapperInto(child, options)),
            () => {
              for (const wrapper of child) parent.add(wrapper);
            },
          );
        };
      }, compileField);
    },
  });
};

interface ClosedPayload {
  readonly fields: ReadonlyArray<PropertyKey>;
  readonly takesEmpty: boolean;
}

/** The declared fields and empty-object behavior of a closed, untransformed payload. */
const closedPayload = (ast: SchemaAST.AST): ClosedPayload | undefined => {
  if (ast.encoding !== undefined) return undefined;
  if (ast._tag === "Union" && ast.options?.mode !== "oneOf") {
    const fields: PropertyKey[] = [];
    let takesEmpty = false;
    for (const member of ast.types) {
      if (member._tag === "Null" || member._tag === "Undefined") continue;
      const shape = closedPayload(member);
      if (shape === undefined) return undefined;
      fields.push(...shape.fields);
      takesEmpty ||= shape.takesEmpty;
    }
    return { fields, takesEmpty };
  }
  if (
    ast._tag !== "Objects" ||
    ast.encodingChecks !== undefined ||
    ast.propertySignatures.length === 0 ||
    ast.indexSignatures.length > 0
  )
    return undefined;
  return {
    fields: ast.propertySignatures.map(({ name }) => name),
    takesEmpty: ast.propertySignatures.every(({ type }) =>
      SchemaAST.isOptional(type),
    ),
  };
};

/** Let a relaxed read use the actual plain payload when neither side needs any of its keys. */
const readFieldlessPayload = (
  ast: SchemaAST.Declaration,
  source: SchemaAST.AST,
  guarded: SchemaAST.AST,
): SchemaAST.AST => {
  const decoded = closedPayload(ast.typeParameters[0]!);
  const encoded = closedPayload(source);
  if (!decoded?.takesEmpty || !encoded?.takesEmpty) return guarded;
  const fields = [...new Set([...decoded.fields, ...encoded.fields])];
  const usePayload = SchemaTransformation.transformEffect({
    decode: (input: unknown, options) => {
      if (
        options.onExcessProperty !== "error" &&
        Option.isOption(input) &&
        Option.isSome(input)
      ) {
        const payload: unknown = input.value;
        if (
          typeof payload === "object" &&
          payload !== null &&
          !Array.isArray(payload) &&
          isPlainData(payload) &&
          !fields.some((key) => key in input || Object.hasOwn(payload, key))
        )
          return Effect.succeed(payload);
      }
      return Effect.succeed(input);
    },
    encode: (input: unknown) => Effect.succeed(input),
  });
  return SchemaAST.decodeTo(Schema.Unknown.ast, guarded, usePayload);
};

/**
 * A schema whose every visible Void declines what it would erase: any value but `undefined`, `null`
 * and an object or a list that holds nothing. Nothing else changes: in a union another member can then keep the value, and anywhere
 * else the parser refuses it where it is. Void's ordinary behavior, missing and JSON null included,
 * stays with its context and encoding links.
 *
 * @remarks
 * Visible means through structs, lists, unions, suspensions and encodings, and a class's fields.
 * Effect builds a class from fields its struct has read, without reading them again, so the struct
 * it is built from can stand in. Any other declaration is opaque.
 */
export const guardVoids = (root: SchemaAST.AST): SchemaAST.AST =>
  guard(root, false);

/** Record reads that take a native Option wrapper as the wire value. */
export const guardReading = (root: SchemaAST.AST): SchemaAST.AST =>
  guard(root, true);

type WrapperPosition = "source" | "rival" | undefined;

/**
 * The nodes a decoded node reads through, wire-most first, ending with the node itself, and
 * whether one of them unwraps an Option. Its encoded projection is that of its wire-most node.
 */
const chainOf = (
  ast: SchemaAST.AST,
): {
  readonly nodes: ReadonlyArray<SchemaAST.AST>;
  readonly unwraps: boolean;
} => {
  const nodes = [ast];
  let unwraps = readsOptionPayload(ast);
  let type = ast;
  while (type.encoding !== undefined) {
    type = type.encoding.at(-1)!.to;
    unwraps ||= readsOptionPayload(type);
    nodes.unshift(type);
  }
  return { nodes, unwraps };
};

/**
 * Decoded nodes whose children a wire node's children are encoded projections of, wire-most
 * first. Each layer's children are in turn projections of the next layer's, as a struct that
 * `Schema.encodeKeys` renames sits on its own projected wire struct.
 */
type Layers = ReadonlyArray<SchemaAST.AST>;

/**
 * The layers a wire node may be read through, as alternatives. There is one unless a rename above
 * it could have written any of several fields at one name: each of them is then an alternative,
 * since preparation cannot tell which the rename wrote.
 */
type Projection = ReadonlyArray<Layers>;

interface Child {
  readonly key: PropertyKey;
  readonly type: SchemaAST.AST;
}

// Private keys for positions, so no property name of a caller's schema can collide with one.
const positionKeys = new Map<string, symbol>();
const positionKey = (kind: "index" | "rest", at: number): symbol => {
  const name = `${kind} ${at}`;
  let key = positionKeys.get(name);
  if (key === undefined) {
    key = Symbol(name);
    positionKeys.set(name, key);
  }
  return key;
};

/** A node's children, each under the key that relates it to the same child of a projection. */
const childrenOf = (ast: SchemaAST.AST): ReadonlyArray<Child> => {
  switch (ast._tag) {
    case "Declaration": {
      // A class is read through the struct of its fields.
      const fields = classFields(ast);
      return fields === undefined ? [] : childrenOf(fields);
    }
    case "Objects":
      return [
        ...ast.propertySignatures.map(({ name, type }) => ({
          key: name,
          type,
        })),
        ...ast.indexSignatures.map(({ type }, index) => ({
          key: positionKey("index", index),
          type,
        })),
      ];
    case "Arrays":
      return [
        ...ast.elements.map((type, index) => ({ key: index, type })),
        ...ast.rest.map((type, index) => ({
          key: positionKey("rest", index),
          type,
        })),
      ];
    default:
      return [];
  }
};

/** The schema node each rewritten node stands for, so a projection is recognised after a guard. */
const origins = new WeakMap<SchemaAST.AST, SchemaAST.AST>();
const originOf = (ast: SchemaAST.AST): SchemaAST.AST => origins.get(ast) ?? ast;

/**
 * What {@link counterpart} finds in a layer: the one field there, the fields a rename could have
 * written at the name, or suspensions no identity pairs, which are not followed (#381).
 */
type Counterpart =
  | { readonly _tag: "Field"; readonly type: SchemaAST.AST }
  | {
      readonly _tag: "Ambiguous";
      readonly candidates: ReadonlyArray<SchemaAST.AST>;
    }
  | { readonly _tag: "Unproven" };

/** The encoded kind of a node, which every copy of it that Effect builds keeps. */
const kindOf = (ast: SchemaAST.AST): SchemaAST.AST["_tag"] =>
  SchemaAST.toEncoded(ast)._tag;

/**
 * Encoded kinds that take no object, and so no native Option. Any other kind is taken to take one,
 * which only makes {@link pairMembers} pair fewer members: it then needs that member's wire side to
 * have been tried first.
 */
const objectless: ReadonlySet<SchemaAST.AST["_tag"]> = new Set([
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Symbol",
  "UniqueSymbol",
  "Literal",
  "TemplateLiteral",
  "Enum",
  "Null",
  "Undefined",
  "Never",
]);

/** Whether a node's encoded side can take an object, as a native Option is. */
const takesObject = (ast: SchemaAST.AST): boolean => {
  const encoded = SchemaAST.toEncoded(ast);
  return encoded._tag === "Union"
    ? encoded.types.some(takesObject)
    : !objectless.has(encoded._tag);
};

const memberPairings = new WeakMap<
  SchemaAST.AST,
  WeakMap<SchemaAST.AST, ReadonlyArray<SchemaAST.AST | undefined>>
>();

/**
 * The member of the union `decoded` that each member of `wire`, its projection or a union written
 * as one, stands for, where one is shown.
 *
 * @remarks
 * A union reads a value with the first member that takes it, on each side in its own order, so a
 * member's index is no place in the data, as a key or a list index is. A wire member that is the
 * very node `toEncoded` returns for a decoded member pairs with it at the same index. Listed
 * elsewhere, it pairs with it only where the wire tries before it the very wire side of every
 * member that the decoded union tries before its partner and that can take an object, as a native
 * Option is. A value the wire member reads was then refused by each of those wire sides, which is
 * how the decoded union tells that those members do not take it. `Schema.toCodecJson` moves only
 * the members that encode `BigInt`, `Symbol` and `UniqueSymbol`, which take no object, and keeps a
 * member's wire node where it changes nothing, so its reorder still pairs where each member before
 * the codec keeps its own.
 *
 * An identity member that the wire does not show so is not paired, because the decoded union may
 * read the value with another member: where the codec's wire member passes a native Option on
 * unchanged, as `Any` does, the decoded union's plain member keeps it. So nothing below such a
 * member is followed, and a None that its codec's wire side reads is sent as the schema writes it
 * (#406). That includes a derived union where a member before the codec that can take an object on
 * the decoded side has another wire side: one that takes no object, as a `Date` written as a string
 * or a `TimeZoneOffset` written as a number, or one built again, as a `Duration` or a struct that
 * holds a `Number`. At its own index, a member pairs even where the wire tries a member first that
 * the decoded union does not try before its partner (#410).
 *
 * A member without that identity pairs with the one in its place only where nothing shows another
 * order: both unions have as many members, no member is the projection of one listed elsewhere, and
 * each member without identity has the encoded kind of the one in its place. Effect's copies keep
 * the order, and keep the identity of every member that holds no suspension. `Schema.toCodecJson`
 * gives a moved member another encoded kind, so the kinds in place differ, and a member it builds
 * again is paired with nothing in such a union (#406). A hand-written wire union can list members
 * in any order: one whose members are not `toEncoded`'s nodes is paired by place, which is wrong
 * where it lists members of the same kinds in another order (#397).
 */
const pairMembers = (
  decoded: SchemaAST.Union,
  wire: SchemaAST.Union,
): ReadonlyArray<SchemaAST.AST | undefined> => {
  let byWire = memberPairings.get(decoded);
  const known = byWire?.get(wire);
  if (known !== undefined) return known;
  const byProjection = new Map<SchemaAST.AST, SchemaAST.AST[]>();
  for (const type of decoded.types) {
    const projection = SchemaAST.toEncoded(type);
    const found = byProjection.get(projection);
    if (found === undefined) byProjection.set(projection, [type]);
    else found.push(type);
  }
  const own = wire.types.map(
    (member) => byProjection.get(originOf(member)) ?? [],
  );
  const inPlace =
    wire.types.length === decoded.types.length &&
    wire.types.every((member, at) => {
      const placed = decoded.types[at]!;
      return own[at]!.length === 0
        ? kindOf(member) === kindOf(placed)
        : own[at]!.includes(placed);
    });
  // The wire side a value must have been refused by before the decoded union reads it with a later
  // member, for each member that can take an object.
  const mustRefuse = decoded.types.map((type) =>
    takesObject(type) ? SchemaAST.toEncoded(type) : undefined,
  );
  const pairs = own.map((found, at) => {
    const placed = decoded.types[at];
    if (found.length === 0) return inPlace ? placed : undefined;
    if (placed !== undefined && found.includes(placed)) return placed;
    const tried = new Set(wire.types.slice(0, at).map(originOf));
    return found.find((type) =>
      mustRefuse
        .slice(0, decoded.types.indexOf(type))
        .every((side) => side === undefined || tried.has(side)),
    );
  });
  if (byWire === undefined) {
    byWire = new WeakMap();
    memberPairings.set(decoded, byWire);
  }
  byWire.set(wire, pairs);
  return pairs;
};

/**
 * The child of `layer` that `child`, the child of `reference` under `key`, is the projection of.
 * Where `layer` is written as `reference` by its last encoding, only a rename's own pairing says
 * which, by identity with `toEncoded`'s node, and any other transformation pairs nothing.
 * Otherwise `reference` is a projection, which keeps the keys. Identity alone does not say which
 * child a projection came from, as unrelated children can share one, so no other child is guessed.
 *
 * @remarks
 * Below a projection the child under the same key is taken where its projection is the same kind
 * of node as `child`, without comparing the nodes. `toEncoded` of a projected node that holds a
 * suspension builds new copies of every node above it, since Effect builds a new suspension each
 * time, so `child` need not be the node `toEncoded` returns for the child of `layer`. A copy keeps
 * every node's kind, so a child of another kind is no projection. That stops the walk only where
 * the kinds differ: below a suspension a rename paired without identity, children of one kind under
 * one key are taken to correspond. A union's members are paired by {@link pairMembers} instead,
 * since a member's index is no place in the data.
 *
 * The keys pair the rest because each layer is the projection of the next or written as it, down
 * from a rename's own pairing. So layers start only where a node is written as its wire node by its
 * last encoding, where only a rename pairs anything, and they continue into a suspension's target
 * only where the suspension has no encoding of its own. A suspension written as another by a
 * transformation says nothing of how their targets' children correspond.
 */
const counterpart = (
  layer: SchemaAST.AST,
  reference: SchemaAST.AST,
  key: PropertyKey,
  child: SchemaAST.AST,
): Counterpart | undefined => {
  const decoded = originOf(layer);
  const link = decoded.encoding?.at(-1);
  if (link !== undefined && link.to === originOf(reference)) {
    const pairing = renamedPairs(classFields(decoded) ?? decoded, link);
    const candidates = pairing?.ambiguous.get(key);
    if (candidates !== undefined) return { _tag: "Ambiguous", candidates };
    if (pairing?.unproven.has(key) === true) return { _tag: "Unproven" };
    const type = pairing?.pairs.get(key);
    return type === undefined ? undefined : { _tag: "Field", type };
  }
  const type = layerChild(layer, originOf(reference), key);
  return type !== undefined && kindOf(type) === kindOf(originOf(child))
    ? { _tag: "Field", type }
    : undefined;
};

/**
 * The child of `layer` under `key`, where `wire` is its projection. For a union, it is the member
 * that `wire`'s member at index `key` stands for.
 */
const layerChild = (
  layer: SchemaAST.AST,
  wire: SchemaAST.AST,
  key: PropertyKey,
): SchemaAST.AST | undefined => {
  const decoded = originOf(layer);
  if (decoded._tag === "Union")
    return wire._tag === "Union" && typeof key === "number"
      ? pairMembers(decoded, wire)[key]
      : undefined;
  return childrenOf(layer).find((candidate) => candidate.key === key)?.type;
};

interface Interned<A> {
  readonly next: WeakMap<object, Interned<A>>;
  items?: ReadonlyArray<A>;
}

/** One array per sequence of the same items, so the caches below recognise one seen before. */
const interning = <A extends object>() => {
  const first = new WeakMap<object, Interned<A>>();
  return (items: ReadonlyArray<A>): ReadonlyArray<A> | undefined => {
    if (items.length === 0) return undefined;
    let next = first;
    let entry: Interned<A> | undefined;
    for (const item of items) {
      entry = next.get(item);
      if (entry === undefined) {
        entry = { next: new WeakMap() };
        next.set(item, entry);
      }
      next = entry.next;
    }
    return (entry!.items ??= items);
  };
};

const internLayers = interning<SchemaAST.AST>();
const internAlternatives = interning<Layers>();

/**
 * The layers without those the next one makes redundant: a layer that is the very node `toEncoded`
 * returns for the next layer, where that one has no encoding of its own. A projection reaches no
 * encoding, so it holds no Option codec and writes no name, and it has the next layer's keys, so
 * the next layer pairs the children it would have paired. One before a layer with an encoding
 * stays, as a rename pairs only with its own wire struct, and so does the last, which holds the
 * decoded field itself.
 *
 * @remarks
 * Without this a recursive renamed schema would add a layer per level of a value: each level reads
 * a renamed field through its wire field, which `Schema.encodeKeys` builds as the field's
 * `toEncoded` node, before the field itself. Only identity shows that a layer is a projection. A
 * wire field of the same shape need not be one: a hand-written rename spelled as
 * `Schema.encodeKeys` spells it writes suspensions of its own, which `standsFor` in `excess.ts`
 * pairs, and they can hold Option codecs that the wire side applies.
 */
const withoutProjections = (layers: Layers): Layers =>
  layers.filter(
    (layer, at) =>
      at === layers.length - 1 ||
      layers[at + 1]!.encoding !== undefined ||
      layer !== SchemaAST.toEncoded(layers[at + 1]!),
  );

/**
 * One projection per sequence of alternatives, each interned, without repeats or empty ones. The
 * same alternatives found in another order intern apart, which only costs a cache entry.
 */
const internProjection = (
  alternatives: ReadonlyArray<Layers>,
): Projection | undefined =>
  internAlternatives([
    ...new Set(
      alternatives.flatMap((layers) => {
        const interned = internLayers(withoutProjections(layers));
        return interned === undefined ? [] : [interned];
      }),
    ),
  ]);

interface Projected {
  readonly projection: Projection | undefined;
  readonly unwraps: boolean;
}

/**
 * The layers and Option evidence for `child`, the child of `wire` under `key`, where it is
 * projected.
 *
 * @remarks
 * Where a rename could have written several fields under `key`, each of them continues as its own
 * alternative, and the wrapper is refused if any of them may unwrap an Option, here or below. No
 * layer above such a rename pairs anything: it is written as the renamed struct, which is no wire
 * struct a rename could pair with. Where those fields are suspensions that no identity pairs, their
 * wire suspensions can hold codecs of their own and so stay as layers, which would make the
 * alternatives grow apart at each level of a recursive schema. None of them is followed then: the
 * wrapper is refused at `key`, and below it only the layers read before the rename continue (#381).
 */
const projectChild = (
  projection: Projection | undefined,
  wire: SchemaAST.AST,
  key: PropertyKey,
  child: SchemaAST.AST,
): Projected => {
  const next: Layers[] = [];
  let unwraps = false;
  for (const layers of projection ?? []) {
    const nodes: SchemaAST.AST[] = [];
    let candidates: ReadonlyArray<SchemaAST.AST> | undefined;
    let reference = wire;
    let referenceChild = child;
    for (const layer of layers) {
      const found = counterpart(layer, reference, key, referenceChild);
      if (found === undefined) break;
      if (found._tag === "Unproven") {
        unwraps = true;
        break;
      }
      if (found._tag === "Ambiguous") {
        candidates = found.candidates;
        break;
      }
      const chain = chainOf(found.type);
      nodes.push(...chain.nodes);
      unwraps ||= chain.unwraps;
      reference = layer;
      referenceChild = found.type;
    }
    if (candidates === undefined) {
      next.push(nodes);
      continue;
    }
    // Any of these fields could be the one written here, so each continues as an alternative,
    // and the wrapper is refused if any of them may unwrap an Option. A suspended one does so
    // where its target is read, as any alternative's suspension does.
    for (const type of candidates) {
      const chain = chainOf(type);
      unwraps ||= chain.unwraps;
      next.push([...nodes, ...chain.nodes]);
    }
  }
  return { projection: internProjection(next), unwraps };
};

/**
 * The layers a projected suspension's target is read with, in each alternative. A suspension with
 * an encoding of its own still marks its wire reader as a source where its target unwraps an
 * Option, as a codec there would, but its target adds no layers (see `counterpart`).
 */
const projectThunk = (projection: Projection | undefined): Projected => {
  const next: Layers[] = [];
  let unwraps = false;
  for (const layers of projection ?? []) {
    const nodes: SchemaAST.AST[] = [];
    for (const layer of layers) {
      if (layer._tag !== "Suspend") continue;
      const chain = chainOf(layer.thunk());
      unwraps ||= chain.unwraps;
      if (layer.encoding === undefined) nodes.push(...chain.nodes);
    }
    next.push(nodes);
  }
  return { projection: internProjection(next), unwraps };
};

const projectedCaches = new WeakMap<
  Projection,
  Record<"source" | "rival" | "none", WeakMap<SchemaAST.AST, SchemaAST.AST>>
>();

const projectedCache = (
  projection: Projection,
  position: WrapperPosition,
): WeakMap<SchemaAST.AST, SchemaAST.AST> => {
  let caches = projectedCaches.get(projection);
  if (caches === undefined) {
    caches = {
      source: new WeakMap(),
      rival: new WeakMap(),
      none: new WeakMap(),
    };
    projectedCaches.set(projection, caches);
  }
  return caches[position ?? "none"];
};

const guard = (root: SchemaAST.AST, reading: boolean): SchemaAST.AST => {
  /**
   * Visit a node. While reading, `projection` holds the decoded nodes whose children `ast`'s
   * children are encoded projections of, so an Option codec dropped by the projection still marks
   * its wire reader as a source.
   */
  const visit = (
    ast: SchemaAST.AST,
    position?: WrapperPosition,
    projection?: Projection,
  ): SchemaAST.AST => {
    const cache =
      projection !== undefined
        ? projectedCache(projection, position)
        : position === "source"
          ? guardedOptionSources
          : position === "rival"
            ? guardedOptionRivals
            : reading
              ? guardedReads
              : guardedVoids;
    const known = cache.get(ast);
    if (known !== undefined) return known;
    const rewritten = rewrite(ast, position, projection);
    // Follow unions and suspensions to their actual wire reader. A native Option schema
    // can legitimately take the wrapper as its own value, even inside another Option codec.
    const result =
      ast.encoding === undefined &&
      ast._tag !== "Suspend" &&
      ast._tag !== "Union" &&
      ((position === "source" && !isOptionDeclaration(ast)) ||
        (position === "rival" && ast._tag === "Objects"))
        ? notingWrapper(rewritten)
        : rewritten;
    if (result !== ast) origins.set(result, originOf(ast));
    cache.set(ast, result);
    return result;
  };
  const rewrite = (
    ast: SchemaAST.AST,
    position: WrapperPosition,
    projection: Projection | undefined,
  ): SchemaAST.AST => {
    /** Visit a child, as a source if it projects a decoded Option codec's wire side. */
    const visitChild = (
      key: PropertyKey,
      child: SchemaAST.AST,
      childPosition?: WrapperPosition,
      projected = projectChild(projection, ast, key, child),
    ) =>
      visit(
        child,
        projected.unwraps ? "source" : childPosition,
        projected.projection,
      );
    if (!reading && isPlainVoid(ast)) return guardVoid(ast);
    const struct = ast._tag === "Objects";
    const list = ast._tag === "Arrays";
    const union = ast._tag === "Union";
    const suspended = ast._tag === "Suspend";
    const isClass = classFields(ast) !== undefined;
    if (!reading && !struct && !list && !union && !suspended && !isClass)
      return ast;
    const unwraps = reading && readsOptionPayload(ast);
    const wirePosition = unwraps
      ? "source"
      : position !== undefined && isOptionDeclaration(ast)
        ? undefined
        : position;
    const last = ast.encoding?.at(-1);
    const encoding =
      (reading || !suspended) && ast.encoding
        ? mapSame(ast.encoding, (link) => {
            // A wire schema built from the decoded fields' projections, as Schema.encodeKeys
            // builds one, pairs its children with this node's own.
            let target = visit(
              link.to,
              link === last ? wirePosition : undefined,
              reading &&
                link === last &&
                (link.to._tag === ast._tag ||
                  (isClass && link.to._tag === "Objects"))
                ? internProjection([[ast]])
                : undefined,
            );
            if (unwraps && ast.encoding?.length === 1)
              target = readFieldlessPayload(ast, link.to, target);
            return target === link.to
              ? link
              : new SchemaAST.Link(target, link.transformation);
          })
        : ast.encoding;
    // Only the wire-most node at this position reads the wrapper as supplied.
    const raw = ast.encoding === undefined ? position : undefined;
    if (suspended) {
      // Follow a suspended schema only when it is read, so a recursive one stays finite.
      let target: SchemaAST.AST | undefined;
      return new SchemaAST.Suspend(
        () => {
          if (target !== undefined) return target;
          // A projected suspension reads the projection of its decoded counterpart's target.
          const projected = reading ? projectThunk(projection) : undefined;
          return (target = visit(
            ast.thunk(),
            projected?.unwraps === true ? "source" : raw,
            projected?.projection,
          ));
        },
        ast.annotations,
        undefined,
        encoding,
        ast.context,
      );
    }
    if (ast._tag === "Declaration" && isClass)
      return encoding === ast.encoding
        ? ast
        : new SchemaAST.Declaration(
            ast.typeParameters.map((parameter) =>
              parameter === ast.encoding![0].to ? encoding![0].to : parameter,
            ),
            ast.run,
            ast.annotations,
            ast.checks,
            encoding,
            ast.context,
            ast.encodingChecks,
            ast.encodingRun,
          );
    if (struct) {
      const properties = mapSame(ast.propertySignatures, (property) => {
        const type = visitChild(property.name, property.type);
        return type === property.type
          ? property
          : new SchemaAST.PropertySignature(property.name, type);
      });
      const indexes = mapSame(ast.indexSignatures, (index, at) => {
        const type = visitChild(positionKey("index", at), index.type);
        return type === index.type
          ? index
          : new SchemaAST.IndexSignature(index.parameter, type);
      });
      return encoding === ast.encoding &&
        properties === ast.propertySignatures &&
        indexes === ast.indexSignatures
        ? ast
        : new SchemaAST.Objects(
            properties,
            indexes,
            ast.annotations,
            ast.checks,
            encoding,
            ast.context,
            ast.encodingChecks,
          );
    }
    if (list) {
      const elements = mapSame(ast.elements, (element, at) =>
        visitChild(at, element),
      );
      const rest = mapSame(ast.rest, (element, at) =>
        visitChild(positionKey("rest", at), element),
      );
      return encoding === ast.encoding &&
        elements === ast.elements &&
        rest === ast.rest
        ? ast
        : new SchemaAST.Arrays(
            ast.isMutable,
            elements,
            rest,
            ast.annotations,
            ast.checks,
            encoding,
            ast.context,
            ast.encodingChecks,
          );
    }
    if (!union) return replaceEncoding(ast, encoding);
    const projected = ast.types.map((member, at) =>
      projectChild(projection, ast, at, member),
    );
    const hasOption =
      reading &&
      ast.types.some(
        (member, at) => readsOptionPayload(member) || projected[at]!.unwraps,
      );
    const members = mapSame(ast.types, (member, at) =>
      visitChild(
        at,
        member,
        raw ?? (hasOption ? "rival" : undefined),
        projected[at],
      ),
    );
    if (encoding === ast.encoding && members === ast.types) return ast;
    const rewritten = new SchemaAST.Union(
      members,
      ast.options,
      ast.annotations,
      ast.checks,
      encoding,
      ast.context,
      ast.encodingChecks,
    );
    return reading && members !== ast.types
      ? notingMembers(rewritten)
      : rewritten;
  };
  return visit(root);
};
