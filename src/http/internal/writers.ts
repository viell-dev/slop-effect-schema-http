import {
  Effect,
  Option,
  Schema,
  SchemaAST,
  SchemaIssue,
  SchemaParser,
} from "effect";
import { candidates } from "./candidates.js";
import {
  choosesOpaqueOption,
  classFields,
  decodedCodecs,
  type DecodedCodecs,
  isOptionDeclaration,
  readsOptionPayload,
  takesNoObject,
  unwrappedPayloadSource,
  writtenOptionSource,
} from "./excess.js";
import { isPlainData, statesPrototypeName } from "./plain.js";
import { stageRefuses } from "./primitive.js";

/** A union a write went through, the member that wrote the value, and the first that could not. */
export interface WriterNote {
  readonly value: object;
  readonly union: SchemaAST.AST;
  readonly member: SchemaAST.AST;
  readonly before: SchemaIssue.Issue | undefined;
}

/** What one write noted, in the order its unions finished. */
export type WriterNotes = Array<WriterNote>;

// Effect 4.0.7 and 4.1.4 spread parse options, preserving this per-write record. Revisit the
// channel if a supported peer stops forwarding symbol keys.
const record = Symbol("record union writers");
// The options of the write around a union's strict attempt, for what that attempt has to write loosely.
const around = Symbol("options around a strict attempt");
// Set where a member is tried because it holds the whole value, so no union inside it may drop any.
const whole = Symbol("write the whole value");
// What the caller gave at the place of each value a union writes, as far as preparation can tell.
const suppliedBy = Symbol("what the caller supplied");
type RecordingOptions = SchemaAST.ParseOptions & {
  readonly [record]?: WriterNotes;
  readonly [around]?: RecordingOptions;
  readonly [whole]?: true;
  readonly [suppliedBy]?: Supplied;
};

/**
 * What the caller gave at a value's place: its plain object there; `null` where nothing it gave
 * there can be accounted for, as where it gave nothing under that name or the reading made the
 * value; or `undefined` where preparation cannot pair the place with what the caller gave, so every
 * key the value holds counts as given.
 */
type Given = Record<PropertyKey, unknown> | null | undefined;

/**
 * Where a value a union writes may come from data that is not plain, as a class instance's fields
 * do. What the caller gave there cannot be accounted for, so the union writes it as before.
 */
const unaccounted = Symbol("not accounted for");

/** What the caller gave at the place of a value the write takes. */
type Supplied = (value: unknown) => Given | typeof unaccounted;

/**
 * What the caller gave at each place of the written value, found lazily the first time a union asks.
 *
 * @remarks
 * Each object of the written value is paired with the caller's value at the same place, following
 * only names the two share and plain data on both sides. Where what the caller gave there, as the
 * schema normalised it, holds no key the value does not, a key only the value holds is one the
 * reading made, as a constructor default is, so the caller gave nothing below it. A key no schema
 * there states is left out by that normalising and read by nothing, so it does not count. An object
 * met at two places with different values pairs with neither, and nor does anything below it. A
 * value the walk does not pair, as one Effect writes again below a renamed struct from what a
 * union's first write wrote, one parsed from text, or an `Option`'s payload, counts as given in
 * every key where everything the caller gave is plain data. Otherwise it may come from data that is
 * not plain and cannot be accounted for.
 */
const pairing = (input: WriteInput): Supplied => {
  let pairs: WeakMap<object, Given> | undefined;
  let plain: boolean | undefined;
  return (value) => {
    pairs ??= paired(input);
    const at = isKeyed(value) ? pairs.get(value) : undefined;
    if (at !== undefined) return at;
    plain ??= isPlainThroughout(input.caller);
    return plain ? undefined : unaccounted;
  };
};

/** What the caller gave at each place of the written value that {@link pairing} pairs. */
const paired = ({
  caller,
  given,
  value,
}: WriteInput): WeakMap<object, Given> => {
  const pairs = new WeakMap<object, Given>();
  /** Pair nothing at `held` or below it. */
  const unpair = (held: unknown): void => {
    if (
      !isKeyed(held) ||
      !isPlainData(held) ||
      (pairs.has(held) && pairs.get(held) === undefined)
    )
      return;
    pairs.set(held, undefined);
    for (const key of Reflect.ownKeys(held)) unpair(held[key]);
  };
  /** Pair `held` with `at`, and say whether it was met for the first time. */
  const meet = (held: object, at: Given): boolean => {
    if (!pairs.has(held)) {
      pairs.set(held, at);
      return true;
    }
    if (pairs.get(held) !== at) unpair(held);
    return false;
  };
  /** The caller gave nothing at `held` or below it. */
  const made = (held: unknown): void => {
    if (!isKeyed(held) || !isPlainData(held) || !meet(held, null)) return;
    for (const key of Reflect.ownKeys(held)) made(held[key]);
  };
  const pair = (from: unknown, offered: unknown, held: unknown): void => {
    if (
      !isKeyed(from) ||
      !isKeyed(offered) ||
      !isKeyed(held) ||
      !isPlainData(from) ||
      !isPlainData(offered) ||
      !isPlainData(held) ||
      !meet(held, offered)
    )
      return;
    const onlyShared = Reflect.ownKeys(offered).every((key) =>
      Object.hasOwn(held, key),
    );
    for (const key of Reflect.ownKeys(held))
      if (Object.hasOwn(offered, key)) pair(from[key], offered[key], held[key]);
      else if (onlyShared) made(held[key]);
  };
  pair(caller, given, value);
  return pairs;
};

/**
 * Whether every object a value holds, at any depth, is plain data. A `Some` counts as its payload,
 * which a codec that unwraps it writes in its place.
 */
const isPlainThroughout = (value: unknown): boolean => {
  const seen = new Set<object>();
  const visit = (item: unknown): boolean => {
    if (!isKeyed(item) || seen.has(item)) return true;
    seen.add(item);
    if (Option.isOption(item)) {
      if (Option.isNone(item)) return true;
      const payload = Object.getOwnPropertyDescriptor(item, "value");
      return (
        payload !== undefined && "value" in payload && visit(payload.value)
      );
    }
    return (
      isPlainData(item) &&
      Reflect.ownKeys(item).every((key) => visit(item[key]))
    );
  };
  return visit(value);
};

/**
 * Parse options that make a recording writer note each member that wrote a value. With what the
 * caller gave for it, a member tried only once its strict attempt failed for another reason may not
 * write under a name the caller used for a field the value no longer holds. Without it, nothing is
 * accounted for, and each union writes as before.
 */
export const recordingInto = (
  writers: WriterNotes,
  input?: WriteInput,
): RecordingOptions => ({
  [record]: writers,
  ...(input !== undefined && { [suppliedBy]: pairing(input) }),
});

/**
 * How a union member is tried: strictly, as the write's options say but with no union inside it
 * dropping a key, or as the write's options say.
 */
