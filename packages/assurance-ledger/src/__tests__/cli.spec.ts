import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { heads } from '../digest';
import { validateBrief, validateCheckerResult } from '../schema';

import {
  FIXTURES,
  decision,
  exampleHeads,
  exampleLedger,
  git,
  removeScratch,
  scratch,
  writeLedgerDir,
} from './helpers';

const CLI = join(__dirname, '..', '..', 'dist', 'cli.js');
const DIST = pathToFileURL(
  join(__dirname, '..', '..', 'dist', 'index.mjs'),
).href;
/**
 * The example sits next to fixtures/config.mjs, which registers stand-ins for ts@0.1 and files@0.1.
 */
const EXAMPLE = join(FIXTURES, 'example.ledger.json');
const STANDINS = `import { filesBinding, tsBinding } from '${DIST}';
export default { modules: [{ ...tsBinding(), id: 'ts' }, { ...filesBinding(), id: 'files' }] };
`;

function cli(args: string[], cwd?: string) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// The CLI is tested as built: a missing build fails the suite rather than skipping it.
if (!existsSync(CLI))
  throw new Error(`cli.spec: ${CLI} is not built; run pnpm build first`);

describe('assurance-ledger CLI', () => {
  let tmp: string;
  beforeAll(() => {
    tmp = scratch('cli-files');
  });
  afterAll(() => removeScratch(tmp));

  describe('check, brief and head on the example', () => {
    it('checks the example with the config next to it, printing PASS and the head', () => {
      const r = cli(['check', '--ledger', EXAMPLE]);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/^PASS/);
      expect(r.out).toContain(exampleHeads().last);
    });

    it('prints a checker result that validates against the schema with --json', () => {
      const r = cli([
        'check',
        '--ledger',
        EXAMPLE,
        '--json',
        '--outside',
        'worktree',
      ]);
      const result = JSON.parse(r.out);
      expect(validateCheckerResult(result).errors).toEqual([]);
      expect(result.inputs).toMatchObject({
        head: exampleHeads().last,
        outsideState: 'worktree',
      });
    });

    it('prints the head', () => {
      const r = cli(['head', '--ledger', EXAMPLE]);
      expect(r.code).toBe(0);
      expect(r.out.trim()).toBe(exampleHeads().last);
    });

    it('fails, exit 1, for a well-formed expected head the ledger does not have', () => {
      const r = cli([
        'check',
        '--ledger',
        EXAMPLE,
        '--expected-head',
        `sha256:${'1'.repeat(64)}`,
      ]);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(
        /^FAIL[\s\S]*invariant 1: no point in the ledger has the expected head/,
      );
      expect(
        cli([
          'check',
          '--ledger',
          EXAMPLE,
          '--expected-head',
          heads(exampleLedger())[4],
        ]).code,
      ).toBe(0);
    });

    it('builds a brief, as text or as schema-valid JSON', () => {
      const json = cli([
        'brief',
        '--ledger',
        EXAMPLE,
        '--locator',
        'ts:@tsyche/membrane#Pipeline.run',
        '--json',
      ]);
      expect(json.code).toBe(0);
      const b = JSON.parse(json.out);
      expect(validateBrief(b).errors).toEqual([]);
      expect(
        b.declined.map((d: { statement: string; tier: string }) => [
          d.statement,
          d.tier,
        ]),
      ).toEqual([
        ['s2', 'autonomous'],
        ['s3', 'autonomous'],
      ]);
      const text = cli([
        'brief',
        '--ledger',
        EXAMPLE,
        '--locator',
        'ts:@tsyche/membrane#Pipeline.run',
        '--locator',
        'file:package.json',
      ]);
      expect(text.out).toMatch(/Claims \(3\)[\s\S]*Declined \(2\)/);
    });

    it('exits 2 on usage errors', () => {
      expect(cli(['nope']).code).toBe(2);
      expect(cli(['brief', '--ledger', EXAMPLE]).code).toBe(2);
      expect(cli(['check', '--ledger', EXAMPLE, '--bogus']).code).toBe(2);
      expect(cli(['head', '--ledger', EXAMPLE, '--json']).code).toBe(2);
      expect(cli(['check', '--ledger', '/nonexistent/x']).code).toBe(2);
      expect(cli(['help']).out).toMatch(/Exit codes: 0 pass, 1/);
    });
  });

  describe('results always validate (review 4)', () => {
    it('rejects a malformed --expected-head as a usage error', () => {
      for (const h of [
        'sha256:abc',
        `SHA256:${'a'.repeat(64)}`,
        `sha256:${'A'.repeat(64)}`,
        'HEAD',
      ]) {
        const r = cli([
          'check',
          '--ledger',
          EXAMPLE,
          '--expected-head',
          h,
          '--json',
        ]);
        expect(r.code).toBe(2);
        expect(r.out).toBe('');
        expect(r.err).toMatch(/--expected-head must be sha256:/);
      }
    });

    it('exits 2 with a message, and no pseudo-result, for a ledger that cannot be loaded', () => {
      const bad = join(tmp, 'bad.json');
      writeFileSync(bad, '{');
      for (const cmd of [
        ['check', '--json'],
        ['brief', '--locator', 'x:y'],
        ['head'],
      ]) {
        const r = cli([...cmd, '--ledger', bad]);
        expect(r.code).toBe(2);
        expect(r.out).toBe('');
        expect(r.err).toMatch(/cannot load the ledger/);
      }
    });
  });

  describe('brief and head report ledger problems (reviews 5, 6)', () => {
    let dir: string;
    beforeAll(() => {
      dir = join(tmp, 'problems');
      const a = writeLedgerDir(dir, exampleLedger());
      writeFileSync(join(a, 'config.mjs'), STANDINS);
      writeFileSync(
        join(a, 'ledger', '0008-core-dup.alr.json'),
        '{"type":"statement","id":"s9","at":"2026-12-01T10:00:00Z","by":"coder","about":"c1","stance":"opposes","stance":"opposes"}',
      );
    });

    it('head prints nothing, reports the problems on stderr, and exits 1', () => {
      const r = cli(['head', '--ledger', dir]);
      expect(r.code).toBe(1);
      expect(r.out).toBe('');
      expect(r.err).toMatch(
        /invariant 1 \[s9\]: not I-JSON: \/stance duplicate member name "stance"/,
      );
    });

    it('brief still prints the brief, reports the problems on stderr, and exits 1', () => {
      const r = cli([
        'brief',
        '--ledger',
        dir,
        '--locator',
        'ts:@tsyche/membrane#Pipeline.run',
        '--json',
      ]);
      expect(r.code).toBe(1);
      expect(
        JSON.parse(r.out).claims[0].open.map(
          (o: { statement: string }) => o.statement,
        ),
      ).toEqual(['s9']);
      expect(r.err).toMatch(/duplicate member name "stance"/);
    });

    it('brief and head report schema-invalid records too', () => {
      const d2 = join(tmp, 'schema');
      const a = writeLedgerDir(d2, exampleLedger());
      writeFileSync(join(a, 'config.mjs'), STANDINS);
      writeFileSync(
        join(a, 'ledger', '0008-core-bad.alr.json'),
        '{"type":"statement","id":"s9","by":"coder","stance":"supports"}',
      );
      expect(cli(['head', '--ledger', d2]).err).toMatch(
        /\[s9\]: record 7 does not validate against the schema/,
      );
      expect(cli(['brief', '--ledger', d2, '--locator', 'x:y']).code).toBe(1);
    });

    it('check exits 1 for the same problems', () => {
      expect(cli(['check', '--ledger', dir]).code).toBe(1);
    });
  });

  describe('required modules and the brief (review 2)', () => {
    let lone: string;
    beforeAll(() => {
      mkdirSync(join(tmp, 'lone'));
      lone = join(tmp, 'lone', 'ledger.json');
      writeFileSync(lone, readFileSync(EXAMPLE));
    });

    it('brief refuses, exit 2, when a required module is missing', () => {
      const r = cli([
        'brief',
        '--ledger',
        lone,
        '--locator',
        'ts:@tsyche/membrane#Pipeline.run',
      ]);
      expect(r.code).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).toMatch(
        /requires modules that are not registered: ts@0.1, files@0.1/,
      );
    });

    it('with --allow-missing-modules, warns and reads statements as unattributed', () => {
      const r = cli([
        'brief',
        '--ledger',
        lone,
        '--locator',
        'ts:@tsyche/membrane#Pipeline.run',
        '--allow-missing-modules',
        '--json',
      ]);
      expect(r.code).toBe(0);
      expect(r.err).toMatch(
        /warning: building the brief without required modules ts@0.1, files@0.1/,
      );
      expect(
        JSON.parse(r.out).declined.map((d: { tier: string }) => d.tier),
      ).toEqual(['unattributed', 'unattributed']);
    });
  });

  describe('config (reviews 3, 8)', () => {
    it('looks for config.mjs next to a single-file ledger, not in ./.assurance', () => {
      const cwd = join(tmp, 'cwd');
      mkdirSync(join(cwd, '.assurance'), { recursive: true });
      writeFileSync(
        join(cwd, '.assurance', 'config.mjs'),
        "throw new Error('the cwd config must not be loaded');\n",
      );
      mkdirSync(join(tmp, 'elsewhere'));
      const f = join(tmp, 'elsewhere', 'l.json');
      writeFileSync(f, readFileSync(EXAMPLE));
      const r = cli(['check', '--ledger', f], cwd);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(
        /module ts@0.1: the checker lacks required module ts@0.1/,
      );
      writeFileSync(join(tmp, 'elsewhere', 'config.mjs'), STANDINS);
      expect(cli(['check', '--ledger', f], cwd).code).toBe(0);
    });

    it('--no-config skips the config', () => {
      const r = cli(['check', '--ledger', EXAMPLE, '--no-config']);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/module files@0.1/);
      expect(
        cli([
          'check',
          '--ledger',
          EXAMPLE,
          '--no-config',
          '--config',
          join(FIXTURES, 'config.mjs'),
        ]).code,
      ).toBe(2);
    });

    it('registers no built-in bindings by default; builtins: true opts in to the provisional ids', () => {
      const dir = join(tmp, 'builtins');
      const g = decision({
        id: 'g',
        sets: {
          roster: { add: [{ id: 'alice', kind: 'human' }] },
          modules: { require: ['files-provisional@0.1', 'ts-provisional@0.1'] },
        },
      });
      const a = writeLedgerDir(dir, {
        assuranceLedger: '0.1',
        namespace: 'demo',
        records: [g],
      });
      const without = cli(['check', '--ledger', a]);
      expect(without.code).toBe(1);
      expect(without.out).toMatch(
        /module files-provisional@0.1[\s\S]*module ts-provisional@0.1/,
      );
      writeFileSync(
        join(a, 'config.mjs'),
        'export default { builtins: true };\n',
      );
      expect(cli(['check', '--ledger', a]).code).toBe(0);
    });

    it.each([
      ['export default { modules: {} };', /modules must be an array/],
      [
        'export default { modules: [{ id: "x", version: "1" }] };',
        /modules\[0\]: kind must be/,
      ],
      [
        'export default { modules: [{ kind: "binding", id: "x", version: "1", schemes: ["x"] }] };',
        /a binding needs a matches function/,
      ],
      [
        'export default { modules: [{ kind: "binding", id: "x", version: "1", matches() {} }] };',
        /a binding needs a schemes array/,
      ],
      [
        'export default { modules: [{ kind: "other", id: "X", version: "1" }] };',
        /id must be a module id/,
      ],
      [
        'export default { modules: [{ kind: "other", id: "x" }] };',
        /version must be a version/,
      ],
      [
        'export default { modules: [{ kind: "proof-scheme", id: "x", version: "1" }] };',
        /needs a verify function/,
      ],
      ['export default { builtins: "yes" };', /builtins must be true or false/],
      ['throw new Error("broken config");', /cannot load: broken config/],
    ])('rejects a malformed config, exit 2: %s', (source, message) => {
      const cfg = join(tmp, `cfg-${Math.random().toString(36).slice(2)}.mjs`);
      writeFileSync(cfg, `${source}\n`);
      const r = cli(['check', '--ledger', EXAMPLE, '--config', cfg]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(message);
    });
  });

  describe('--outside (review, low)', () => {
    it('accepts worktree and an existing dir:, recording dir: as an absolute path resolved against the cwd', () => {
      mkdirSync(join(tmp, 'state'), { recursive: true });
      const r = cli(
        ['check', '--ledger', EXAMPLE, '--outside', 'dir:state', '--json'],
        tmp,
      );
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).inputs.outsideState).toBe(
        `dir:${join(tmp, 'state')}`,
      );
    });

    it.each(['somewhere', 'dir:does-not-exist', 'dir:', 'git:HEAD'])(
      'rejects %p as a usage error',
      (value) => {
        // the example, copied outside any git repository, where git:HEAD can't resolve; the
        // package itself may sit inside a checkout
        const outside = mkdtempSync(join(tmpdir(), 'cli-outside-'));
        try {
          writeFileSync(
            join(outside, 'example.ledger.json'),
            readFileSync(EXAMPLE),
          );
          writeFileSync(join(outside, 'config.mjs'), STANDINS);
          const r = cli(
            [
              'check',
              '--ledger',
              join(outside, 'example.ledger.json'),
              '--outside',
              value,
            ],
            outside,
          );
          expect(r.code).toBe(2);
          expect(r.out).toBe('');
        } finally {
          rmSync(outside, { recursive: true, force: true });
        }
      },
    );
  });

  describe('in a repository (reviews 1, 3)', () => {
    let repo: string;
    let sha: string;
    beforeAll(() => {
      repo = scratch('cli-repo');
      git(repo, 'init', '-q');
      const l = exampleLedger();
      const a = writeLedgerDir(repo, { ...l, records: l.records.slice(0, 5) });
      writeFileSync(join(a, 'config.mjs'), STANDINS);
      git(repo, 'add', '.');
      git(repo, 'commit', '-q', '-m', 'base');
      sha = git(repo, 'rev-parse', 'HEAD').trim();
      writeLedgerDir(repo, l);
    });
    afterAll(() => removeScratch(repo));

    it('checks the change against --base-rev, recording the resolved commit, not the name', () => {
      const r = cli(['check', '--base-rev', 'HEAD', '--json'], repo);
      const result = JSON.parse(r.out);
      expect(r.code).toBe(0);
      expect(result.inputs.baseHead).toBe(heads(exampleLedger())[5]);
      expect(result.inputs.head).toBe(exampleHeads().last);
      expect(result.inputs.baseRevision).toBe(`git:${sha}`);
      expect(cli(['check', '--base-rev', 'HEAD'], repo).out).toContain(
        `base      HEAD (${sha})`,
      );
    });

    it('reads the change from --change-rev, not the working tree, and refuses a revision without a ledger', () => {
      // the working tree has 7 records; HEAD has 5
      const r = cli(
        ['check', '--base-rev', 'HEAD', '--change-rev', 'HEAD', '--json'],
        repo,
      );
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).inputs.head).toBe(heads(exampleLedger())[5]);
      expect(
        cli(['check', '--base-rev', 'HEAD', '--change-rev', 'HEAD'], repo).out,
      ).toContain(`change    HEAD (${sha})`);
      const bad = cli(['check', '--change-rev', 'no-such-rev'], repo);
      expect(bad.code).toBe(2);
      expect(bad.err).toMatch(
        /--change-rev: git revision no-such-rev does not resolve to a commit/,
      );
      const empty = git(
        repo,
        'commit-tree',
        git(repo, 'hash-object', '-t', 'tree', '/dev/null').trim(),
        '-m',
        'empty',
      ).trim();
      const none = cli(['check', '--change-rev', empty], repo);
      expect(none.code).toBe(2);
      expect(none.err).toMatch(/has no ledger at \.assurance/);
    });

    it("warns about the base's own load problems, so the change that fixes them can pass, and still fails a change that keeps them", () => {
      const r = scratch('cli-base-dup');
      try {
        git(r, 'init', '-q');
        const l = {
          ...exampleLedger(),
          records: exampleLedger().records.slice(0, 5),
        };
        const names = l.records.map(
          (x, i) => `${String(i + 1).padStart(4, '0')}-core-${x.id}.alr.json`,
        );
        // two merged branches each wrote the next number: 0004 twice (the second sorts after the first)
        const dup = [
          ...names.slice(0, 4),
          `0004-zz-${l.records[4].id}.alr.json`,
        ];
        const a = writeLedgerDir(r, l, dup);
        writeFileSync(join(a, 'config.mjs'), STANDINS);
        git(r, 'add', '.');
        git(r, 'commit', '-q', '-m', 'base with a duplicate number');
        const kept = cli(['check', '--base-rev', 'HEAD'], r);
        expect(kept.code).toBe(1); // the change still has the duplicate: its own problem
        expect(kept.out).toMatch(
          /warning {3}base: record files .* have the same number/,
        );
        renameSync(join(a, 'ledger', dup[4]), join(a, 'ledger', names[4]));
        const fixed = cli(['check', '--base-rev', 'HEAD'], r);
        expect(fixed.code).toBe(0);
        expect(fixed.out).toMatch(
          /warning {3}base: record files .* have the same number; renumber one \(ledger\/0004-zz-/,
        );
      } finally {
        removeScratch(r);
      }
    });

    it('records git:<rev> outside state as git:<sha>', () => {
      const r = cli(['check', '--outside', 'git:HEAD', '--json'], repo);
      expect(JSON.parse(r.out).inputs.outsideState).toBe(`git:${sha}`);
      expect(cli(['check', '--outside', 'git:no-such-rev'], repo).code).toBe(2);
    });

    it('exits 2, never passing, for a base revision that does not resolve', () => {
      for (const rev of ['no-such-rev', 'HEAD~5', '--help']) {
        const r = cli(['check', `--base-rev=${rev}`], repo);
        expect(r.code).toBe(2);
        expect(r.out).toBe('');
        expect(r.err).toMatch(/does not resolve to a commit/);
      }
    });

    it('treats a ledger absent at a valid revision as an empty base, and says so', () => {
      const inRepo = join(repo, 'new.json');
      writeFileSync(inRepo, JSON.stringify(exampleLedger()));
      writeFileSync(join(repo, 'config.mjs'), STANDINS);
      const r = cli(['check', '--ledger', inRepo, '--base-rev', 'HEAD'], repo);
      expect(r.code).toBe(0);
      expect(r.out).toContain(
        `base      no ledger at HEAD (${sha}): 7 records, none merged yet, so nothing protects them but review`,
      );
      expect(r.out).toContain(`baseHead  ${exampleHeads().empty}`);
      expect(r.out).toMatch(/warning {3}config.mjs differs between HEAD/); // it didn't exist at HEAD
    });

    it('warns when the config differs between the base revision and the working tree', () => {
      const cfg = join(repo, '.assurance', 'config.mjs');
      expect(cli(['check', '--base-rev', 'HEAD'], repo).out).not.toMatch(
        /warning/,
      );
      writeFileSync(cfg, `${STANDINS}// changed in this branch\n`);
      try {
        const r = cli(['check', '--base-rev', 'HEAD'], repo);
        expect(r.out).toMatch(
          /warning {3}\.assurance\/config\.mjs differs between HEAD \([0-9a-f]{12}\) and the working tree; it is code from the repository/,
        );
        const j = cli(['check', '--base-rev', 'HEAD', '--json'], repo);
        expect(j.err).toMatch(/warning: \.assurance\/config\.mjs differs/);
        expect(validateCheckerResult(JSON.parse(j.out)).valid).toBe(true);
      } finally {
        writeFileSync(cfg, STANDINS);
      }
    });

    it('takes the base from --target (the merge base with the first branch that exists; the last --target counts) and lists the decisions added', () => {
      git(repo, 'branch', '-f', 'gate-target', sha);
      const r = cli(
        [
          'check',
          '--target',
          'no-such',
          '--target',
          'missing-too,gate-target',
          '--json',
        ],
        repo,
      );
      expect(r.code).toBe(0);
      const result = JSON.parse(r.out);
      expect(result.inputs.baseRevision).toBe(`git:${sha}`);
      expect(result.ext.assurance.addedDecisions).toEqual([
        {
          id: 'd4',
          title: 'Cancellation is delivered',
          acceptedBy: ['marshall'],
        },
      ]);
      expect(validateCheckerResult(result).valid).toBe(true);
      const text = cli(['check', '--target', 'gate-target'], repo).out;
      expect(text).toContain(
        `base      merge-base of HEAD and gate-target (${sha})`,
      );
      expect(text).toContain(
        'added     d4: Cancellation is delivered (accepted by marshall)',
      );
    });

    it('lets --base-rev win over --target, and refuses a --target that resolves nowhere or comes with --expected-head', () => {
      expect(
        cli(['check', '--base-rev', 'HEAD', '--target', 'no-such'], repo).code,
      ).toBe(0);
      const none = cli(['check', '--target', 'no-such,also-missing'], repo);
      expect(none.code).toBe(2);
      expect(none.err).toMatch(
        /--target: none of no-such, also-missing resolves to a commit/,
      );
      expect(
        cli(
          [
            'check',
            '--target',
            'gate-target',
            '--expected-head',
            exampleHeads().last,
          ],
          repo,
        ).code,
      ).toBe(2);
    });

    it('fails a change that rewrites the base', () => {
      const tampered = exampleLedger();
      tampered.records[1] = {
        ...tampered.records[1],
        at: '2026-11-21T09:15:00Z',
      } as (typeof tampered.records)[1];
      try {
        writeLedgerDir(repo, tampered);
        const r = cli(['check', '--base-rev', 'HEAD'], repo);
        expect(r.code).toBe(1);
        expect(r.out).toMatch(
          /invariant 1 \[s2\]: base record 1 \(s2\) was altered/,
        );
      } finally {
        writeLedgerDir(repo, exampleLedger());
      }
    });
  });
});
