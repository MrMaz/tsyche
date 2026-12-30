# Changelog

## 0.1.0-alpha.7

- **`documents`.** Checks that a document, such as an agent skill, deals with every settled
  claim it should. The document declares in HTML comments which claims it explains, which it
  omits and why, and the decision it was last reviewed at. A claim that is neither explained nor
  omitted fails, and so does one whose text or `enforced` changed since that review. The
  config's new `documents` lists the documents and their claims. An earlier release refuses a
  config.json that has it.
- `mentions` no longer reads the decision named in a `reviewed` comment as a claim.
- **A filtered export says that it is partial.** With `--claims`, the body of `index.md` gives
  the number of claims left out, and a new index no longer says that it holds what the project
  has decided. With `--no-subjects`, the body says that subjects were left out. An existing
  index keeps its frontmatter, the old `description` included. A format gets the same
  facts in `view.narrowed`.
- **API.** `checkDocument`, `declarationsIn` and the type `ExportedView`.
- **Docs.** A change to the format that makes existing valid records fail now bumps
  `assuranceLedger`.

## 0.1.0-alpha.6

- **`export --claims id:<regex>`.** Exports only the claims whose id matches, in the index
  too. A `dependsOn` that names a claim outside the export is marked `(not in this export)`,
  and `export` prints which those are. A filter that matches nothing is refused.
- **`export --no-subjects`.** Leaves out the claims' subjects, for a package that ships its
  claims but not its source. Both options work with every format, those in a config included.
- **Breaking: `export` deletes the files an earlier export wrote and this one doesn't**, so a
  narrower export leaves nothing stale. Before, they stayed. It still never touches a file it
  didn't write. A format from a config that returns fewer files than last time now has the
  others deleted. `writeExport` includes them in the paths it returns.
- **`mentions`.** Checks that the claim ids named in Markdown files are settled claims, and
  prints the file and line of each that isn't. The config's new `mentions.pattern` says what
  an id looks like. An earlier release refuses a `config.json` that has it.
- **API.** `exportView`, `leftOutDependencies`, `withoutExports`, `checkMentions`,
  `mentionsIn` and `mentionPatternProblem`.

## 0.1.0-alpha.5

- **Fix: `evidence` no longer prints `PASS` when it exits 1.** The first line and `pass` in
  `--json` now agree with the exit code. A ledger that isn't valid, a failing command and a
  missing or stale report are listed in a new field, `problems`. A passing result is
  unchanged. `checkEvidence` also fails when the view it is given has failures.
- **Breaking: `evidence` fails when the checker lacks a module the ledger requires**, as
  `check` does. Before, it passed, with that module's subjects under `notChecked`.
- `check` lists the records that don't validate against the schema, and only counts the
  problems after the first of them, which may follow from it.
- **Docs.** What the format version promises during alpha.

## 0.1.0-alpha.4

- **Breaking: renamed fields.** The old names are not read. A ledger that uses none of
  them needs no change. One that does can't be renamed in place, since that changes its
  records' digests: stay on 0.1.0-alpha.3, or start a new ledger.
  - The principal kind `service` is now `process`, the word Open Knowledge Format (OKF)
    uses.
  - A claim's `source` is now `mirror`, which this package already called it. It names
    where a copy of the claim's text is kept; OKF's `sources` means nearly the opposite,
    what a document was made from.
  - In the JSON of `brief` and `report`, the mirror's status is now `mirrorStatus`. In
    `report`, `mirror` now holds the locator that `source` did.
- **Breaking:** a statement's `until` is removed from the core. Expiry belongs to the
  evidence module's fields.
- **`export`.** Writes the ledger in another format. `--format okf` writes an OKF v0.3
  bundle, one document per claim. It never overwrites a file it didn't write.
- **`import`.** Lists the documents of an OKF bundle, and says which changed since they
  were imported. With `--select` it drafts a proposal from one, or with `--about` a
  change to a claim whose document was renamed. It never adds to the ledger. Each draft
  records how it was made in `ext.assurance.import`. A document last imported under another
  digest definition lists as `not-comparable`, not as changed.