type Mode = "strict" | "whole" | "loose";

/** A union member to try, and how. */
interface Attempt {
  readonly index: number;
  readonly mode: Mode;
}

/** Members a union tries in turn, and which of them to try once the stages before have run. */
interface Stage {
  readonly attempts: ReadonlyArray<Attempt>;
  readonly admits: (attempt: Attempt) => boolean;
  /** Whether a member's write is kept here, where not every write is. */
  readonly keeps?: (output: unknown) => boolean;
  /** Whether a write not kept ends the stage and leaves the member to the stages after it. */
  readonly yields?: () => boolean;
  /** What the member that wrote here comes to, where it is not simply kept. */
  readonly settle?: (
    index: number,
  ) => Effect.Effect<unknown, SchemaIssue.Issue>;
  /**
   * What two members writing here in a one-of union come to, where that union does not fail: before
   * `after`, which goes on as though nothing had written here.
   */
  readonly twice?: (
    issue: SchemaIssue.OneOf,
    after: () => Effect.Effect<unknown, SchemaIssue.Issue>,
  ) => Effect.Effect<unknown, SchemaIssue.Issue>;
}

/**
 * Whether a write puts a field under a name the caller gave where the value it wrote holds nothing
 * by that name, as a member that renames a default into the place of a field the reading did not
 * keep. Below the written value, places are followed by the names the value, the output and what
 * the caller gave share. Where what the caller gave is not known, any name the value does not hold
 * counts.
 */
const replaces = (value: unknown, output: unknown, given: Given): boolean =>
  given !== null &&
  isKeyed(value) &&
  isKeyed(output) &&
  isPlainData(value) &&
  isPlainData(output) &&
  Reflect.ownKeys(output).some((key) => {
    if (
      !Object.prototype.propertyIsEnumerable.call(output, key) ||
      output[key] === undefined
    )
      return false;
    return Object.hasOwn(value, key)
      ? replaces(value[key], output[key], givenBelow(given, key))
      : given === undefined || isSupplied(given, key);
  });

const isSupplied = (given: Record<PropertyKey, unknown>, key: PropertyKey) =>
  Object.prototype.propertyIsEnumerable.call(given, key) &&
  given[key] !== undefined;

/**
 * What the caller gave below a key: its plain object there, `null` where it gave nothing there by
 * that name or what it gave is not plain data, and `undefined` where what it gave is not known.
 */
const givenBelow = (given: Given, key: PropertyKey): Given => {
  if (given === undefined || given === null) return given;
  const inner = isSupplied(given, key) ? given[key] : undefined;
  return isKeyed(inner) && isPlainData(inner) ? inner : null;
};

/** Whether a strict write's failure leaves room for a loose one, which would strip keys it names. */
const couldLoosen = (issue: SchemaIssue.Issue): boolean => {
  switch (issue._tag) {
    case "UnexpectedKey":
      return true;
    case "Pointer":
    case "Encoding":
    case "Filter":
      return couldLoosen(issue.issue);
    case "Composite":
      return issue.issues.every(couldLoosen);
    case "AnyOf":
      return issue.issues.some(couldLoosen);
    default:
      return false;
  }
};

/** A guarded Void declines an object or list. That says nothing about the value it was given. */
export const declinedByVoid = (issue: SchemaIssue.Issue): boolean =>
  issue._tag === "InvalidType" && issue.ast._tag === "Void";

type Parse = (
  input: unknown,
  options?: SchemaAST.ParseOptions,
) => Effect.Effect<unknown, SchemaIssue.Issue>;

// A declaration's parser is typed without services. The members' own services are already the
// writer's, which runs this declaration in the union's place.
const parser = (
  direction: "encode" | "decode",
  ast: SchemaAST.AST,
): (() => Parse) => {
  let parse: Parse | undefined;
  return () =>
    (parse ??= (
      direction === "encode"
        ? SchemaParser.encodeUnknownEffect
        : SchemaParser.decodeUnknownEffect
    )(Schema.make<Schema.Codec<unknown, unknown>>(ast)));
};

/**
 * A union that writes through a member that holds the whole value where one can, or else as Effect's
 * union does, and notes which member wrote each value.
 *
 * @remarks
 * The members to try are pre-selected as Effect selects them, so a member Effect would skip never
 * runs. Each in turn writes the value strictly or, where it states every key the value holds, as the
 * write's options say: what a strict write then refuses is the member's own, as a key its encoder
 * hands on or a field a class instance holds beside those it states. Only where no member can are
 * they tried as Effect tries them, those whose attempt failed only on keys it would strip.
 *
 * A step that reads the write's options can fail strictly for another reason, so that failure does
 * not show that the member cannot write as Effect writes it. Where the member written that way drops
 * a field the caller gave, the members that state every key the value holds are therefore tried as
 * the write's options say in its place, and where nothing writes, they are tried before the write
 * fails. A value a reading made, such as a constructor default, was not given, so a write dropping
 * only that is kept as it is, and nothing runs again. A member tried this way may not write a field
 * under a name the caller gave where the value holds nothing by that name, as a renamed member
 * writing a default in the place of a field the reading did not keep would. A member that drops a
 * field does not count against one that holds the value, as in the strict attempts; where two such
 * members write a one-of union's value, no other is tried, the write that dropped the field is kept,
 * and what it drops is refused for that ambiguity. Where the write comes to the members that hold
 * the value whatever the others write, as where every other member the loose attempts may take
 * drops a field the caller gave, those are tried first. None of this runs where the value may come
 * from data that is not plain, whose drops are Effect's own, nor where the write was not told what
 * the caller gave. Nor is a member tried this way where its write would take a `Some` holding an
 * object or list, or where an encoding link of the member or of a part of it leads to a schema that
 * could take one, whatever the value holds: Effect's reading of such a payload can drop a field
 * there that the check after the write does not see, so the value takes the route it took before.
 * In a one-of union, where one member that holds the value is such a member, none is tried this
 * way, since each member that writes counts.
 *
 * A failed attempt forgets what was noted inside it, so only the members of the write that succeeded
 * remain. An any-of union keeps its first success; a one-of union fails if two members write in one
 * stage. The union's checks, encoding and context stay with it.
 */
