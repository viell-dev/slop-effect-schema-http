# Release history

The current release is [0.22.0](./0.22.md). [Versions](../versions.md) covers installation and
updates. Use [Schema-backed input](../schema-input.md) and [Schema-backed
groups](../schema-groups.md) for today's rules and active limits; the articles below explain changes
between releases.

## 0.21 and later

- [0.22](./0.22.md): Effect's own JSON and form writers, computed values refused beside a group
  schema, `Request.NoInput` for a request with no bindings, and schema errors labelled by form.
- [0.21](./0.21.md): one strict pass through the schema, which withdrew the series below.

## Schema-input hardening, 0.6 to 0.20 {#schema-input-hardening}

From 0.6.0 on 2026-11-08 to 0.20.1 on 2026-11-28, each release extended rules that kept or refused
every field a caller gave to a schema. [0.21.0](./0.21.md), released on 2026-12-02, withdrew that
series and reads schema-backed input in one strict pass through the schema. The articles for those
releases describe what they did then. [Versions](../versions.md#update-to-0-22-from-an-earlier-0-x)
gives one route to 0.22 from any of them, with the few earlier changes that still apply.

::: details How the series fit together

The [0.16 batch](./0.16.md) groups optional/nullable object alternatives, sparse own cells and exact
native own iterators into one constructor-default extension. Compatible patch
[0.16.1](./0.16.md#recover-validated-query-and-header-unions) retains parent validation during
bounded stacked-union recovery; it does not extend the constructor-default proof again. The [0.17
release](./0.17.md) extends the 0.16 alternative rule to nested primitive unions such as
`Schema.Literals([...])` and `Schema.NullOr(Schema.String)`. The [0.18 release](./0.18.md) extends
it again, to encoded primitive and array-shaped members. It also extends the union preservation rule
to `Schema.Void` members, keeps keys under `Schema.Struct({})` in that strict reading, and
separately stops the field-by-field reading from sending a list as an index-keyed object. The [0.19
release](./0.19.md) replaces those proofs: every reading accounts for the values it was given,
whatever the schema's shape, which finishes the constructor-default repair and the recorded
preservation gaps. The [0.20 release](./0.20.md) applies that rule to `Option` payloads and
wrappers. Compatible patch [0.20.1](./0.20.md#send-a-schema-error-body-again) sends `Schema.Error`
bodies again and removes the extra preparation time and check runs 0.20.0 added; it does not extend
the rule.

The recurring renamed-field example tests several different questions. A later raw edit being
replaced by a generated field is one problem. A caller's encoded alias being ignored in favor of a
constructor default is another. Static input types and array normalization are separate layers.

| Release           | What changed for a consumer                                                      | Decisive new condition                                                     |
| ----------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [0.6.x](./0.6.md) | Refuse a replaced raw edit; recover some union/sibling and opaque-neighbor calls | Empty caller group for renamed defaults; separate bounded recoveries       |
| [0.7](./0.7.md)   | Extend the same replaced-raw-edit check                                          | A closed union wraps the renamed group                                     |
| [0.8](./0.8.md)   | Already working encoded input can compile                                        | Shared outer names had hidden an encoded alias from the type               |
| [0.9](./0.9.md)   | Validate an ignored caller alias instead of sending its default                  | Successful initial whole construction at an eligible root                  |
| [0.10](./0.10.md) | Already working nested encoded input can compile                                 | Whole encoded shapes below unchanged outer names                           |
| [0.11](./0.11.md) | Refuse another route to the same alias/default loss                              | Failed whole decoding followed by successful final fieldwise construction  |
| [0.12](./0.12.md) | Extend initial-constructor validation below an object                            | Unchanged direct-object ancestor fields                                    |
| [0.13](./0.13.md) | Extend that validation through a parent union                                    | Closed members share the same field schema                                 |
| [0.14](./0.14.md) | Extend that validation through positional ancestors                              | Stable dense array/tuple cells with matching output length                 |
| [0.15](./0.15.md) | Preserve actual array layout and handle symbol keys                              | An inner rewrite previously compacted/dropped cells or misread metadata    |
| [0.16](./0.16.md) | Validate aliases in the accepted remaining container profiles                    | Primitive alternatives, sparse own cells and exact native own iterators    |
| [0.17](./0.17.md) | Validate aliases beside Effect's nested primitive alternatives                   | An unencoded union whose members are all primitive alternatives            |
| [0.18](./0.18.md) | Validate aliases beside encoded primitive and array-shaped members               | Plain-transformation primitive codecs; a union's one list-reading member   |
| [0.19](./0.19.md) | Keep or refuse every supplied field, and refuse values a writer cannot represent | Plain data the library can see; no schema shape is required                |
| [0.20](./0.20.md) | Keep or refuse what an Option's payload and wrapper hold                         | Option codecs the library can see through, and native wrappers it is given |

Thus 0.9, 0.11–0.14 and 0.16–0.18 extend one constructor-default repair, which 0.19 finishes.
Versions 0.8 and 0.10 repair static types without changing runtime selection. Version 0.15 fixes
separate normalization defects and does not finish the constructor-default work; the 0.18 list
change is also a separate fix. Some successful results changed and some calls began to refuse, so
the articles retain their breaking-change migrations.

These narrow implementation proofs protect schema priority, effects, opaque boundaries and actual
caller/output evidence. They did not require a separate software publication for every extension.
The related work was released in smaller units than its consumer outcome warranted. The 0.16 batch
groups the accepted remaining container profiles from
[#170](https://github.com/viell-dev/slop-effect-schema-http/issues/170). The 0.19 release closes
that issue and [#143](https://github.com/viell-dev/slop-effect-schema-http/issues/143); what remains
was listed under [Limits and recovery as of
0.20](https://github.com/viell-dev/slop-effect-schema-http/blob/0.20.1/docs/schema-input.md#limits-and-recovery-active-limits-and-recovery)
with its reasons.

:::

## Earlier releases

- [0.5](./0.5.md): catch raw edits replaced by generated same-name fields.
- [0.4](./0.4.md): omittable groups and transformed-tag/default loss checks.
- [0.3](./0.3.md): preserve union fields and refuse more overwritten raw edits.
- [0.2](./0.2.md): request composition and schema group changes.
- [0.1](./0.1.md): the first finite-body release.

The [complete changelog](../changelog.md) includes patch releases and maintenance details.
