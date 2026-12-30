# @tsyche/assurance-ledger

A checker, a brief builder, head computation and mirror reporting for the
**Assurance Ledger Core** (`assuranceLedger: "0.1"`).

> **Status: alpha. This package tracks the Assurance Ledger Core v0.1 draft.** The spec
> may change under it, and so may this API. The bundled bindings are provisional: they
> are registered as `files-provisional@0.1` and `ts-provisional@0.1`, never under the ids
> of the real Files and TypeScript binding modules, whose specs aren't published yet.
>
> A change to the format that makes existing valid records fail now bumps `assuranceLedger`.
> Earlier alphas replaced words without bumping it: a ledger that uses the old ones fails
> `check`, and stays on the release that wrote it or starts again. The
> [changelog](https://github.com/MrMaz/tsyche/blob/main/packages/assurance-ledger/CHANGELOG.md)
> lists each such change.
>
> The Core spec is not published yet either. `§` numbers in the schema and the TSDoc
> refer to it. This README defines what you need without it.

An Assurance Ledger records what a project decided. It is an append-only list of records
kept in the repository. **Decisions** settle **claims** and name the human who accepted
them. **Statements** are everything else said about claims: proposals, objections, notes.
[Terms](#terms) defines the vocabulary.

This package:

- checks each change to the ledger against four [invariants](#the-four-invariants)
  (`check`);
- computes the ledger's head (`head`) and reports mirror drift;
- builds the brief for a piece of work: the claims and the open proposals and objections
  that apply to given files (`brief`);
- drafts and adds records without hand-editing the ledger (`new`, `accept`, `append`,
  `reject`);
- checks tests against claims: tests declare the claims they cover, a vitest reporter
  records each run, and `evidence` checks the run against the ledger, with project rules
  plugged in as profiles;
- renders a summary meant to be committed (`report`);
- converts to and from other formats, starting with Open Knowledge Format (`export`,
  `import`), whole or only [some claims](#shipping-a-packages-claims);
- checks that the claims named in Markdown, such as an agent skill, are still settled
  (`mentions`), and that a document [deals with every claim](#documents-that-deal-with-every-claim)
  it should (`documents`).

Results validate against the JSON Schemas in `schema/`.

## What it does and doesn't guarantee

The tool prevents drift and accidental history rewrites. With the [CI gate](#ci-gate), a
change fails when it edits, removes or reorders a record already on the base branch, or
adds a decision that names no human on the roster as its acceptor.

It is not a security boundary. Someone determined to get around it can, as with skipping
commit hooks. Review of the pull request is the guarantee. The limits:

- **Acceptance is attribution, not proof.** An acceptance is a principal's id and the
  decision's digest. No proof scheme ships with this package, so whoever can write the
  file can write the acceptance.
- **Only added records' acceptances are checked.** Records already on the base are
  compared by digest; their acceptances are not checked again.
- **The sponsor rule is `append`'s, not an invariant.** `append` refuses an agent's or
  process's proposal that no human sponsors. `check` passes one added by hand, and the
  brief and report show its tier as `autonomous` or `unattributed`.
- **`self` runs the change's own code.** The `self` CI job uses the change's checker,
  config and evidence command, so the change can alter all three. It is a convenience
  check.
- **Mirror drift never fails `check`.** Mirrors are reported. `pass` depends only on the
  invariants and the required modules. Without `--outside`, every mirror is `not-checked`.

## Install

```sh
npm install @tsyche/assurance-ledger
```

Requires Node 20 or later. It installs no runtime dependencies: `ajv`, `ajv-formats`,
`canonicalize` and `yaml` are bundled into `dist/` (see `THIRD-PARTY-NOTICES.md`). Two peer dependencies are optional: `vitest` (3.2 or
later), needed only for the reporter, and `typescript` (5 or later), which the
provisional `ts` binding loads from your repository to check that a `#Symbol` subject
exists. Without it, such subjects are reported as not checked.

| Entry point                                | What                                                    |
| ------------------------------------------ | ------------------------------------------------------- |
| `@tsyche/assurance-ledger`                 | checker, brief, head, mirrors, report, drafting         |
| `@tsyche/assurance-ledger/covers`          | `covers()` for tests; no runtime dependencies           |
| `@tsyche/assurance-ledger/vitest-reporter` | the vitest reporter that writes run files               |
| `@tsyche/assurance-ledger/evidence`        | `checkEvidence`, profiles, run file reading and merging |

## Getting started

From an empty repository to a first passing `check`. There is no `init` command: you
write three small files, then `accept` adds the first record.

1. Install, and create the ledger directory.

   ```sh
   npm install --save-dev @tsyche/assurance-ledger
   mkdir -p .assurance/drafts
   ```

2. Write `.assurance/ledger.json`. The namespace is the ledger's name: lowercase letters,
   digits and `-`. It never changes.

   ```json
   { "assuranceLedger": "0.1", "namespace": "billing" }
   ```

3. Write `.assurance/config.json`. The first decision below requires the provisional
   `file:` binding, and `builtins: true` registers it. Skip this file only if your ledger
   requires no modules.

   ```json
   { "builtins": true }
   ```

4. Write the first record by hand, as a draft: `.assurance/drafts/BILLING-DEC-001.alr.json`.
   The first record is the genesis decision. It must add at least one human to the roster.
   Here it also adds an agent, requires a module and settles one claim.

   ```json
   {
     "type": "decision",
     "id": "BILLING-DEC-001",
     "at": "2026-01-15T10:00:00Z",
     "title": "Start the billing ledger",
     "sets": {
       "roster": {
         "add": [
           { "id": "alice", "kind": "human" },
           { "id": "review-bot", "kind": "agent" }
         ]
       },
       "modules": { "require": ["files-provisional@0.1"] }
     },
     "settles": [
       {
         "claim": "BILLING-INV-001",
         "content": {
           "text": "An invoice total equals the sum of its line items.",
           "consequence": 3,
           "subjects": ["file:src/billing/invoice.ts"]
         }
       }
     ]
   }
   ```

   - `at` is a date-time with an offset (`Z` or `+02:00`).
   - `consequence` is 1 to 4. `subjects` needs at least one locator unless the claim has
     `"enforced": false`.
   - A draft has no `acceptedBy`. `accept` adds it.
   - `check` doesn't look at the subject's file. `evidence` does: there, a subject that
     doesn't exist is a finding.

5. Accept it as a human on the roster, then check.

   ```sh
   npx assurance-ledger accept --draft .assurance/drafts/BILLING-DEC-001.alr.json --principal alice
   npx assurance-ledger check
   ```

   `accept` writes `.assurance/ledger/0000-0099/0001-start-the-billing-ledger.alr.json` and deletes
   the draft. `check` prints a line starting `PASS  billing: 1 records` and exits 0.

Commit `.assurance/`, including `drafts/`: a [draft](#drafts) is easy to change, and
committing it makes each change visible in review. From here on, draft records with `new` (see
[Drafting and adding records](#drafting-and-adding-records)) and check a branch against
its target with `assurance-ledger check --target origin/main`.

`new decision` cannot write `sets`. To change the roster or the required modules later,
add `sets` to a decision draft by hand before `accept`.

## Terms

| Term                        | Meaning                                                                                                                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ledger                      | `ledger.json` (version and namespace) plus an ordered list of records. Records are only ever added.                                                                                                                                                                                                                 |
| Record                      | A decision or a statement, one file each. Every record has an `id` and an `at`. Ids are never reused.                                                                                                                                                                                                               |
| Decision                    | The only record that settles claims. It can settle or withdraw claims (`settles`), answer statements (`answers`) and change the roster or the required modules (`sets`). It needs an acceptance.                                                                                                                    |
| Genesis decision            | The first record. It must add at least one human to the roster.                                                                                                                                                                                                                                                     |
| Claim                       | One commitment, written as a sentence. Its content is `text`, `consequence` and `subjects`, with optional `enforced`, `mirror`, `dependsOn` and `ext`.                                                                                                                                                              |
| Consequence                 | How bad it is if the claim doesn't hold: 1 minor, 2 contained, 3 serious, 4 severe.                                                                                                                                                                                                                                 |
| Enforced                    | `enforced: false` means decided, but not required to hold yet. Such a claim needs no subjects and no covers.                                                                                                                                                                                                        |
| Settle, supersede, withdraw | A decision settles a claim by giving its full content. Settling it again supersedes the earlier decision for that claim, and needs `supersedes` and `because`. Withdrawing removes its content.                                                                                                                     |
| Statement                   | Something a principal says: `proposes` (a claim to settle, change or withdraw), `opposes` (an objection), `supports` or `notes`. It settles nothing. It is open until a decision answers it or its author replaces it.                                                                                              |
| Principal, roster           | A principal is whoever acts: a `human`, an `agent` or a `process`, with an id. The roster is the list of principals. Only decisions change it.                                                                                                                                                                      |
| Acceptance                  | An entry in a decision's `acceptedBy`: the id of a human on the roster and the decision's digest.                                                                                                                                                                                                                   |
| Tier (authorship)           | How a statement's authorship is read: `human`; `assisted` (by an agent or process, approved by a human); `autonomous` (not approved); `unattributed` (author unknown, or lacking a proof the ledger requires; this checker also reads an author not on the roster as unattributed, which invariant 4 fails anyway). |
| Locator                     | A pointer to something outside the ledger, written `<scheme>:<rest>`, such as `file:src/billing/invoice.ts`.                                                                                                                                                                                                        |
| Subject                     | A locator in a claim's `subjects`: what the claim constrains.                                                                                                                                                                                                                                                       |
| Module                      | Something the ledger requires as `id@version`, in a decision's `sets.modules.require`. The [config](#config-file) registers its implementation.                                                                                                                                                                     |
| Binding                     | A module that gives a locator scheme its meaning: when two locators match, whether a target exists, how a mirror is read.                                                                                                                                                                                           |
| Proof scheme                | A module that verifies a proof, such as a signature, on an acceptance or a statement. None ships with this package.                                                                                                                                                                                                 |
| Mirror, outside state       | A claim's `mirror` names where a copy of its text is kept outside the ledger. `--outside` names the state it is read from. Its status is `matches`, `drifted`, `missing` or `not-checked`.                                                                                                                          |
| Head                        | A SHA-256 digest chained over the ledger's records up to a point, starting from the digest of `[assuranceLedger, namespace]`. `head` prints the one after the last record.                                                                                                                                          |
| Base, change                | The base is the ledger before a change, usually the target branch's. The change is the records added after it.                                                                                                                                                                                                      |
| Brief                       | For some locators: the claims whose subjects match, their open proposals and objections, and matching declined proposals. What to read before working on those files.                                                                                                                                               |
| Cover                       | A test's declaration that it covers a claim, or an open proposal, by id.                                                                                                                                                                                                                                            |
| I-JSON                      | Strict JSON (RFC 7493): no duplicate member names, no unpaired surrogates, numbers within double range.                                                                                                                                                                                                             |

## How this relates to OKF

[Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md)
(OKF) describes what is known, in Markdown documents that people and agents keep
rewriting. An Assurance Ledger records what was decided and who accepted it, and `check`
fails when a merged record changes. They work side by side: see
[Other formats](#other-formats-export-and-import).

The two use the same word where they mean the same thing. Where they don't, this is how
the terms compare (OKF v0.3):

| Here               | In OKF                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Principal          | An actor. A principal is also on the roster: `alice`, a `human`, is the actor `human:alice`.                                                                                                                        |
| `human`, `process` | The same meaning as the actor schemes `human:` and `process:`.                                                                                                                                                      |
| Acceptance         | More than `verified`, which says someone checked content against its sources: an acceptance commits the project to a decision's exact content. `export` writes one as `verified`; `import` never reads one from it. |
| Tier               | Not a trust tier. A tier here says who stands behind a statement; OKF's says who checked a document.                                                                                                                |
| Mirror             | Not `sources`. A mirror is a copy of the claim's text; `sources` are what a document was made from.                                                                                                                 |
| Withdrawn          | Closest to `status: deprecated`.                                                                                                                                                                                    |
| `supersedes`       | Runs the other way from `superseded_by`: a new decision names the older one, and the claim keeps its id.                                                                                                            |
| Draft              | Not `status: draft`. A draft here is a working file outside the ledger.                                                                                                                                             |
| Evidence           | Not attestation. Evidence is a test run that covers claims; an attestation checks how one value was computed.                                                                                                       |

## The four invariants

`check` prints each failure as `invariant <n> [<record id>]: <reason>`.

| #   | What must hold                                                                                                                                                                                                                                                                                                                                         | How to fix                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Form and history.** Every file loads, is I-JSON and validates against the schema. Ids are unique. `sets` is consistent (no principal id reused, nothing removed that isn't there). Every base record is still present, unchanged and in order, with new records after it. The namespace and version don't change.                                    | Restore the base's records exactly as they are on the base, and number your new files after its last one. For a form failure, fix the file the message names. |
| 2   | **Acceptance.** The first record is a decision that adds a human to the roster. Every decision the change adds has at least one acceptance; each names a human on the roster at that point and carries the decision's digest. The roster always keeps a human.                                                                                         | Don't edit a decision after accepting it. Move it back to `drafts/`, remove `acceptedBy`, and run `accept` again as a human on the roster.                    |
| 3   | **Supersede and withdraw.** A decision settles a claim at most once. Settling a claim again names its latest settling decision in `supersedes`. A new claim names none. Only a settled claim can be withdrawn, and not while it is already withdrawn.                                                                                                  | Draft with `new decision`, which fills `supersedes`. If another change settled the claim first, update your branch and draft again.                           |
| 4   | **References resolve.** Each id a record names exists earlier in the ledger and is the right kind: `by`, `via` and approvers are on the roster; `about` names a claim; `dependsOn` names claims that are not withdrawn and form no cycle; `replaces` and `answers` name open statements; an accepted proposal names a claim the same decision settles. | Correct the id, or add what it names first: a principal through a decision's `sets`, a claim through a decision.                                              |

A fifth kind of failure is not an invariant: `module <id@version>: the checker lacks
required module …`. Register the module in the [config](#config-file).

## This package's `ext` fields

A record's `ext` holds fields beyond the core, keyed by who defines them, much as
`package.json` holds tool settings under each tool's key. This package writes its own
under `ext.assurance`. They aren't part of the core, and another checker keeps them as
it finds them:

| Field                              | Where                                                             | What it's for                                                                                                                                                                                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fingerprint`                      | a note or objection, set by `new finding --fingerprint`           | The same finding raised twice shares it; `evidence` reports two open statements with one fingerprint (`duplicate-fingerprint`).                                                                                                                                                                     |
| `import`                           | a proposal drafted by `import`                                    | How it was made: the `format` and its version, the `digestVersion` that `origin.digest` follows, and the document's git `blob`, so that `git cat-file -p <blob>` shows what it said, if that version was committed. `blob` is left out when git can't compute it, such as when git isn't installed. |
| `addedDecisions`                   | `check --json` output, when there is a base                       | The decisions the change adds.                                                                                                                                                                                                                                                                      |
| `firstDecision`, `firstDecisionAt` | a claim in `brief` output, when a later decision settles it again | The decision that first settled the claim, and when.                                                                                                                                                                                                                                                |

## CLI

```sh
assurance-ledger check [--ledger <dir|file>] [--base-rev <rev> | --target <branch>[,<branch>...] | --expected-head <head>]
                       [--change-rev <rev>] [--outside <state>] [--config <file> | --no-config] [--json]
assurance-ledger brief (--locator <loc> ... | --changed [--base <rev>]) [--ledger <dir|file>]
                       [--outside <state>] [--config <file> | --no-config]
                       [--allow-missing-modules] [--json]
assurance-ledger head  [--ledger <dir|file>]
assurance-ledger evidence (--run <file> ... | --exec <command> ...) [--ledger <dir|file>]
                       [--report <file> [--update] [--group-by <path|id:regex>]]
                       [--profile <module> ...] [--config <file> | --no-config] [--json]
assurance-ledger report [--ledger <dir|file>] [--run <file> ...] [--outside <state>]
                       [--group-by <path|id:regex>] [--format md|json] [--config <file> | --no-config]
assurance-ledger new decision --id <ID> --title <text> [--at <date-time>]
                       [--settle <CLAIM>=<content.json>|proposal:<ID>]... [--withdraw <CLAIM>]... [--because <text>]
                       [--answer <STATEMENT>=accepted[:<reason>]|declined[:<reason>]]... [--ledger <dir>]
assurance-ledger new proposal --id <ID> --by <principal> [--about <CLAIM>] --content <content.json>
                       --reason <text> [--at <date-time>] [--ledger <dir>]
assurance-ledger new finding --id <ID> --by <principal> --stance notes|opposes [--about <CLAIM>]
                       --content <text> [--fingerprint <fp>] [--at <date-time>] [--ledger <dir>]
assurance-ledger accept --draft <file> --principal <human id> [--ledger <dir>] [--config <file> | --no-config]
assurance-ledger append --draft <file> [--principal <human id>] [--ledger <dir>] [--config <file> | --no-config]
assurance-ledger reject --id <ID> --statement <PROPOSAL>... --principal <human id> --reason <text>
                       [--title <text>] [--at <date-time>] [--ledger <dir>] [--config <file> | --no-config]
assurance-ledger export --format <id> --out <dir> [--claims id:<regex>] [--no-subjects]
                       [--ledger <dir|file>] [--config <file> | --no-config]
assurance-ledger mentions --in <file|dir>... [--ledger <dir|file>] [--config <file>]
assurance-ledger documents [--ledger <dir|file>] [--config <file>]
assurance-ledger import --format <id> --from <dir> [--name <name>] [--ledger <dir>]
                       [--config <file> | --no-config] [--json]
assurance-ledger import --format <id> --from <dir> --select <ID>=<item> --by <principal> [--about <CLAIM>]
                       [--consequence <1-4>] [--subject <loc>]... [--mirror] [--reason <text>] [--at <date-time>]
                       [--name <name>] [--ledger <dir>] [--config <file> | --no-config]
```

- `--ledger` takes a ledger directory (`.assurance`, or a directory that contains one) or
  a single-file ledger. The default is `./.assurance`. `new`, `accept`, `append`,
  `reject` and `import` need a directory.
- `--base-rev` loads the base from a git revision, using read-only git commands.
  - A revision that doesn't resolve to a commit is an error (exit 2), never an empty base.
  - If the ledger doesn't exist at a valid revision, the base is empty: the summary says
    how many records the ledger has, none merged yet, so nothing protects them but review.
  - The resolved commit is recorded as `inputs.baseRevision` (`git:<sha>`).
- `--target <branch>[,<branch>...]` takes the base from the merge base of `HEAD` and the
  first branch that resolves, the usual base for a pull request (`--target
origin/main,main`).
  - None resolving, or no merge base, is an error (exit 2).
  - `--base-rev` wins over it. Given more than once, the last `--target` counts, so a
    command line can override a script's.
- `--change-rev <rev>` reads the change's ledger from a git revision instead of the
  working tree. It works with or without a base.
  - The config still comes from the working tree, and the ledger path must exist there.
  - Only regular files count. A symlink or submodule in `ledger/`, or a folder that
    isn't a range folder, is an invariant 1 failure. A symlinked `ledger.json` cannot load (exit 2). The same holds
    for a base read with `--base-rev` or `--target`.
  - A revision that doesn't resolve, or has no ledger at that path, is an error (exit 2).
  - The summary shows it as `change <rev> (<sha>)`.
- With `--base-rev` or `--target` (not `--expected-head`), the summary lists each decision the change adds (`added <id>: <title>
(accepted by …)`), and `--json` puts them in `ext.assurance.addedDecisions`. The
  result's own fields are the spec's, so this goes in `ext`.
- `--expected-head` takes a head recorded outside the ledger, for example in CI or on a
  release. It must be `sha256:` followed by 64 lowercase hex digits. The base is the
  point with that head; if no point has it, invariant 1 fails.
- With none of `--base-rev`, `--target` and `--expected-head`, the whole ledger is checked as one change from empty.
- `--outside` is the outside state mirrors are read from. It must be one of:
  - `worktree`;
  - `dir:<existing directory>`, resolved against the current directory and recorded as
    an absolute path;
  - `git:<revision>`, recorded as `git:<sha>`.
- `brief` refuses (exit 2) when the ledger requires a module that isn't registered.
  With `--allow-missing-modules` it warns, matches only equal locators for the uncovered
  schemes, and reads every statement as `unattributed` unless a proof verifies.
- `brief` and `head` validate the ledger first: loader problems, I-JSON and the schema.
  They print any problems to stderr and exit 1. `brief` still prints the brief;
  `head` prints nothing.

| Exit code | `check`, `evidence`, `mentions`, `documents` | `brief`, `head`, `report`                    | `new`, `accept`, `append`, `reject`, `export`, `import` |
| --------- | -------------------------------------------- | -------------------------------------------- | ------------------------------------------------------- |
| 0         | passes                                       | done, no ledger problems                     | done                                                    |
| 1         | fails                                        | the ledger has problems (reported on stderr) | refused (stderr says why)                               |
| 2         | usage, load, configuration or internal error | same                                         | same                                                    |

Directory layout: each record is one file, `<n>-<slug>.alr.json`, kept in range folders of
100 numbers: `ledger/0000-0099/`, `ledger/0100-0199/`, and so on. Only the number orders
records; the slug and the folder carry no meaning. These are invariant 1 failures:

- two files with the same number, in any folders;
- a record in a folder whose range doesn't hold its number (it still loads; the message
  names the right folder);
- a folder that isn't a range folder, and any other file (dotfiles such as `.gitkeep`
  excepted).

```
.assurance/
  ledger.json                          {"assuranceLedger":"0.1","namespace":"billing"}
  config.json                          optional: data-only config (or config.mjs, not both)
  ledger/
    0000-0099/
      0001-start-the-billing-ledger.alr.json
      0002-round-half-even.alr.json
    0100-0199/
      0100-…
  drafts/                              optional: drafts from `new`; commit it, the loader ignores it
```

A ledger may instead keep every record file directly in `ledger/` (a flat ledger), but not
both ways at once. `accept`, `append` and `reject` follow the layout the ledger has, and a ledger
with no records starts with range folders. To move a flat ledger into folders, move each
file into the folder of its number (`git mv`) and commit that alone. The head doesn't
change, because it is computed over the records, not their paths.

### Config file

A ledger requires a module in a decision (`sets.modules.require`, for example
`["files-provisional@0.1"]`). The config registers the implementation.

`check`, `brief`, `evidence`, `report`, `accept`, `append`, `reject`, `export`, `import`, `mentions` and `documents` load `config.json`
from the ledger directory (or next to a single-file ledger), else `config.mjs`. `--config <file>`
names another file, and `--no-config` loads none. `head` and `new` use no config and
reject both flags; `mentions` and `documents` need one, and reject `--no-config`. Having both files is an error (exit 2) for every command, whatever
flags are given. With `--change-rev`, the config still comes from the working tree.

**`config.json` is data, never executed.** Prefer it when it is enough:

```json
{ "builtins": true, "evidence": { "resolveSubjects": true } }
```

- `builtins: true` registers the provisional bindings.
- `evidence.resolveSubjects` (default `true`) turns the subject check off when `false`;
  see [Evidence](#evidence).
- `mentions.pattern` is a regex for claim ids, used by `mentions`; see
  [Shipping a package's claims](#shipping-a-packages-claims).
- `documents` lists documents and the claims each must deal with, used by `documents`; see
  [Documents that deal with every claim](#documents-that-deal-with-every-claim).
- Anything else except `$comment` is refused, including `modules`, `profiles` and `formats`, which need code.

**`config.mjs`** is an ES module that exports `modules` (and optionally `profiles`, see
[Profiles](#profiles), `formats`, see [Adding a format](#adding-a-format), `builtins`,
`evidence`, `mentions` and `documents`). If a ledger requires a module that
isn't registered, the check fails with a `module` failure. Each module needs `kind`,
`id` and `version`; a binding also needs `schemes` and `matches`, and a proof scheme
needs `verify`. A malformed config exits 2.

> **A `config.mjs` is code from the repository.** Running `check` executes it, and a pull
> request can change it, including to weaken what checks that same pull request. With
> `--base-rev`, `check` warns when the config differs between the base revision and the
> working tree. In CI, consider `--config` pointing at a trusted copy. `--no-config` only
> suits a ledger that requires no modules; otherwise `check` fails with a `module`
> failure. A `config.json` is not code and is safe to load.

No bindings are registered by default. The provisional ones register only with
`builtins: true`, or when a `config.mjs` lists `filesBinding()`, `tsBinding()` or `okfBinding()` in `modules`, and only
under the ids `files-provisional@0.1`, `ts-provisional@0.1` and `okf-provisional@0.1`.

```js
// .assurance/config.mjs
import { readFile } from 'node:fs/promises';

/** A binding for doc:<path>#<heading> locators whose mirrors live in markdown files. */
const docs = {
  kind: 'binding',
  id: 'docs',
  version: '0.1', // matched exactly against modules.require "docs@0.1"
  schemes: ['doc'],
  matches: (a, b) => a.split('#')[0] === b.split('#')[0],
  async readMirror(locator, outsideState) {
    if (outsideState !== 'worktree') return undefined; // can't read: not-checked
    const [path, heading] = locator.slice(4).split('#');
    const text = await readFile(path, 'utf8').catch(() => null);
    if (text === null) return null; // target missing
    const m = new RegExp(`^#+ ${heading}\\n+([^\\n]+)`, 'm').exec(text);
    return m ? m[1] : null;
  },
  compare: (mirror, claim) => mirror.trim() === claim.trim(), // must be deterministic
};

export default { modules: [docs] }; // add builtins: true for the provisional bindings
```

A binding may also implement `locatorsForPath(path)`, mapping a repository-relative path
to locators for `brief --changed`. The provisional bindings do: `files-provisional` maps a
path to `file:<path>`; `ts-provisional` maps a TS/JS source file to `ts:<path>`, and any
file in a package to `ts:<package dir>` (nearest directory with a `package.json`, unless
it is the root) and `ts:<package name>`; `okf-provisional` maps a `.md` file to
`okf:<path>`.

A binding may implement `resolves(locator)` too: whether the target exists in the
working tree, returning `{ status: 'resolves' }`, `{ status: 'unresolved', reason }` or
`{ status: 'not-checked', reason }`. The evidence check uses it.

- `files-provisional`, `okf-provisional`: the file or directory exists. A `#fragment` is not checked.
- `ts-provisional`: `ts:<path>` is a file or directory under the root, or
  `ts:<package name>` is a package there.
  - Packages are found from `package.json` files up to four directories below the root,
    skipping `node_modules`, `dist`, `coverage` and dot-directories. A deeper package is
    `unresolved`, not `not-checked`: name it by path instead.
  - `#Name` on a file is a top-level declaration: class, interface, function, type,
    enum, namespace or variable.
  - `#Name.member` is a class or interface member, one level deep. A deeper path is not
    checked.
  - It reads the file with the repository's own TypeScript.

A proof scheme has the shape
`{ kind: 'proof-scheme', id, version, verify(digest, proof, identity) }`. A module the
checker only needs to know is present, such as a vocabulary, is
`{ kind: 'other', id, version }`.

The checker needs every module required at any point in the ledger, not only the ones
required at the end. If a required module isn't registered, statements are read as
`unattributed` unless a proof verifies, because the missing module might be a proof
scheme. That keeps tiers the same whichever modules a given checker holds.

## Covers: tests declare what they cover

```ts
import { covers } from '@tsyche/assurance-ledger/covers';

it(
  'totals the line items',
  covers('BILLING-INV-001', async () => {
    /* … */
  }),
);
test.for([1, 2])(
  'rounds case %i',
  covers(['BILLING-INV-002', 'BILLING-FEAT-001'], async (n) => {
    /* … */
  }),
);
covers('BILLING-INV-003', 'refuses a negative quantity', async () => {
  /* … */
}); // defines the test (global test)
```

`covers(ids, fn)` wraps a test function; `covers(ids, name, fn)` also defines the test
with the runner's global `test` (in vitest, set `globals: true`, or pass your own with
`createCovers({ test })`). Ids (one or an array) must be ledger ids (letters, digits,
`.`, `_` and `-`); a malformed or
repeated id throws when the test is defined. Before the body runs, the ids are recorded
on the test's meta (`task.meta.covers`), so a failing test still reports them and a
skipped one reports none. With arguments but no test context (`it.each`), it throws
rather than lose the covers: use `test.for`. With no arguments (jest) the body runs and
nothing is recorded. `createCovers({ validate })` adds a project rule for ids.

`covers()` works with vitest fixtures (`test.extend`), in `test.for` too: destructure
them in the test function as usual.

### The vitest reporter

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    reporters: [
      'default',
      [
        '@tsyche/assurance-ledger/vitest-reporter',
        { outputFile: '.assurance/runs/unit.json' },
      ],
    ],
  },
});
```

It writes a run file (`schema/covers-run.schema.json`):

```json
{
  "runId": "…",
  "time": "2026-12-11T18:00:00.000Z",
  "cases": [
    {
      "file": "src/billing/invoice.spec.ts",
      "name": "Invoice > total > totals the line items",
      "covers": ["BILLING-INV-001"],
      "outcome": "passed"
    }
  ]
}
```

Options: `outputFile` (or `ASSURANCE_COVERS_FILE`; default `assurance-covers.json`),
`runId` (or `ASSURANCE_RUN_ID`; default a random UUID) and `root`. A case also carries
`project` when vitest names one. For shards, or unit and e2e runs written to separate
files, give every part the same `ASSURANCE_RUN_ID` and pass every file to `--run`: they
are merged deterministically, and files from different runs are refused.

Run files are build artefacts. Don't commit them: add `.assurance/runs/` to `.gitignore`.

An option wins over its environment variable. `evidence --exec` sets
`ASSURANCE_COVERS_FILE` and `ASSURANCE_RUN_ID` itself, so with `--exec` don't set
`outputFile` or `runId` in the reporter's options. With `outputFile` the command writes
somewhere else, and `evidence` exits 2 saying it wrote no run. With `runId`, parts whose
ids differ are refused as different runs (exit 2). Set the options for `--run`; pass
only `--reporter` flags for `--exec`, as below.

## Evidence

Run the tests and check them in one command: each `--exec` runs through `sh -c` with
`ASSURANCE_RUN_ID` (shared) and `ASSURANCE_COVERS_FILE` (its own, in a temp directory)
set, so the command registers the reporter and nothing else is configured:

```sh
assurance-ledger evidence \
  --exec 'vitest run --reporter=default --reporter=@tsyche/assurance-ledger/vitest-reporter' \
  --exec 'vitest run --config vitest.config-e2e.ts --reporter=default --reporter=@tsyche/assurance-ledger/vitest-reporter' \
  --report .assurance/REPORT.md --group-by 'id:^([^-]+)'
```

- `--exec` needs `sh` on the `PATH`, so it doesn't run in a plain Windows shell.
- Every command must write its run file; one that doesn't is an error (exit 2).
- A failing command fails the check (exit 1), after the evidence is printed.
- The commands' own output goes to stderr, so `--json` stays clean.
- With `--report`, the report is rendered from the ledger and this run and compared with
  the file: a missing or stale one fails. Line endings don't count: CRLF equals LF.
- `--update` writes the report instead, also after failing tests, where it shows the
  failing covers.
- Or check run files written earlier with `--run` (all parts of one run).

The rules:

- each settled claim with `enforced` not false needs at least one passing cover and no
  failing one; otherwise it is reported `uncovered` or `failing`;
- open proposals need nothing unless a profile says so; without covers they, and claims
  that aren't enforced, are listed as `untested`;
- a cover naming anything but a settled claim or an open proposal (a withdrawn claim, an
  answered or replaced proposal, a decision, an unknown id) is an `invalid-cover`. A test
  can cover an open proposal by its own id;
- skipped cases give no result; only the run given counts.

Two checks this package adds:

- **Subjects resolve.** Every subject of a settled, enforced claim must resolve through
  the binding for its scheme (`resolves`, above); one that doesn't is an
  `unresolved-subject`.
  - What no binding can check is listed in `notChecked` (and as `not checked` in the
    text). It is never passed silently.
  - A claim that isn't enforced isn't checked: it may describe code not written yet.
  - `evidence.resolveSubjects: false` in the config turns this off.
- **Duplicate fingerprints.** An open note or objection whose `ext.assurance.fingerprint`
  equals an earlier open one's is a `duplicate-fingerprint`. Answered or replaced ones are
  history.

`--json` prints a result that validates against `schema/evidence-result.schema.json`:
`{ pass, inputs: { head, runId, time, cases, profiles }, subjects: [...], findings: [...], problems?, notChecked? }`.

- `pass` is true exactly when the command exits 0: there are no findings and no problems.
- `problems` lists what fails that isn't a finding, each with a `kind` and a `reason`. It is
  left out when there are none.
  - `ledger`: the ledger isn't valid, or requires a `module` the checker lacks. It may name
    the `invariant` and the `record`.
  - `command`: an `--exec` command failed.
  - `report`: the `--report` file is missing or out of date.
- Exit 0 passes, 1 fails, 2 is a usage, load or internal error.

```ts
import {
  builtinModules,
  loadLedger,
  readLedger,
} from '@tsyche/assurance-ledger';
import {
  checkEvidence,
  loadCoversRuns,
} from '@tsyche/assurance-ledger/evidence';

const modules = builtinModules(); // or your own bindings
const { ledger } = loadLedger('.assurance');
const view = await readLedger(ledger, { modules });
const result = await checkEvidence(
  view,
  loadCoversRuns(['unit.json', 'e2e.json']),
  { modules, profiles: [] },
);
```

`checkEvidence` fails when the view has failures. The view doesn't hold what was wrong with
the files themselves: pass
`formFailures(ledger, issues, { schema: false })`, with the `issues` from `loadLedger`, as
`problems` of kind `ledger`.

### Profiles

A profile plugs project rules in without changing the package:

```ts
interface EvidenceProfile {
  id: string;
  version: string;
  requiresCover?(subject: {
    kind: 'claim' | 'proposal';
    id;
    content;
    ext;
    about?;
    by?;
    decision?;
  }): boolean | undefined;
  check?(
    view,
    run,
    report,
  ): { reason: string; subject?: string; case?: { file; name } }[];
}
```

A profile can only add rules. `requiresCover` returns `true` to require a passing cover
where none is required by default (an open proposal, or a claim settled
`enforced: false`); `false` or `undefined` leaves the default, so a settled, enforced
claim always needs one. A proposal's `ext` is its statement's. `check` adds findings,
given the ledger as read, the run and the result so far.
A profile that throws becomes a finding, never a pass. Profiles come from the config's
`profiles: [...]` (validated like modules) and from `--profile <module>`: an ES module
whose default export is a profile or an array of profiles. A named `profiles` or
`profile` export works too. They apply after the config's.

An illustration, not a rule this package ships:

```js
// .assurance/config.mjs
const acme = {
  id: 'acme',
  version: '0.1',
  // a proposal the project labels `observed` (behaviour seen in the code, not yet decided) needs a passing cover
  requiresCover: (s) =>
    s.kind === 'proposal' && s.ext?.acme?.status === 'observed'
      ? true
      : undefined,
  // a claim the project labels SEC counts only covers from an end-to-end spec
  check(view, run) {
    return run.cases.flatMap((c) =>
      c.outcome !== 'passed' || c.file.endsWith('.e2e-spec.ts')
        ? []
        : c.covers
            .filter(
              (id) => view.claims.get(id)?.content?.ext?.acme?.kind === 'SEC',
            )
            .map((id) => ({
              subject: id,
              case: { file: c.file, name: c.name },
              reason:
                'a SEC claim counts only covers from an .e2e-spec.ts file',
            })),
    );
  },
};
export default {
  modules: [
    /* … */
  ],
  profiles: [acme],
};
```

A cover must name a settled claim or an open proposal: a test covers an open proposal by
naming the proposal's own id, and the claim's id once a decision settles it. Anything
else is an invalid cover, whatever the profiles.

## Report

```sh
assurance-ledger report --run .assurance/runs/unit.json --group-by 'id:^([^-]+)' > .assurance/REPORT.md
```

Usually it is written by `evidence --report … --update` instead, from the same run the
check used.

Markdown meant to be committed and diffed.

- Every claim, sorted by id and optionally grouped. Claims without a group come last.
  - `--group-by` takes a dot path into the claim's content (`consequence`,
    `ext.<module>.<field>`) or `id:<regex>`. The regex's first capture group, or its
    whole match, is the group; `id:^([^-]+)` groups by the id up to its first `-`.
- For each claim: status (settled or withdrawn), enforced flag, latest settling decision
  and its `at`, and the decision that first settled it when a later one superseded it.
- Then its subjects, `dependsOn`, mirror and its status (with `--outside`), text and,
  with `--run`, its covering cases and their outcomes.
- Open proposals: author, tier, `at`, `ext` labels, covers.
- Declined proposals: `at`, the declining decision and its `at`, the reason.
- Notes and objections: `at`, status, the answering decision and its `at`, fingerprint.

Each `at` is shown as recorded, never converted. The markdown has no run id, run time or
ledger head, so it changes only when the ledger or the covers do, and two changes that
each append records don't conflict on it; regenerating it is its staleness check. The
brief carries the first settling decision too, in each claim's `ext.assurance`.
`--format json` prints the same data with the head, and `decisionAt` (and
`firstDecisionAt`) for a decision's `at`.

## Drafting and adding records

Records are never edited. `new` writes a draft to `<ledger dir>/drafts/<ID>.alr.json`,
which the loader ignores; `accept` and `append` add it as the next numbered file.

### Drafts

A draft is a working file, not part of the ledger. Edit it as you like, or abandon it by
deleting it. Nothing in the ledger records that it existed, and `check`, `brief`,
`evidence` and `report` don't read it.

Commit `drafts/` with the rest of `.assurance/`, so each edit and deletion shows up in
review. The [CI gate](#ci-gate) protects only `ledger/`, so a committed draft stays
editable. A project may ignore the folder in git instead; the tool behaves the same.

The tool can't tell who runs it. If agents work in the repository, consider adding this
to their instructions:

> You may create drafts with `assurance-ledger new`. Don't edit, delete, `append` or
> `accept` an existing draft unless a person asks you to.

### Proposals

A proposal in the ledger is permanent, so add one once it is worth keeping on record.
Until then, keep it as a draft.

- **Adding one.** A proposal by an agent or process needs a human sponsor:
  `append --principal <human id>` records that human's approval in `approvedBy`, and the
  proposal reads as `assisted`. A human's own proposal needs no sponsor. Notes and
  objections don't take one. A proposal by `unknown` can't be sponsored, so `append`
  refuses it.
- **If the ledger requires a proof scheme**, a proposal needs its author's proof, and a
  sponsor's approval needs one too. `--principal` can't add a proof: put `proof` and
  `approvedBy` in the draft, and `append` it without `--principal`.
- **Rejecting one.** `reject` declines one or more open proposals, for one reason, with a
  single accepted decision. It needs no draft. The proposals stay in the ledger, and the
  brief shows them as declined, with the reason, to whoever works on those files next. To
  give different reasons, or to accept some and decline others, use `new decision` with
  `--answer`.

### Records

Every record, the genesis decision included, carries `at`: when it was made, as an RFC
3339 date-time with an offset (`2026-11-28T14:05:00-05:00` or `...Z`). A record without
one, or with a date only or no offset, fails invariant 1. `at` is informational: the
checker reads records in file order and doesn't require times to increase or forbid
future ones. It is in the record's digest, so an acceptance or approval covers it and a
later edit invalidates them. It is what the writer asserts, like a commit date; nothing
checks that it was true.

```sh
# a proposal by an agent on the roster, added to the ledger with a human sponsor
assurance-ledger new proposal --id BILLING-P-001 --by review-bot --content rounding.json --reason "seen in Invoice.total()"
assurance-ledger append --draft .assurance/drafts/BILLING-P-001.alr.json --principal alice

# a decision: new content for a settled claim, and the proposal accepted as a new claim
assurance-ledger new decision --id BILLING-DEC-002 --title "Round half even" \
  --settle BILLING-INV-001=total.json --settle BILLING-INV-002=proposal:BILLING-P-001 \
  --because "tax lines were added" --answer "BILLING-P-001=accepted:observed and agreed"
assurance-ledger accept --draft .assurance/drafts/BILLING-DEC-002.alr.json --principal alice

# two open proposals rejected by one decision
assurance-ledger reject --id BILLING-DEC-003 --statement BILLING-P-002 --statement BILLING-P-003 \
  --principal alice --reason "superseded by the tax rework"

# a note with a fingerprint
assurance-ledger new finding --id BILLING-F-001 --by review-bot --stance notes --about BILLING-INV-001 \
  --content "The doc comment is stale" --fingerprint "BILLING-INV-001|stale-doc"
assurance-ledger append --draft .assurance/drafts/BILLING-F-001.alr.json
```

A content file (`rounding.json`, `total.json`) holds one claim's content:

```json
{
  "text": "Amounts are rounded half to even, to the cent.",
  "consequence": 2,
  "subjects": ["file:src/billing/rounding.ts"]
}
```

- `--by` must be on the roster, and `--about` must name a claim in the ledger.
  `--stance opposes` requires `--about`.
- `new decision` needs something to settle, withdraw (`--withdraw <CLAIM>`) or answer. It
  cannot write `sets`: add roster or module changes to the draft by hand.

- `new` sets `at` to the current time with the local offset, to the second. `--at`
  gives another; one that isn't a date-time with an offset is a usage error (exit 2).
  Edit a draft's `at` before accepting it, never after.
- `new decision` fills `supersedes` from the ledger for a claim already settled, and
  writes `because` from `--because` or as a `TODO(assurance-ledger)` placeholder.
  `--settle <CLAIM>=proposal:<ID>` takes a proposal's content; an accepted proposal names
  the claim it became (its `about`, or the one claim settled with its exact content).
- `new finding` stores the fingerprint at `ext.assurance.fingerprint`. If an open
  statement, or a draft, already has it, it refuses (exit 1) and prints that id.
- `accept` (decisions) and `append` (statements) refuse when the ledger already fails
  its check, when the draft still has a placeholder, or when the ledger would fail with
  it. `accept` adds `acceptedBy` with the decision's digest, which covers `at`, and
  changes nothing else; `append` adds only a sponsor's `approvedBy`. `--principal` must be a human on the roster. The file is
  `ledger/<next number>-<slug>.alr.json`: the next number, padded to the widest existing
  number (at least 4 digits), then a slug of the decision's title or the statement's
  text. Then the draft is deleted. Acceptance recorded this way is attribution, not
  proof: see [What it does and doesn't guarantee](#what-it-does-and-doesnt-guarantee).

## Other formats: export and import

`export` and `import` convert between a ledger and another format. Open Knowledge Format
(`okf`, v0.3) is built in.

### Export

```sh
assurance-ledger export --format okf --out docs/decisions
```

This writes an OKF bundle: `claims/<CLAIM>.md` for each claim, and an `index.md`. The
ledger stays the source; don't edit the export by hand. The output depends only on the
ledger and what you added to `index.md`, so CI can export again and run
`git diff --exit-code`.

- The claim's text is the document's `description`. A withdrawn claim is `deprecated`.
- Each acceptance is written as a `verified` event, the nearest thing OKF has. The body
  says that it is a commitment, not evidence that the claim holds.
- `generated` names the author of the accepted proposal. It is left out when the ledger
  doesn't say who wrote the text.
- A claim with `enforced: false` is marked "Decided, not yet in force".
- What OKF has no field for goes in `x-alr-*` keys: consequence, subjects, mirror and so on.
- What you add to the frontmatter of `index.md`, such as a `license`, is kept.
- `--claims id:<regex>` exports only the claims whose id matches, and `--no-subjects` leaves
  out their subjects: see [Shipping a package's claims](#shipping-a-packages-claims).
- `export` lists the files it wrote in `.assurance-export.json`, and replaces only those. It
  deletes those that are no longer part of the export, such as after narrowing `--claims`.
  It refuses to overwrite any other file, and to export a ledger with problems. Commit
  that list with the export.

### Shipping a package's claims

An agent skill (a `SKILL.md` with a `references/` folder) can carry what a package guarantees,
refuses or defaults to. Export that package's claims into it, and check the ids that the skill
and the README name:

```sh
assurance-ledger export --format okf --claims 'id:^BILLING-' --no-subjects \
  --out skills/billing/references/claims
assurance-ledger mentions --in skills --in README.md
```

```json
{ "builtins": true, "mentions": { "pattern": "BILLING-(INV|FEAT)-\\d+" } }
```

In CI, export again, run `git diff --exit-code`, then run `mentions`. If the package lists its
`files` in `package.json`, add `skills`.

**`--claims`** takes `id:` and a regex, and narrows both `claims/` and `index.md`.

- Withdrawn claims that match are exported too, as `deprecated`.
- A `dependsOn` may name a claim that isn't exported. Its id stays, marked
  `(not in this export)`, and the command prints which claims those are.
- The body of `index.md` says that the export is partial, and how many claims were left out,
  withdrawn ones included. The `description` of a new index says that it holds selected
  claims. An existing index keeps its frontmatter, so if you narrow an earlier export, check
  its `description`, or delete `index.md` first to have it written again.
- A filter that matches nothing is refused (exit 1), and nothing changes.

**`--no-subjects`** leaves out what each claim constrains. Subjects usually name source files,
which a published package often doesn't contain. The body of `index.md` says that they were left
out. A `mirror` stays, and may name a file too.

**`mentions`** fails (exit 1) on an id that isn't a settled claim: withdrawn, mistyped, or the
id of a decision or a statement.

```
FAIL  billing: 12 mentions of 8 ids in 3 files
  skills/billing/SKILL.md:14: BILLING-INV-004 is withdrawn (by BILLING-DEC-031)
```

- `mentions.pattern` in the [config](#config-file) says what a claim id looks like. Letters and
  digits that adjoin a match count as part of the id, so `BILLING-INV-0041` is never read as
  `BILLING-INV-004`. If the ledger also has a `BILLING-INV-004.1`, that text names that claim.
- An id is always read as this ledger's, also after a `/`: another ledger's `auth/INV-004`
  reads as `INV-004`. Use a pattern that matches only this ledger's ids.
- **A mistyped id that no longer fits the pattern isn't seen**, such as `BILING-INV-004` here.
  A looser pattern, such as `[A-Z]+-(INV|FEAT)-\\d+`, catches more.
- In a directory it reads the `.md` files. It skips names that start with `.`, symbolic links,
  and files that an export wrote, since an export names withdrawn claims on purpose.
- A path that doesn't exist, no Markdown to check, or no pattern is an error (exit 2).

### Documents that deal with every claim

`mentions` can't see what a document leaves out: a skill that never mentions a refusal or an
unsafe default passes. `documents` checks that someone made a choice about each claim. List the
documents in the [config](#config-file), with the claims each must deal with:

```json
{ "documents": [{ "claims": "id:^BILLING-", "in": ["skills/billing"] }] }
```

`claims` takes `id:` and a regex. `in` names Markdown files, or directories to read them from as
`mentions` does, relative to the repository's top level. All the files of one entry are one
document.

The document declares what it deals with in HTML comments, which a rendered page doesn't show:

```md
<!-- reviewed: BILLING-DEC-031 -->

## Rounding

<!-- explains: BILLING-INV-001, BILLING-INV-002 -->

Totals round half to even, once per invoice.

<!-- omits: BILLING-INV-007, BILLING-INV-008
     Internal: an app can't act on them -->
```

- **`explains`** names the claims that the text explains. Naming an id only in the text doesn't
  explain it.
- **`omits`** names claims left out on purpose, then why. The reason goes for all of them.
- **`reviewed`** names the decision up to which the file was checked against the ledger. A file
  that explains or omits anything needs exactly one.

`assurance-ledger documents` then fails (exit 1) on:

- a settled claim that matches the filter and is neither explained nor omitted, so a new claim
  fails until someone decides. Claims with `enforced: false` count too;
- a claim whose text or `enforced` changed after the `reviewed` decision. Read the document
  again, then move the marker. A decision that changes only other fields, such as subjects,
  needs no review;
- an explained or omitted id that isn't a settled claim, a claim both explained and omitted, or an
  omission with no reason;
- a filter that matches no settled claim.

```
FAIL  billing (skills/billing): 21 explained, 162 omitted, 1 not considered
  BILLING-INV-044 is neither explained nor omitted
  skills/billing/SKILL.md:5: BILLING-INV-002 was changed by BILLING-DEC-034, after the review at BILLING-DEC-031
```

A long list of omissions can go in another file of the document, to keep it out of what an agent
loads first. A comment counts only if it starts its line, with no
indent, and isn't in a fenced code block. So one inside a list item or a sentence doesn't count.

What it can't do:

- **It can't tell whether the document explains a claim correctly**, or at all. It only shows
  that someone made a choice about each one.
- Moving `reviewed` vouches for every claim the file lists, whether or not each was read again.
- `reviewed` goes by the order of the ledger. A decision from another branch that ends up before
  the one it names counts as reviewed.

### Import

```sh
# what is there, and what changed since it was imported
assurance-ledger import --format okf --from docs/finance

# draft a proposal from one document
assurance-ledger import --format okf --from docs/finance --select BILLING-P-010=metrics/revenue --by review-bot
```

Import only ever writes a [draft](#drafts), one per command. The draft then goes the way
of any proposal: a person sponsors it, and a decision accepts or declines it.

- **A review in the other tool is not an acceptance here.** An OKF `verified` is quoted in
  the draft's reason, for whoever reviews it.
- **What the document doesn't say, you write.** The claim's text comes from its
  `description`. The consequence and subjects are placeholders, unless you pass
  `--consequence` and `--subject`; `append` refuses the draft until they are written.
- **`origin` records where it came from**: the source (`okf:docs/finance`), the document and a
  digest of what it says ([defined below](#the-okf-digest)). A new review is not a change;
  being deprecated is.
- **The source's name must stay the same from one import to the next.** It is how the
  ledger recognizes a document it has seen. By default it is the directory's path in the
  repository. For a directory outside it, or one that may move, give a `--name`, the same
  one each time. Leave out revisions, dates and version numbers: `finance`, not
  `finance@3f2a91c`.
- **If a document is renamed,** it lists as `missing` and `new`. Import it with
  `--about <CLAIM>`, or it would propose a second claim.
- **If the directory is a different one** from an earlier import but looks like the same
  place (above it, below it, or in other letter case), `import` refuses, unless you give a `--name`.
- **What a document says about itself is quoted, not checked.** Anyone who can write the
  document can write `verified`. Read a draft before you sponsor it.
- **Importing again.** The listing compares digests:

  | Status           | Meaning                                                                                                                                                                                                     |
  | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `new`            | Never imported.                                                                                                                                                                                             |
  | `unchanged`      | As it was when last imported. Importing it again is refused.                                                                                                                                                |
  | `changed`        | It says something else now. A draft from it is about the claim it became, and keeps that claim's consequence and subjects.                                                                                  |
  | `not-comparable` | Its last import's digest follows another `digestVersion`, or doesn't say which, so whether it changed can't be told. Import it again, even if its sentence is the same: later listings can then compare it. |
  | `missing`        | Imported before, and no longer there.                                                                                                                                                                       |
  | `own`            | This ledger exported it.                                                                                                                                                                                    |

  An item can be `changed` while its sentence is still the claim's, because its title or
  body changed; the listing says so, and there is nothing to draft. None of these fails
  anything: a change in someone else's document is a reason to look, not an error.

**`origin` or `mirror`?** Every import records `origin`. Add `--mirror` only when your
project owns the wording, so that the document is a copy that should keep saying what the
claim says. `check --outside worktree` then reports whether it does. That needs a decision
that requires `okf-provisional@0.1`, which compares the claim with the document's
`description`. A document that no longer has one is `missing`.

### The OKF digest

For an OKF document, `origin.digest` is SHA-256 over the RFC 8785 form of this object:

```json
{ "title": …, "description": …, "status": …, "superseded_by": …, "body": … }
```

It is written `sha256:` and 64 lowercase hex digits. The object always has all five members.

- **What is a document:** a UTF-8 file, without its byte order mark if it has one. Its first
  line is exactly `---`, and the frontmatter ends at the next line that is exactly `---`.
  It has a `type`. Any other file is skipped.
- **What has no digest:** `import` warns and skips a file whose frontmatter is not a valid
  YAML mapping, repeats a key, uses a tag outside the core schema, or has text that is not
  valid Unicode.
- **Line endings:** in the whole file, CRLF and lone CR become LF first.
- **`title`, `description`, `superseded_by`:** the frontmatter's value, read as YAML 1.2
  with the core schema.
  - Text is trimmed.
  - A number or boolean is written as JSON writes it: `1.50` is `"1.5"`.
  - One that is absent, null, empty once trimmed, a list, a mapping, or an infinite or
    not-a-number value is `null`.
- **`status`:** the same, but `"stable"` wherever the others would be `null`, as OKF reads
  it. So a document without a `status` and one with `status: stable` have the same digest.
- **`body`:** everything after the frontmatter's closing `---` line, trimmed. An empty one
  is `""`.
- **Trimmed** means without white space and line breaks at either end, as JavaScript's
  `trim()` defines them. Nothing inside the text changes, and there is no Unicode
  normalization.

This is `digestVersion` 1. If the definition ever changes, so does that number. Digests
with different numbers are never compared: such a document lists as `not-comparable`.

Every other field is left out, so `verified`, `generated`, `stale_after`, `sources` and
`tags` can change without changing the digest.

### Adding a format

A `config.mjs` can register more formats, and `--format` names them by id. A format only
converts text; the CLI reads and writes the files and makes the drafts.

```js
// .assurance/config.mjs
import { digest } from '@tsyche/assurance-ledger';

/** claims.csv: one `id,text` line per claim. */
const csv = {
  id: 'csv',
  version: '1',
  // the ledger as files; must be deterministic
  export: (view) => [
    {
      path: 'claims.csv',
      text: [...view.claims.values()]
        .map((c) => `${c.id},${c.content?.text ?? ''}\n`)
        .join(''),
    },
  ],
  // files to items; `key` must stay the same from one import to the next
  import: (files) => ({
    items: files.flatMap(({ path, text }) =>
      text
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [key, ...rest] = line.split(',');
          const claim = rest.join(',');
          return { key, path, text: claim, digest: digest(claim) };
        }),
    ),
    problems: [],
  }),
  accepts: (path) => path.endsWith('.csv'),
};

export default { formats: [csv] };
```

With `--claims` or `--no-subjects`, `view.claims` holds only what to export, so a format needs
no code for them if it writes from `view.claims`. A `dependsOn` may then name a claim that isn't
there. `view.narrowed` says what was left out, so that the export can say so. Files the last export wrote and this one doesn't return are deleted.

Either of `export` and `import` may be left out. Set `digestVersion`, a number, if you may
ever change what `digest` covers. `mirrorLocator(path)` turns on
`--mirror`. A format is an adapter (core §9), but no ledger
needs to require it, and `check` doesn't use any.

## Brief for changed files

```sh
assurance-ledger brief --changed --base origin/main
```

Takes `git diff --name-only <base>...HEAD` (with `--base`) plus the working tree's
changes (staged, unstaged and untracked), maps each path to locators with the required
bindings' `locatorsForPath`, and builds the brief. `--locator` can be added.

The brief gives each decision and statement it lists its `at`, as recorded: each claim's
settling decision (`decisionAt`), each open proposal or objection (`at`), and each
declined proposal and the decision that declined it (`at`, `decisionAt`).

## CI gate

The tsyche repository ships a reusable workflow,
`.github/workflows/assurance-gate.yml`. Call it pinned by commit SHA, so a change can't
move it. The actions it uses are pinned by SHA too. Call it from two workflows, one per
job's events:

```yaml
# assurance-gate.yml: the required check is `ledger-gate / gate`
on:
  pull_request_target: { branches: [main] }
  push: { branches: [main] }
  merge_group:
permissions:
  contents: read
jobs:
  ledger-gate:
    uses: MrMaz/tsyche/.github/workflows/assurance-gate.yml@<commit sha>
    with:
      ledger-dir: .assurance
      package-manager: pnpm # or npm
```

```yaml
# assurance-self.yml: the required check is `ledger-self / self`
on:
  pull_request: { branches: [main] }
permissions:
  contents: read
jobs:
  ledger-self:
    uses: MrMaz/tsyche/.github/workflows/assurance-gate.yml@<commit sha>
    with:
      ledger-dir: .assurance
      package-manager: pnpm
      evidence-command: pnpm assurance:evidence # empty to skip
```

Each workflow skips the other job. A check is named `<calling job> / <job>`, and GitHub
counts a skipped job as a passed check. So a single workflow on all four events would report
each check name twice on a pull request, one of them skipped, and the skipped one could pass
for a failing gate. With two workflows and distinct calling jobs, a required name is only
ever reported by its own events.

- **`gate`** (`pull_request_target`, `push`, `merge_group`) runs only the base's code.
  - It checks out the base, installs the checker from the base's lockfile without
    install scripts, and uses the base's config.
  - It fetches the change's commit and reads its ledger from git as data
    (`check --base-rev <base> --change-rev <change>`). Nothing from the change is checked
    out or executed, so the change is judged by the checker and config already on the
    base.
  - A config change takes effect in `gate` only after it is merged. Merge the config (or
    `builtins: true`) before the decision that requires the module. In one pull request,
    `gate` fails with a `module` failure.
  - When the base has no ledger yet, it passes with a notice: only review protects the
    change that adds the ledger.
  - When neither the base nor the change has a ledger at `ledger-dir`, it fails: the
    input is probably wrong.
  - Its checkout keeps the job's read-only token to fetch the change's commit, so
    private repositories work.
- **`self`** (`pull_request`) runs the change's own `check --target origin/<base>` and
  evidence command. It runs the change's code, so the change can alter it: a convenience,
  not a protection.

What the workflow needs:

- `@tsyche/assurance-ledger` as a dependency of the repository root. Both jobs run
  `node_modules/.bin/assurance-ledger` there.
- With `package-manager: pnpm`, a `packageManager` field in the root `package.json`.
- A ledger directory. A single-file ledger is not supported.
- `node-version` is the Node.js version the checker runs with (default `22.x`).

Branch protection:

- Make `ledger-gate / gate` and `ledger-self / self` required checks.
- Require branches to be up to date before merging, or use a merge queue. The gate
  compares the change with the base branch's tip. A branch behind it fails: each base
  record it lacks is reported as missing (as truncated only when the branch adds no
  records of its own). Two branches that each add the next record would both pass, then
  collide once merged: two files with one number. From then on `check` warns about the
  base and fails every change that keeps both; the fix is a change that renumbers one.
- With a merge queue, require only `ledger-gate / gate`: `self` doesn't run on
  `merge_group`. This setup has not been tried yet.
- Require review of the ledger directory and its config (CODEOWNERS).

## Programmatic API

```ts
import {
  loadLedger,
  loadLedgerAtGitRev,
  check,
  brief,
  head,
  heads,
  builtinModules,
} from '@tsyche/assurance-ledger';

const { ledger, issues } = loadLedger('.assurance'); // or a single .json file
const base = loadLedgerAtGitRev(process.cwd(), 'origin/main', '.assurance'); // null: no ledger there; throws: bad rev

const result = await check(ledger, {
  base: base?.ledger ?? [], // or: expectedHead: 'sha256:…'
  modules: [myBinding], // builtinModules(): the provisional bindings
  outsideState: 'worktree',
  issues, // loader problems become invariant 1 failures
});
// result: { pass, inputs: { baseHead, head, change, … }, failures, mirrors }

const b = await brief(ledger, ['ts:src/billing/invoice.ts#Invoice.total'], {
  modules: [myBinding],
});
// b: { locators, claims, declined, open }   (validates against $defs/brief)
// throws MissingModulesError if a required module isn't registered, unless allowMissingModules: true

head(ledger); // head after the last record
heads(ledger); // the head at every point: [empty, after record 1, …]
```

Other exports:

| Area                | Exports                                                                                                                                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lower-level reading | `checkLedger` (result plus the read view and the change), `readLedger` (the §5 state: claims, statements with tiers, roster, modules), `buildBrief`, `mirrors`, `missingModules`, `formFailures` (load, I-JSON and schema problems)     |
| Digests             | `digest`, `decisionDigest`, `statementDigest`, `jcs`                                                                                                                                                                                    |
| Strict JSON         | `parseIJson` and `parseJsonDetailed`, which reject or report duplicate member names, unpaired surrogates and numbers out of double range                                                                                                |
| Schema              | `validateRecord`, `validateCheckerResult`, `validateBrief`, `validateClaimContent`, `validateTimestamp` (a record's `at`)                                                                                                               |
| Report and drafting | `buildReport`, `renderReportMarkdown`, `draftDecision`, `draftProposal`, `draftFinding`, `draftRejection`, `sponsorStatement`, `localTimestamp`, `recordTime`, `recordFileName`, `placeholderPaths`, `changedPaths`, `locatorsForPaths` |
| Formats             | `okfFormat`, `exportView`, `leftOutDependencies`, `importStates`, `draftImport`, `similarSource`, `readTree`, `withoutExports`, `writeExport`, and the type `FormatModule`                                                              |
| Mentions            | `checkMentions`, `mentionsIn`, `mentionPatternProblem`                                                                                                                                                                                  |
| Documents           | `checkDocument`, `declarationsIn`                                                                                                                                                                                                       |

## Development

The package lives in the tsyche monorepo, which uses pnpm. From the repository root:

```sh
pnpm install
pnpm --filter @tsyche/assurance-ledger build
pnpm --filter @tsyche/assurance-ledger test        # or test:cov, with coverage
```

The CLI tests, and the end-to-end reporter test (which runs vitest), run against `dist/`,
so build before testing. The tests that check OKF exports with OKF's own validator need
Python 3 with PyYAML, and are skipped without it.

## License

BSD-3-Clause © Marshall Sorenson