const noting = (
  original: SchemaAST.Union,
  members: ReadonlyArray<SchemaAST.AST>,
  encoding: SchemaAST.Encoding | undefined,
): SchemaAST.AST => {
  // Effect encodes through the flipped union, and pre-selects members as encoding parses them.
  const flipped = original.types.map(SchemaAST.flip);
  const asParsed = new SchemaAST.Union(
    flipped,
    original.options,
    original.annotations,
    original.encodingChecks,
    undefined,
    original.context,
    original.checks,
  );
  let select: ((input: unknown) => ReadonlyArray<number>) | undefined;
  const encoders = members.map((member) => parser("encode", member));
  const decode = parser(
    "decode",
    new SchemaAST.Union(
      members,
      original.options,
      original.annotations,
      undefined,
      undefined,
      original.context,
    ),
  );
  const oneOf = original.options?.mode === "oneOf";
  return new SchemaAST.Declaration(
    [],
    () => (input, _self, options) => decode()(input, options),
    original.annotations,
    original.checks,
    encoding,
    original.context,
    original.encodingChecks,
    () => (input, _self, options: RecordingOptions) => {
      const writers = options[record];
      const supplied = options[suppliedBy];
      const order = (select ??= candidates(flipped))(input);
      const within = options.onExcessProperty === "error";
      const loose = options[around] ?? options;
      const parseOptions: Record<Mode, RecordingOptions> = {
        strict: within
          ? options
          : { ...options, onExcessProperty: "error", [around]: options },
        whole: { ...loose, [whole]: true },
        loose,
      };
      const forget = (mark: number) => {
        if (writers !== undefined) writers.length = mark;
      };
      const start = writers?.length ?? 0;
      /** What each member's last attempt failed with. */
      const issues = new Map<number, SchemaIssue.Issue>();
      /** The members whose last strict or whole attempt failed only on keys a looser one strips. */
      const open = new Set<number>();
      /** The members that state every key the value holds. */
      const covering = new Set<number>();
      /** The members already tried as the write's options say. */
      const loosened = new Set<number>();
      const successes: Array<SchemaAST.AST> = [];
      let written:
        { readonly output: unknown; readonly index: number } | undefined;
      /** Where two members that cover a one-of union's value write it, so none of them is chosen. */
      let ambiguous: SchemaIssue.OneOf | undefined;
      const finish = (): Effect.Effect<unknown, SchemaIssue.Issue> => {
        if (written === undefined)
          return Effect.fail(
            ambiguous ??
              new SchemaIssue.AnyOf(
                asParsed,
                order.flatMap((index) => issues.get(index) ?? []),
                input,
                options,
              ),
          );
        const { index, output } = written;
        if (
          writers !== undefined &&
          typeof input === "object" &&
          input !== null
        )
          writers.push({
            value: input,
            union: original,
            member: original.types[index]!,
            before:
              ambiguous ??
              order
                .slice(0, order.indexOf(index))
                .flatMap((earlier) => issues.get(earlier) ?? [])
                .find((issue) => !declinedByVoid(issue)),
          });
        return Effect.succeed(output);
      };
      /** Each member strictly, in an any-of union followed by its whole attempt where it covers. */
      const strictAttempts: Array<Attempt> = [];
      /** A one-of union's members that cover the value, written whole. */
      const wholeAttempts: Array<Attempt> = [];
      /** Every member as the write's options say, as Effect tries them. */
      const looseAttempts: Array<Attempt> = [];
      /** The members that cover the value, as the write's options say. */
      const looseCovering: Array<Attempt> = [];
      for (const index of order) {
        const member = original.types[index]!;
        looseAttempts.push({ index, mode: "loose" });
        // A Void writes any value strictly, so it may only follow the members that keep one.
        if (member._tag === "Void" && isKeyed(input)) {
          open.add(index);
          continue;
        }
        strictAttempts.push({ index, mode: "strict" });
        if (statesEveryKey(member, input)) {
          covering.add(index);
          (oneOf ? wholeAttempts : strictAttempts).push({
            index,
            mode: "whole",
          });
          looseCovering.push({ index, mode: "loose" });
        }
      }
      /** A whole or loose attempt follows a strict one that failed only on keys it would strip. */
      const reopened = ({ index, mode }: Attempt) =>
        mode === "strict" || open.has(index);
      /** What the caller gave for this value, asked only once a stage needs it. */
      const given = () =>
        supplied === undefined ? unaccounted : supplied(input);
      const accounted = new Map<number, boolean>();
      /** Whether what a member's loose write leaves out of this value can be accounted for. */
      const accountable = (index: number) => {
        let known = accounted.get(index);
        if (known === undefined)
          accounted.set(
            index,
            (known = takesNoObjectSome(original.types[index]!, input)),
          );
        return known;
      };
      /**
       * Whether a member that covers the value may be written in a stage added for a step that reads
       * the options. In a one-of union, every member that covers the value would count against the
       * others, so none may be where one cannot.
       */
      const triable = (index: number) =>
        oneOf ? [...covering].every(accountable) : accountable(index);
      /** Whether a member writing this value drops a field the caller gave, where it can be told. */
      const losesGiven = (index: number) => {
        if (covering.has(index)) return false;
        const at = given();
        return (
          at !== unaccounted && dropsGiven(original.types[index]!, input, at)
        );
      };
      /**
       * The members that cover the value and were not yet tried as the write's options say, where
       * what such a write leaves out can be accounted for. Once two of them have written a one-of
       * union's value, neither is chosen and no other is tried.
       */
      const coveringLeft: Stage = {
        attempts: looseCovering,
        admits: ({ index }) =>
          ambiguous === undefined &&
          !loosened.has(index) &&
          given() !== unaccounted &&
          triable(index),
        // What such a member writes in the place of a field the caller gave is not theirs.
        keeps: (output) => {
          const at = given();
          return at !== unaccounted && !replaces(input, output, at);
        },
      };
      let decided:
        { readonly applies: boolean; readonly yields: boolean } | undefined;
      /**
       * Whether the loose attempts come to what the members that cover the value write, wherever the
       * members that drop a field stand, so that the dropping writes would only be set aside: where
       * every other member the loose attempts may write drops a field the caller gave, and the
       * members that cover the value are none of them or, in an any-of union, all. A one-of union
       * still needs the dropping writes where two members that cover the value write it. Asked as
       * the loose attempts begin.
       */
      const coveringFirst = () =>
        (decided ??= (() => {
          const tried = looseAttempts.filter(({ index }) => open.has(index));
          const dropping = tried.filter(({ index }) => !covering.has(index));
          const among = tried.length - dropping.length;
          return {
            applies:
              dropping.length > 0 &&
              (among === 0 || (!oneOf && among === covering.size)) &&
              dropping.every(({ index }) => losesGiven(index)),
            yields: among > 0,
          };
        })());
      /**
       * Try a stage's members in turn, then `after`: an any-of union after its first write, a one-of
       * union once every member has been tried. Two writes come to `twice`.
       */
      const tryStage = (
        current: Stage,
        after: () => Effect.Effect<unknown, SchemaIssue.Issue>,
        twice: NonNullable<Stage["twice"]> = (issue) => Effect.fail(issue),
        position = 0,
      ): Effect.Effect<unknown, SchemaIssue.Issue> => {
        const next = current.attempts[position];
        if (next === undefined) return after();
        const following = () => tryStage(current, after, twice, position + 1);
        if (!current.admits(next)) return following();
        const { index, mode } = next;
        // An attempt uses up the room the member's last strict or whole failure left.
        open.delete(index);
        if (mode === "loose") loosened.add(index);
        const mark = writers?.length ?? 0;
        return Effect.matchEffect(
          encoders[index]!()(input, parseOptions[mode]),
          {
            onFailure: (issue) => {
              forget(mark);
              issues.set(index, issue);
              if (mode !== "loose" && couldLoosen(issue)) open.add(index);
              return following();
            },
            onSuccess: (output) => {
              if (current.keeps?.(output) === false) {
                forget(mark);
                if (current.yields?.() !== true) return following();
                // The loose attempts write the member as Effect does, if nothing before it writes.
                open.add(index);
                return after();
              }
              successes.push(flipped[index]!);
              if (written === undefined) {
                written = { output, index };
                return oneOf ? following() : after();
              }
              forget(start);
              return twice(
                new SchemaIssue.OneOf(asParsed, [...successes], input, options),
                after,
              );
            },
          },
        );
      };
      /**
       * Where the member that wrote drops a field the caller gave, the members that cover the value
       * are tried in its place. Where none of them writes it, or two write a one-of union's value,
       * the write that was set aside comes to `otherwise`.
       */
      const instead = (
        otherwise: () => Effect.Effect<unknown, SchemaIssue.Issue>,
      ) => {
        const aside = {
          written,
          notes: writers?.splice(start) ?? [],
          successes: successes.splice(0),
        };
        written = undefined;
        const restore = () => {
          forget(start);
          writers?.push(...aside.notes);
          written = aside.written;
          successes.splice(0, successes.length, ...aside.successes);
          return otherwise();
        };
        return tryStage(
          coveringLeft,
          () => (written === undefined ? restore() : finish()),
          (issue) => {
            ambiguous = issue;
            return restore();
          },
        );
      };
      // Inside a strict or whole attempt nothing may be written loosely.
      const stages: ReadonlyArray<Stage> = [
        { attempts: strictAttempts, admits: reopened },
        { attempts: wholeAttempts, admits: reopened },
        ...(within || options[whole] === true
          ? []
          : [
              // No write is made only to be set aside, so no level of a recursive union is written
              // twice.
              {
                ...coveringLeft,
                admits: (attempt: Attempt) =>
                  coveringFirst().applies && coveringLeft.admits(attempt),
                yields: () => coveringFirst().yields,
                // Neither stands, and no other member that covers the value is tried: what the
                // members that drop a field write decides, as in `instead`.
                twice: (
                  issue: SchemaIssue.OneOf,
                  after: () => Effect.Effect<unknown, SchemaIssue.Issue>,
                ) => {
                  ambiguous = issue;
                  written = undefined;
                  successes.length = 0;
                  return after();
                },
              },
              {
                attempts: looseAttempts,
                admits: reopened,
                settle: (index: number) =>
                  losesGiven(index) ? instead(finish) : finish(),
                twice: (issue: SchemaIssue.OneOf) =>
                  given() === unaccounted
                    ? Effect.fail(issue)
                    : instead(() => Effect.fail(issue)),
              },
              // Before the write fails, every member that covers the value is tried.
              coveringLeft,
            ]),
      ];
      const run = (stage = 0): Effect.Effect<unknown, SchemaIssue.Issue> => {
        const current = stages[stage];
        if (current === undefined) return finish();
        return tryStage(
          current,
          () =>
            written === undefined
              ? run(stage + 1)
              : (current.settle?.(written.index) ?? finish()),
          current.twice,
        );
      };
      return run();
    },
  );
};

