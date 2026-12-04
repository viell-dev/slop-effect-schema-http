# Versions

## Choose a release

`0.22.0` is the current stable release, available from npm and GitHub. [Getting
started](./getting-started.md) adds it to your Effect project. Use the [current input
reference](./schema-input.md) for today's supported behavior and [Schema-backed
groups](./schema-groups.md) for how a group's schema relates to its other declarations.

The npm `latest` tag selects the stable release, so ordinary install commands need no version
suffix. The `rc` tag still identifies `0.1.0-rc.1`; use an explicit prerelease version when
evaluating a candidate.

## Update to 0.22 from an earlier 0.x

Update straight to `0.22.0`; the releases in between need not be installed one by one.

1. Work through the update checklist in [What's in 0.22](./release-notes/0.22.md#update). It covers
   the JSON and form writers used without a schema, computed values beside a group schema, and
   requests with no bindings, which now take `Request.NoInput`.
2. From `0.20` or earlier, also work through the update checklist in [What's in
   0.21](./release-notes/0.21.md#update). In 0.21, a schema-backed path value, query or header
   group, or body is one whole value, in the schema's application form or its wire form, and goes
   through the schema once. `Request.ParseOptions` sets Effect's parse options, which by default
   refuse a key that a struct with declared fields does not state, and a query or header group takes
   one schema or raw values. The checklist covers every schema-backed input, whichever release you
   start from.
3. From `0.18` or earlier, a query or header value that is not text, a number, a boolean, a `Date`
   or a flat list of them fails with `InvalidRequest`
   ([0.19](./release-notes/0.19.md#send-scalars-in-queries-and-headers)), and body encoders can fail
   with `HttpBodyError`, so a handler written for `SchemaError` alone needs to handle it. From
   `0.17` or earlier, so does a group schema whose output is not a record of fields or a list of
   pairs ([0.18](./release-notes/0.18.md#report-non-object-query-and-header-groups)).
4. From `0.3` or earlier, a query or header group whose schema accepts `{}` may be left out, which
   can widen a generic helper's input constraint
   ([0.4](./release-notes/0.4.md#leave-empty-groups-out)).
5. From `0.1`, check your paths first: the constructor's path and `Request.path` are joined exactly.
   Follow [Update from 0.1](./release-notes/0.2.md#update-from-0-1) for the path, declared-header,
   constructor-query, GET-body, type and extension changes, except its step on raw values beside a
   schema, which 0.21 replaces.

Apart from these steps, the schema-input instructions of the 0.3 to 0.20 articles no longer apply:
0.21 withdrew the kept-or-refused rules they describe, and step 2 replaces them. Those articles show
what each release did then.

## Update or remove an installation

Read the release article and any migration instructions before updating. Install your chosen
published version with `npm install viell-effect-schema-http@VERSION`, replacing `VERSION` with its
release number. Commit your application's lockfile so deployments use the dependency versions you
tested.

Review Effect updates too. Its HTTP modules are unstable upstream, and behavior can change across
minor versions within the declared peer range.

Remove the library with:

```sh
npm uninstall viell-effect-schema-http
```

Remove `effect` only if the project no longer uses it elsewhere.

### A newly published version is unavailable

Package managers can delay installing recent releases. For example, Yarn may report that a version
is "quarantined" under its [minimum release
age](https://yarnpkg.com/configuration/yarnrc#npmMinimalAgeGate) policy. Wait until the version
meets your project's policy, then retry the install command.

## Install a GitHub release tarball

The [GitHub release](https://github.com/viell-dev/slop-effect-schema-http/releases/tag/0.22.0)
offers the same package bytes as npm. This is an alternative to registry installation.

Download both
[`viell-effect-schema-http-0.22.0.tgz`](https://github.com/viell-dev/slop-effect-schema-http/releases/download/0.22.0/viell-effect-schema-http-0.22.0.tgz)
and
[`SHA256SUMS`](https://github.com/viell-dev/slop-effect-schema-http/releases/download/0.22.0/SHA256SUMS)
into one directory. Open a terminal in that directory and compare the downloaded tarball with its
listed checksum.

### PowerShell

```powershell
$archive = "viell-effect-schema-http-0.22.0.tgz"
$entries = @(Get-Content -LiteralPath "./SHA256SUMS" |
    Where-Object { $_.EndsWith("  $archive") })
if ($entries.Count -ne 1) { throw "Expected one checksum entry for $archive" }
$expected = ($entries[0] -split "\s+")[0]
$actual = (Get-FileHash -LiteralPath "./$archive" -Algorithm SHA256).Hash
if ($expected -notmatch "^[0-9a-f]{64}$" -or $actual -ne $expected) {
    throw "Checksum mismatch for $archive"
}
"${archive}: OK"
```

### Linux

```sh
test -f ./viell-effect-schema-http-0.22.0.tgz &&
  sha256sum --check --strict --ignore-missing SHA256SUMS
```

This checks the listed files present in the directory; `--ignore-missing` permits other release
assets to be absent. With just the two downloads above, success prints:

```text
viell-effect-schema-http-0.22.0.tgz: OK
```

Both versions compare the calculated SHA-256 with the release's recorded value. A missing checksum,
missing tarball or mismatch is a failed check. Download the matching pair again before proceeding.

### Install the verified file

After the comparison succeeds, run this from your application directory, adjusting the path if the
downloaded archive is elsewhere:

```sh
npm install ./viell-effect-schema-http-0.22.0.tgz
```

## Compatibility policy

The supported API covers finite-body HTTP contracts, ESM, Node 24 or 26 on Windows/Linux and
Chromium Fetch with Effect 4. [Limits and recovery](./limits.md#compatibility-and-scope) separates
application requirements from tested configurations. While the package remains `0.x`, compatible
fixes raise the patch number and incompatible changes raise the minor number: `0.22.0` becomes
`0.22.1` for a compatible fix or `0.23.0` for an incompatible change. After `1.0`, an incompatible
public API change would require a major bump under [Semantic
Versioning](https://semver.org/spec/v2.0.0.html). A breaking change comes with migration guidance in
its release article.

## Which version the documentation describes

The public site describes the newest stable installable release, or the newest candidate before the
first stable release. Navigation shows that version. Documentation on `main` can describe work
awaiting release; it does not automatically replace the public site.

Release articles explain changes that affect applications. The [detailed changelog](./changelog.md)
also records maintenance work. For contribution and release procedures, see [Development and
source](./development.md).