- **Formats.** `config.mjs` can register more formats with `formats`.
- **`okf-provisional@0.1`.** A binding for `okf:` locators, whose mirror is an OKF
  document's `description`. `builtins: true` registers it.
- **Fix.** The package includes the licenses of the code bundled in it.
- A schema failure for a member that isn't allowed now names it.
- **Docs.** How the ledger's terms compare with OKF's.

## 0.1.0-alpha.3

- **Breaking: agents' proposals need a sponsor.** `append` refuses a proposal by an agent
  or service unless a human on the roster sponsors it with `--principal`, which records
  their approval in `approvedBy`. Notes and objections are added
  as before, and so are humans' proposals, unless the ledger requires a proof they lack. A
  proposal by `unknown` is refused. This is a rule of `append`, not an invariant: existing ledgers still pass
  `check`.
- **`reject`.** Declines one or more open proposals with a single accepted decision, with
  no draft to write.
- **Breaking: loaded ledgers are typed as unchecked.** `loadLedger` and its variants
  return an `UncheckedLedger`, whose records are `unknown` until something validates
  them. `LedgerView.records` and `CheckOutcome.change` are `unknown[]` too. The functions
  that read a ledger accept either type.
- **Fix.** `check` reports a malformed record, such as `null` or a decision whose
  `acceptedBy` isn't an array, as an invariant 1 failure. Before, it could crash.
- A ledger whose namespace or version isn't a string, which already fails, is read with
  them as text throughout, so the heads reported for it may differ.
- **Fix.** A config whose default export isn't an object is refused (exit 2), not ignored,
  and anything a config throws is reported readably.
- **API.** `sponsorStatement` and `draftRejection`. A valid `SchemaResult` carries the
  validated value, typed.
- **Docs.** Drafts are working files outside the ledger; commit them, so changes to them
  are reviewed.

## 0.1.0-alpha.2

- **Range folders.** A directory ledger may keep its record files in folders of 100
  numbers (`ledger/0000-0099/`, `ledger/0100-0199/`, …), read the same from disk and from
  git. `accept` and `append` follow the ledger's layout, and a new ledger starts with
  folders. A flat ledger still loads; moving its files into folders leaves the head
  unchanged.
- **Fix.** `evidence --exec` removes the temporary folder holding its run files, also
  when a command fails or writes no run file. Before, each run left one behind in the
  system's temporary directory.

## 0.1.0-alpha.1

First release. Alpha: it tracks the Assurance Ledger Core v0.1 draft, and both may change.

- **Checker.** `assurance-ledger check` checks a ledger against the four invariants. The
  base comes from a git revision (`--base-rev`), the merge base with a target branch
  (`--target`) or a recorded head (`--expected-head`). `--change-rev` reads the change's
  ledger from a git revision too.
- **Head, brief, mirrors.** `head` prints the ledger's head. `brief` lists the claims and
  the open proposals and objections that apply to given locators or to the changed files. Mirror status is
  reported with `--outside`.
- **Drafting.** `new decision`, `new proposal` and `new finding` write drafts. `accept`
  and `append` add them as the next numbered record file.
- **Covers and evidence.** `covers()` declares the claims a test covers. A vitest reporter
  writes each run to a file. `evidence` checks a run against the ledger: uncovered and
  failing claims, invalid covers, subjects that don't resolve and duplicate fingerprints.
  Profiles add project rules; they can't waive one.
- **Report.** `report`, or `evidence --report`, renders a markdown summary meant to be
  committed.
- **Config.** `config.json` is data only. `config.mjs` registers bindings, proof schemes
  and profiles.
- **Provisional bindings.** `files-provisional@0.1` and `ts-provisional@0.1`, registered
  only on request.
- **Schemas.** JSON Schemas for the ledger, the checker result, the brief, the run file
  and the evidence result ship in `schema/`.
- **CI gate.** A reusable GitHub workflow, `.github/workflows/assurance-gate.yml` in the
  tsyche repository.
- **API.** The same functions are exported for programmatic use, with ESM and CommonJS
  builds and types.