/**
 * A union that tries its members as Effect's union does, but keeps the whole value where a member
 * can, and refuses it where only a member that drops part of it can write it.
 *
 * @remarks
 * The members are pre-selected and ordered as Effect selects them, and each is tried at most once,
 * with the write's own options, in that order, as Effect tries them. A member that provably states
 * every key the value holds ({@link provesEveryKey}, decided from the schemas alone, so that no
 * schema callback runs to answer it) writes it as soon as it succeeds, which is Effect's own result
 * where its first success is such a member. Where an earlier member's write would leave a key out,
 * only the members after it that provably state every key are tried, and the first that writes
 * replaces it. Where no member that states every key could write the value, before that write or
 * after it, the union fails with their failures rather than write the value without the key. So a
 * member Effect would not try runs only where its attempt changes the result, to the whole value or
 * to a refusal; where no member states every key, Effect's own write stands. A one-of union is tried
 * exactly as Effect tries it. The union's checks, encoding and context stay with it.
 */
const preferring = (
  original: SchemaAST.Union,
  members: ReadonlyArray<SchemaAST.AST>,
  encoding: SchemaAST.Encoding | undefined,
): SchemaAST.AST => {
  const flipped = original.types.map(SchemaAST.flip);
  const asParsed = new SchemaAST.Union(
    flipped,
    original.options,
    original.annotations,
    original.encodingChecks,
    undefined,
    original.context,
    original.checks,
  );
  let select: ((input: unknown) => ReadonlyArray<number>) | undefined;
  const encoders = members.map((member) => parser("encode", member));
  const decode = parser(
    "decode",
    new SchemaAST.Union(
      members,
      original.options,
      original.annotations,
      undefined,
      undefined,
      original.context,
    ),
  );
  const oneOf = original.options?.mode === "oneOf";
  return new SchemaAST.Declaration(
    [],
    () => (input, _self, options) => decode()(input, options),
    original.annotations,
    original.checks,
    encoding,
    original.context,
    original.encodingChecks,
    () => (input, _self, options) => {
      const order = (select ??= candidates(flipped))(input);
      const issues: Array<SchemaIssue.Issue> = [];
      const successes: Array<SchemaAST.AST> = [];
      /** The first write, kept aside where it leaves a key out. */
      let aside: { readonly output: unknown } | undefined;
      /** The failures of the members that state every key the value holds. */
      const keeping: Array<SchemaIssue.Issue> = [];
      const holds = (index: number) =>
        provesEveryKey(original.types[index]!, input);
      const attempt = (
        position: number,
      ): Effect.Effect<unknown, SchemaIssue.Issue> => {
        if (position === order.length)
          return aside !== undefined && keeping.length === 0
            ? Effect.succeed(aside.output)
            : Effect.fail(
                new SchemaIssue.AnyOf(
                  asParsed,
                  aside === undefined ? issues : keeping,
                  input,
                  options,
                ),
              );
        const index = order[position]!;
        if (!oneOf && aside !== undefined && !holds(index))
          return attempt(position + 1);
        return Effect.matchEffect(encoders[index]!()(input, options), {
          onFailure: (issue) => {
            issues.push(issue);
            if (!oneOf && holds(index)) keeping.push(issue);
            return attempt(position + 1);
          },
          onSuccess: (output) => {
            if (oneOf) {
              successes.push(flipped[index]!);
              if (aside !== undefined)
                return Effect.fail(
                  new SchemaIssue.OneOf(asParsed, successes, input, options),
                );
              aside = { output };
              return attempt(position + 1);
            }
            if (holds(index)) return Effect.succeed(output);
            aside ??= { output };
            return attempt(position + 1);
          },
        });
      };
      return attempt(0);
    },
  );
};

/**
 * Whether a union member's write can leave its key out, as `OptionFromOptionalKey`'s does for a
 * `None`. A suspension is not resolved to find out.
 */
const mayOmit = (ast: SchemaAST.AST): boolean =>
  ast._tag === "Union"
    ? ast.types.some(mayOmit)
    : SchemaAST.isOptional(SchemaAST.toEncoded(ast));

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

/**
 * The writer with every visible union noting which member wrote each value.
 *
 * @remarks
 * Each union pre-selects and orders its members by the installed Effect's rules, so it writes what
 * the plain writer writes when it can keep the whole value. It follows suspensions when written,
 * classes into their structs, and every Option codec that reads a payload into that payload, on
 * both sides, whatever its encoder does with it. A transformation or middleware on a union itself
 * makes Effect choose again on a transformed copy. That choice is noted against the copy and
 * remains the schema's own.
 *
 * Effect parses a `Some`'s payload against the codec's decoded payload before the codec's encoder
 * runs, so a union there would take its first fit and hand the encoder only part of what the read
 * kept. A codec whose payload is found on the wire is followed as before, its unions noting their
 * members. On both sides of a codec the writer follows only through its decoded payload, and in a
 * union of such codecs and scalars on a wire side, which Effect wrote alone before, a union is
 * tried as Effect tries it, each member at most once ({@link preferring}), so no encoder or check
 * there runs more often than Effect runs it where its write keeps the whole value. `contract`, the schema `root` was made from, if any, finds a codec nested
 * in a decoded payload below a suspension the JSON codec rebuilt.
 */
export const recordingWriter = (
  root: SchemaAST.AST,
  contract: SchemaAST.AST = root,
): SchemaAST.AST => {
  type Visit = (ast: SchemaAST.AST, source?: SchemaAST.AST) => SchemaAST.AST;
  /** Where a walk is: a wire side, a codec's decoded payload, or a wire side Effect wrote alone. */
  interface Walk {
    readonly inPayload: boolean;
    /** In a codec's decoded payload, the codecs nested there, found by identity. */
    readonly within?: DecodedCodecs | undefined;
    /** On a wire side the writer did not reach before, unions are tried as Effect tries them. */
    readonly prefer?: boolean;
  }
  const walker = (walk: Walk): Visit => {
    const cache = new WeakMap<SchemaAST.AST, SchemaAST.AST>();
    const projections = new WeakMap<
      SchemaAST.AST,
      WeakMap<SchemaAST.AST, SchemaAST.AST>
    >();
    const visit = (ast: SchemaAST.AST, source = ast): SchemaAST.AST => {
      if (source === ast) {
        const cached = cache.get(ast);
        if (cached !== undefined) return cached;
        const result = rewrite(ast, source, visit, walk);
        cache.set(ast, result);
        return result;
      }
      let projected = projections.get(source);
      if (projected === undefined) {
        projected = new WeakMap();
        projections.set(source, projected);
      }
      const cached = projected.get(ast);
      if (cached !== undefined) return cached;
      const result = rewrite(ast, source, visit, walk);
      projected.set(ast, result);
      return result;
    };
    return visit;
  };
  // Effect parses a Some against the decoded projection before unwrapping it. Carry the
  // source through that projection so a nested unwrapping codec keeps its provenance.
  // A plain Schema.Option encountered along either path remains an opaque declaration.
  const rewrite = (
    ast: SchemaAST.AST,
    source: SchemaAST.AST,
    visit: Visit,
    walk: Walk,
  ): SchemaAST.AST => {
    const { inPayload, within, prefer = false } = walk;
    if (!prefer && inPayload && source._tag === "Union") {
      // A synthetic strict attempt would change which member Effect writes inside a tagged
      // Option. On a codec's decoded payload walked from its wire source, which runs no encoder,
      // an Option the writer follows into its payload is not opaque. On a wire side only one whose
      // payload is found there is, as before; a union of the others and scalars is tried as
      // Effect tries it, so their encoders run no more often than Effect runs them.
      const wire = within === undefined && source === ast;
      if (
        choosesOpaqueOption(
          source,
          (type) =>
            writtenOptionSource(type) !== undefined ||
            (!wire && payloadWalk(type, type, visit, within) !== undefined),
        )
      )
        return wire ? visitWire(ast) : ast;
    }
    if (ast._tag === "Suspend") {
      // Follow a suspended schema only when it is written, so a recursive one stays finite.
      let target: SchemaAST.AST | undefined;
      return new SchemaAST.Suspend(
        () =>
          (target ??=
            source !== ast && source._tag === "Suspend"
              ? visit(ast.thunk(), source.thunk())
              : // In a decoded payload, the codecs behind a suspension are found once it resolves.
                visit(within?.resolveAndRecord(ast) ?? ast.thunk())),
        ast.annotations,
        undefined,
        ast.encoding,
        ast.context,
      );
    }
    const follow = payloadWalk(ast, source, visit, within);
    if (
      ast._tag !== "Objects" &&
      ast._tag !== "Arrays" &&
      ast._tag !== "Union" &&
      classFields(ast) === undefined &&
      follow === undefined
    )
      return ast;
    // A codec followed before keeps its noted wire side. A wire side the writer did not reach
    // before is tried as Effect tries it.
    const linkWalk =
      follow === undefined
        ? visit
        : !prefer &&
            within === undefined &&
            source._tag === "Declaration" &&
            writtenOptionSource(source) !== undefined
          ? visitPayload
          : visitWire;
    const encoding =
      ast.encoding &&
      mapSame(ast.encoding, (link) => {
        const target = linkWalk(link.to);
        return target === link.to
          ? link
          : new SchemaAST.Link(target, link.transformation);
      });
    if (ast._tag === "Declaration") {
      // Effect parses the native Some's payload before applying the codec's encoding links.
      const typeParameters =
        follow === undefined
          ? ast.typeParameters
          : mapSame(ast.typeParameters, (parameter) => follow(parameter));
      return encoding === ast.encoding && typeParameters === ast.typeParameters
        ? ast
        : new SchemaAST.Declaration(
            typeParameters,
            ast.run,
            ast.annotations,
            ast.checks,
            encoding,
            ast.context,
            ast.encodingChecks,
            ast.encodingRun,
          );
    }
    if (ast._tag === "Objects") {
      const properties = mapSame(ast.propertySignatures, (property, index) => {
        const type = visit(
          property.type,
          source._tag === "Objects"
            ? source.propertySignatures[index]?.type
            : undefined,
        );
        return type === property.type
          ? property
          : new SchemaAST.PropertySignature(property.name, type);
      });
      const indexes = mapSame(ast.indexSignatures, (index, position) => {
        const type = visit(
          index.type,
          source._tag === "Objects"
            ? source.indexSignatures[position]?.type
            : undefined,
        );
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
    if (ast._tag === "Arrays") {
      const elements = mapSame(ast.elements, (element, index) =>
        visit(
          element,
          source._tag === "Arrays" ? source.elements[index] : undefined,
        ),
      );
      const rest = mapSame(ast.rest, (element, index) =>
        visit(
          element,
          source._tag === "Arrays" ? source.rest[index] : undefined,
        ),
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
    if (ast._tag !== "Union") return ast;
    // A member that can leave its key out passes that up only through Effect's own union, which a
    // declaration in its place cannot do, so where Effect alone wrote such a union it still does.
    if (prefer && ast.types.some(mayOmit)) return ast;
    const members = ast.types.map((member, index) =>
      visit(member, source._tag === "Union" ? source.types[index] : undefined),
    );
    return (prefer ? preferring : noting)(ast, members, encoding);
  };
  /**
   * How to walk the payload of the codec at a place, or undefined where there is none to follow.
   *
   * @remarks
   * A codec whose payload is found on the wire is walked with that payload as the provenance of
   * its nested codecs. Any other, such as one with an effectful encoder, more than one
   * transformation, or a payload the JSON codec rebuilds, is walked through its decoded payload
   * alone, where a nested codec is found by identity, as the comparison finds it: `Schema.toType`
   * keeps the decoded side of the codec the JSON codec rebuilt. A native Option found by neither is
   * a `Schema.Option`, whose contents stay Effect's.
   */
  const payloadWalk = (
    ast: SchemaAST.AST,
    source: SchemaAST.AST,
    visit: Visit,
    within: DecodedCodecs | undefined,
  ): Visit | undefined => {
    if (source._tag !== "Declaration") return undefined;
    const payload = writtenOptionSource(source);
    if (payload !== undefined)
      return (parameter) => visitPayload(parameter, payload);
    if (readsOptionPayload(source) && source.typeParameters.length === 1)
      return visitDecoded();
    return source === ast &&
      isOptionDeclaration(ast) &&
      within?.has(ast) === true
      ? visit
      : undefined;
  };
  // One walk serves every decoded payload the writer reaches only through that side: a decoded node
  // reads the same under any codec, and its unions are tried as Effect tries them. Its codecs are
  // found in the contract the schema was made from, where a suspension's decoded side is
  // Schema.toType of the suspension itself, and in the schema.
  let decoded: Visit | undefined;
  const visitDecoded = () =>
    (decoded ??= walker({
      inPayload: true,
      within: decodedCodecs(contract === root ? [root] : [contract, root]),
      prefer: true,
    }));
  const visitPayload = walker({ inPayload: true });
  const visitWire = walker({ inPayload: true, prefer: true });
  return walker({ inPayload: false })(root);
};

/** Any object or list, whose keys can be read. */
export const isKeyed = (
  value: unknown,
): value is Record<PropertyKey, unknown> =>
  typeof value === "object" && value !== null;

/** Whether an index signature's parameter takes a key, as Effect selects a record's keys. */
const takes = (parameter: SchemaAST.AST, key: PropertyKey): boolean => {
  switch (parameter._tag) {
    case "String":
      return (
        typeof key === "string" &&
        (parameter.checks === undefined ||
          Schema.is(Schema.make<Schema.Top>(parameter))(key))
      );
    case "TemplateLiteral":
      return (
        typeof key === "string" &&
        Schema.is(Schema.make<Schema.Top>(parameter))(key)
      );
    case "Number":
      return (
        typeof key === "string" &&
        String(Number(key)) === key &&
        Schema.is(Schema.make<Schema.Top>(parameter))(Number(key))
      );
    case "Symbol":
    case "UniqueSymbol":
      return (
        typeof key === "symbol" &&
        Schema.is(Schema.make<Schema.Top>(parameter))(key)
      );
    case "Union":
      return parameter.types.some((type) => takes(type, key));
    default:
      return false;
  }
};

/** A struct's fields by name, read once for each struct the walk meets. */
const fieldTypesBy = new WeakMap<
  SchemaAST.Objects,
  ReadonlyMap<PropertyKey, SchemaAST.AST>
>();

const fieldTypesOf = (ast: SchemaAST.Objects) => {
  let fields = fieldTypesBy.get(ast);
  if (fields === undefined)
    fieldTypesBy.set(
      ast,
      (fields = new Map(
        ast.propertySignatures.map(({ name, type }) => [name, type]),
      )),
    );
  return fields;
};

/**
 * The schemas a struct writes a key with: its field of that name and the signatures that take it,
 * or undefined where it drops the key. A struct that states no key keeps them all.
 */
const writtenWith = (
  ast: SchemaAST.Objects,
  key: PropertyKey,
): ReadonlyArray<SchemaAST.AST> | undefined => {
  const field = fieldTypesOf(ast).get(key);
  if (ast.indexSignatures.length === 0)
    return field !== undefined
      ? [field]
      : ast.propertySignatures.length === 0
        ? []
        : undefined;
  const types = ast.indexSignatures
    .filter(({ parameter }) => takes(parameter, key))
    .map(({ type }) => type);
  if (field !== undefined) types.unshift(field);
  return types.length > 0 ? types : undefined;
};

/** The schema of an item. Positions after a rest element read from its trailing elements. */
const itemType = (
  ast: SchemaAST.Arrays,
  index: number,
  length: number,
): SchemaAST.AST | undefined => {
  if (index < ast.elements.length) return ast.elements[index];
  // The trailing elements are counted from the end.
  const tail = Math.max(
    ast.elements.length,
    length - Math.max(0, ast.rest.length - 1),
  );
  return index >= tail ? ast.rest[index - tail + 1] : ast.rest[0];
};

/**
 * Whether a schema states every key of a value that counts, at each place whose structure it shows:
 * every key where what the caller gave is not known, else the keys it gave there by name, and none
 * where nothing it gave there can be accounted for. A schema that takes no such value at all, as
 * text or a list where the value is an object, states its keys as `refused` says.
 */
const statesKeys = (
  ast: SchemaAST.AST,
  value: unknown,
  given: Given,
  refused: boolean,
): boolean => {
  if (!isKeyed(value) || given === null) return true;
  if (ast._tag === "Suspend")
    return statesKeys(ast.thunk(), value, given, refused);
  if (ast._tag === "Union")
    return ast.types.some((member) =>
      statesKeys(member, value, given, refused),
    );
  if (stageRefuses(ast, Array.isArray(value) ? "array" : "record"))
    return refused;
  if (ast._tag === "Objects")
    return Reflect.ownKeys(value).every((key) => {
      if (
        !Object.prototype.propertyIsEnumerable.call(value, key) ||
        value[key] === undefined
      )
        return true;
      const types = writtenWith(ast, key);
      if (types === undefined)
        return given !== undefined && !isSupplied(given, key);
      const below = givenBelow(given, key);
      return types.every((type) =>
        statesKeys(type, value[key], below, refused),
      );
    });
  if (ast._tag === "Arrays" && Array.isArray(value))
    return value.every((item, index) => {
      const type = itemType(ast, index, value.length);
      return (
        type === undefined ||
        statesKeys(type, item, givenBelow(given, index), refused)
      );
    });
  return true;
};

/**
 * Whether a write through a schema takes no `Some` that holds an object or list, at a place of the
 * value whose structure the schema shows, and leads to no schema that could take one where it
 * cannot show the value.
 *
 * @remarks
 * Below a `Some`, what a write keeps is accounted for only by the check after the write, never by
 * the writer. That check compares a codec's write only where the codec has a source and no other
 * schema at that place, in any union around it, reads the `Some` another way
 * ([#312](https://github.com/viell-dev/slop-effect-schema-http/issues/312)), and never where the
 * codec has no source
 * ([#411](https://github.com/viell-dev/slop-effect-schema-http/issues/411)). Elsewhere, Effect
 * reads the decoded payload as it writes it and takes its first member that fits, so a field that
 * member does not state is sent nowhere and nothing reports it. A union cannot tell which of these
 * holds at a place, so any such `Some` counts.
 *
 * The value is followed through the schema as declared, and into an Option codec's payload where
 * Effect's own getters unwrap it. Effect writes a schema's own encoding links after the parts inside
 * it, and a link's transformation can build any value, so what reaches a link's target is not the
 * value followed here: a target from which any schema could take such a `Some` counts, whatever the
 * value, even a `None`. So do a declaration's type parameters and links, such as a `Map`'s or a
 * class's: its own parser can change the value before a link that passes it through.
 */
const takesNoObjectSome = (root: SchemaAST.AST, value: unknown): boolean => {
  const active = new Map<object, Set<SchemaAST.AST>>();
  const visit = (ast: SchemaAST.AST, item: unknown): boolean => {
    // What a value that is not an object reaches matters only through links and unions.
    const noted = isKeyed(item) ? item : scalar;
    let seen = active.get(noted);
    if (seen === undefined) active.set(noted, (seen = new Set()));
    else if (seen.has(ast)) return true;
    seen.add(ast);
    if (!linksClear(ast)) return false;
    switch (ast._tag) {
      case "Suspend":
        return visit(ast.thunk(), item);
      case "Union":
        return ast.types.every((member) => visit(member, item));
    }
    if (!isKeyed(item)) return true;
    switch (ast._tag) {
      case "Objects":
        return Reflect.ownKeys(item).every(
          (key) =>
            !Object.prototype.propertyIsEnumerable.call(item, key) ||
            item[key] === undefined ||
            (writtenWith(ast, key)?.every((type) => visit(type, item[key])) ??
              true),
        );
      case "Arrays":
        return (
          !Array.isArray(item) ||
          item.every((element, index) => {
            const type = itemType(ast, index, item.length);
            return type === undefined || visit(type, element);
          })
        );
      case "Declaration": {
        const { encoding, typeParameters } = ast;
        if (!isOptionDeclaration(ast))
          return !typeParameters.some(holdsObjectSome);
        if (!Option.isOption(item)) return true;
        const source = unwrappedPayloadSource(ast);
        // Another codec's links can build any value, from a None too.
        if (source === undefined)
          return (
            (Option.isNone(item) || !someHoldsObject(item)) &&
            !(encoding ?? []).some(({ to }) => holdsObjectSome(to))
          );
        if (Option.isNone(item)) return true;
        const payload = Object.getOwnPropertyDescriptor(item, "value");
        return (
          payload !== undefined &&
          "value" in payload &&
          !isKeyed(payload.value) &&
          visit(source, payload.value)
        );
      }
      default:
        return true;
    }
  };
  return visit(root, value);
};

/** The key the walk notes the schemas a value that is not an object reached under. */
const scalar = {};

/** Whether a Some holds an object or list, or a payload that cannot be read as its own data. */
const someHoldsObject = (some: Option.Some<unknown>): boolean => {
  const payload = Object.getOwnPropertyDescriptor(some, "value");
  return (
    payload === undefined || !("value" in payload) || isKeyed(payload.value)
  );
};

/**
 * Whether no encoding link of a schema leads to one that could take a `Some` holding an object or
 * list. An Option declaration's own links are judged with its value.
 */
const linksClear = (ast: SchemaAST.AST): boolean =>
  ast.encoding === undefined ||
  isOptionDeclaration(ast) ||
  !ast.encoding.some(({ to }) => holdsObjectSome(to));

/** What {@link holdsObjectSome} found for a schema, kept once known. */
const objectSomes = new WeakMap<SchemaAST.AST, boolean>();

/**
 * Whether a schema could take a `Some` holding an object or list anywhere: an Option declaration
 * whose payload can be one, in the schema, its parts, what it suspends, a declaration's type
 * parameters or its encoding links' targets.
 */
const holdsObjectSome = (root: SchemaAST.AST): boolean => {
  const active = new Set<SchemaAST.AST>();
  const visited: Array<SchemaAST.AST> = [];
  const holds = (ast: SchemaAST.AST): boolean => {
    const known = objectSomes.get(ast);
    if (known !== undefined) return known;
    if (active.has(ast)) return false;
    active.add(ast);
    visited.push(ast);
    const found =
      (isOptionDeclaration(ast) && !ast.typeParameters.every(takesNoObject)) ||
      partsOf(ast).some(holds) ||
      (ast.encoding ?? []).some(({ to }) => holds(to));
    active.delete(ast);
    // A schema reached again inside itself counts as holding nothing until it is done, so only a
    // find is kept before the root is.
    if (found) objectSomes.set(ast, true);
    return found;
  };
  const found = holds(root);
  if (!found) for (const ast of visited) objectSomes.set(ast, false);
  return found;
};

/** The schemas a schema is made of, apart from its encoding. */
const partsOf = (ast: SchemaAST.AST): ReadonlyArray<SchemaAST.AST> => {
  switch (ast._tag) {
    case "Objects":
      return [
        ...ast.propertySignatures.map(({ type }) => type),
        ...ast.indexSignatures.map(({ type }) => type),
      ];
    case "Arrays":
      return [...ast.elements, ...ast.rest];
    case "Union":
      return ast.types;
    case "Suspend":
      return [ast.thunk()];
    case "Declaration":
      return ast.typeParameters;
    default:
      return [];
  }
};

/** Whether a schema states every key a value holds, at each place whose structure it shows. */
const statesEveryKey = (ast: SchemaAST.AST, value: unknown): boolean =>
  statesKeys(ast, value, undefined, false);

/**
 * Whether an index signature's parameter takes a key, where that can be told without running a
 * check a schema's author wrote: true or false, or undefined where only such a check could say.
 */
const takesWithoutChecks = (
  parameter: SchemaAST.AST,
  key: PropertyKey,
): boolean | undefined => {
  if (parameter._tag === "Union") {
    const answers = parameter.types.map((type) =>
      takesWithoutChecks(type, key),
    );
    return answers.includes(true)
      ? true
      : answers.includes(undefined)
        ? undefined
        : false;
  }
  const checked =
    parameter.checks !== undefined ||
    (parameter._tag === "TemplateLiteral" &&
      parameter.parts.some((part) => part.checks !== undefined));
  return checked ? undefined : takes(parameter, key);
};

/**
 * Whether a schema states every key a value holds, at each place whose structure it shows, decided
 * from the schemas alone: a record key that only its check could accept counts as not stated, so
 * no check runs to answer it, as {@link statesEveryKey} would run one.
 */
const provesEveryKey = (ast: SchemaAST.AST, value: unknown): boolean => {
  if (!isKeyed(value)) return true;
  if (ast._tag === "Suspend") return provesEveryKey(ast.thunk(), value);
  if (ast._tag === "Union")
    return ast.types.some((member) => provesEveryKey(member, value));
  if (stageRefuses(ast, Array.isArray(value) ? "array" : "record"))
    return false;
  if (ast._tag === "Objects")
    return Reflect.ownKeys(value).every((key) => {
      if (
        !Object.prototype.propertyIsEnumerable.call(value, key) ||
        value[key] === undefined
      )
        return true;
      const field = fieldTypesOf(ast).get(key);
      const types = field === undefined ? [] : [field];
      for (const { parameter, type } of ast.indexSignatures) {
        const taken = takesWithoutChecks(parameter, key);
        if (taken === undefined) return false;
        if (taken) types.push(type);
      }
      if (types.length === 0)
        return (
          ast.propertySignatures.length === 0 &&
          ast.indexSignatures.length === 0
        );
      return types.every((type) => provesEveryKey(type, value[key]));
    });
  if (ast._tag === "Arrays" && Array.isArray(value))
    return value.every((item, index) => {
      const type = itemType(ast, index, value.length);
      return type === undefined || provesEveryKey(type, item);
    });
  return true;
};

/**
 * Whether a schema would strip a field the caller supplied: a key the value holds that the schema
 * does not state, at a place whose structure it shows, that the caller gave under the same name
 * there. A value a reading made, such as a constructor default, was not supplied. Where what the
 * caller gave is not known, any such key counts: Effect writes a union below a renamed struct again,
 * from what its first write wrote, and what that second write drops is not accounted for.
 */
const dropsGiven = (
  ast: SchemaAST.AST,
  value: unknown,
  given: Given,
): boolean => !statesKeys(ast, value, given, true);

/** A supplied field a write dropped, and the union whose chosen member dropped it. */
export interface Dropped {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly union: ReadonlyArray<PropertyKey> | undefined;
  readonly before: SchemaIssue.Issue | undefined;
}

/** What a write was given, as the caller gave it and normalised, and the value it wrote. */
export interface WriteInput {
  /** The caller's value, which says where it is plain data. */
  readonly caller: unknown;
  /** The caller's value as the schema normalised it. */
  readonly given: unknown;
  /** The decoded value the write took. */
  readonly value: unknown;
}

/**
 * The supplied fields a relaxed write dropped.
 *
 * @remarks
 * A struct's type side reads only the names it states, so every struct the write goes through drops
 * the other keys of the value before any of its own steps run. A struct that states no key keeps
 * them all. A key counts when the caller supplied it and the decoded value holds it under the same
 * name; one a decoder made is in neither. Each union is followed into the member that wrote the
 * value at that place, as the write noted it. A class or other declaration, and a union no member of
 * which wrote there, is the schema's own reading.
 *
 * The walk goes only where the caller's value is plain data, held as own data properties, and the
 * schema there names nothing every object has. Elsewhere the write is Effect's own. Only the
 * structure the writer states is followed, so nothing inside an opaque value is read.
 */
export const dropped = (
  writer: SchemaAST.AST,
  { caller: root, given, value }: WriteInput,
  written: WriterNotes,
): ReadonlyArray<Dropped> => {
  if (written.length === 0) return [];
  const writers = new WeakMap<object, Map<SchemaAST.AST, WriterNote>>();
  for (const entry of written) {
    let at = writers.get(entry.value);
    if (at === undefined) writers.set(entry.value, (at = new Map()));
    if (!at.has(entry.union)) at.set(entry.union, entry);
  }
  const lost: Array<Dropped> = [];
  interface Choice {
    readonly path: ReadonlyArray<PropertyKey>;
    readonly before: SchemaIssue.Issue | undefined;
  }
  const visit = (
    ast: SchemaAST.AST,
    supplied: unknown,
    held: unknown,
    caller: unknown,
    path: ReadonlyArray<PropertyKey>,
    choice: Choice | undefined,
  ): void => {
    if (
      !isKeyed(supplied) ||
      !isKeyed(held) ||
      !isKeyed(caller) ||
      !isPlainData(caller) ||
      statesPrototypeName(ast)
    )
      return;
    let node: SchemaAST.AST | undefined = ast;
    let chosen = choice;
    while (node?._tag === "Suspend" || node?._tag === "Union") {
      if (node._tag === "Suspend") {
        node = node.thunk();
        continue;
      }
      const entry: WriterNote | undefined = writers.get(held)?.get(node);
      if (entry === undefined) return;
      chosen = { path, before: entry.before };
      node = entry.member;
    }
    // A class writes the fields it holds through the struct it states them in.
    node = (node && classFields(node)) ?? node;
    if (node?._tag === "Objects") {
      for (const key of Reflect.ownKeys(supplied)) {
        if (
          !Object.prototype.propertyIsEnumerable.call(supplied, key) ||
          supplied[key] === undefined ||
          !(key in held) ||
          held[key] === undefined
        )
          continue;
        const types = writtenWith(node, key);
        if (types === undefined)
          lost.push({
            path: [...path, key],
            union: chosen?.path,
            before: chosen?.before,
          });
        else if (isKeyed(supplied[key]) && isKeyed(held[key])) {
          // Plain data holds every field as its own data, so reading it runs no accessor. A proxy's
          // traps run, as they do throughout preparation.
          const at = [...path, key];
          for (const type of types)
            visit(type, supplied[key], held[key], caller[key], at, chosen);
        }
      }
      return;
    }
    if (
      node?._tag === "Arrays" &&
      Array.isArray(supplied) &&
      Array.isArray(held)
    ) {
      for (let index = 0; index < supplied.length; index++) {
        const type = itemType(node, index, held.length);
        if (type !== undefined && Object.hasOwn(supplied, index))
          visit(
            type,
            supplied[index],
            held[index],
            caller[index],
            [...path, index],
            chosen,
          );
      }
    }
  };
  visit(writer, given, value, root, [], undefined);
  return lost;
};
