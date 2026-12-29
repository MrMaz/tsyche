import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import type { CoversRun } from '../covers-run';
import { decisionDigest, statementDigest } from '../digest';
import { validateEvidenceResult } from '../schemas-extra';

import {
  ALICE,
  AT,
  BOB,
  BOT,
  content,
  evidenceLedger,
  genesis,
  git,
  ledger,
  removeScratch,
  scratch,
  sign,
  statement,
  writeLedgerDir,
} from './helpers';

const CLI = join(__dirname, '..', '..', 'dist', 'cli.js');

function cli(args: string[], cwd?: string, env?: Record<string, string>) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/**
 * The test binding of helpers.ts, as config code; it maps changed files under pkg/ to ts:pkg#A.
 */
const BINDING = `{ kind: 'binding', id: 'test', version: '1', schemes: ['ts', 'src'],
  matches: (a, b) => a.startsWith(b + '/') || b.startsWith(a + '/'),
  locatorsForPath: (p) => (p.startsWith('pkg/') ? ['ts:pkg#A'] : []) }`;

/**
 * The README's example profile.
 */
const ACME = `export default {
  id: 'acme',
  version: '0.1',
  requiresCover: (s) => (s.kind === 'proposal' && s.ext?.acme?.status === 'observed' ? true : undefined),
  check(view, run) {
    const out = [];
    for (const c of run.cases) {
      if (c.outcome !== 'passed') continue;
      for (const id of c.covers) {
        if (view.claims.get(id)?.content?.ext?.acme?.kind === 'SEC' && !c.file.endsWith('.e2e-spec.ts')) {
          out.push({ subject: id, case: { file: c.file, name: c.name }, reason: 'a SEC claim counts only covers from an .e2e-spec.ts file' });
        }
      }
    }
    return out;
  },
};
`;

// The CLI is tested as built: a missing build fails the suite rather than skipping it.
if (!existsSync(CLI))
  throw new Error(
    `cli-evidence.spec: ${CLI} is not built; run pnpm build first`,
  );

const runFile = (cases: CoversRun['cases'], runId = 'r1'): CoversRun => ({
  runId,
  time: '2026-01-01T00:00:00.000Z',
  cases,
});
const covered: CoversRun['cases'] = [
  { file: 'a.spec.ts', name: 'one', covers: ['C-1'], outcome: 'passed' },
  { file: 'a.e2e-spec.ts', name: 'two', covers: ['C-2'], outcome: 'passed' },
  { file: 'a.spec.ts', name: 'five', covers: ['C-5'], outcome: 'passed' },
];

describe('CLI: evidence and report', () => {
  let tmp: string;
  let dir: string;
  const at = (...p: string[]) => join(tmp, ...p);
  const write = (name: string, value: unknown) => {
    writeFileSync(
      at(name),
      typeof value === 'string' ? value : JSON.stringify(value),
    );
    return at(name);
  };
  beforeAll(() => {
    tmp = scratch('cli-evidence');
    dir = writeLedgerDir(tmp, evidenceLedger());
    writeFileSync(
      join(dir, 'config.mjs'),
      `export default { modules: [${BINDING}] };\n`,
    );
    write('shard1.json', runFile(covered.slice(0, 2)));
    write(
      'shard2.json',
      runFile([
        ...covered.slice(2),
        { file: 'a.spec.ts', name: 'six', covers: ['C-6'], outcome: 'passed' },
      ]),
    );
    write('acme.mjs', ACME);
  });
  afterAll(() => removeScratch(tmp));

  describe('evidence', () => {
    it('passes (exit 0) when the merged shards cover every enforced claim', () => {
      const r = cli([
        'evidence',
        '--ledger',
        dir,
        '--run',
        at('shard1.json'),
        '--run',
        at('shard2.json'),
      ]);
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(r.out).toMatch(
        /^PASS {2}evidence for demo: 5 claims \(4 require covers\), 2 open proposals \(0 require covers\)/,
      );
      expect(r.out).toContain('untested  C-3, P-1, P-2');
    });

    it('fails (exit 1) on an uncovered claim, printing a schema-valid result with --json', () => {
      const r = cli([
        'evidence',
        '--ledger',
        dir,
        '--run',
        at('shard1.json'),
        '--json',
      ]);
      expect(r.code).toBe(1);
      const result = JSON.parse(r.out);
      expect(validateEvidenceResult(result).errors).toEqual([]);
      expect(
        result.findings.map((f: { kind: string; subject: string }) => [
          f.kind,
          f.subject,
        ]),
      ).toEqual([
        ['uncovered', 'C-5'],
        ['uncovered', 'C-6'],
      ]);
    });

    it('fails on a ledger that check refuses, whatever its covers say', () => {
      const original = evidenceLedger();
      const tampered = JSON.parse(
        JSON.stringify(original).replace('One holds.', 'One may not hold.'),
      );
      const bad = writeLedgerDir(at('tampered'), tampered);
      writeFileSync(
        join(bad, 'config.mjs'),
        `export default { modules: [${BINDING}] };\n`,
      );
      expect(cli(['check', '--ledger', bad]).out).toMatch(/^FAIL/);
      const args = ['evidence', '--ledger', bad];
      const runs = ['--run', at('shard1.json'), '--run', at('shard2.json')];

      const text = cli([...args, ...runs]);
      expect(text.code).toBe(1);
      expect(text.out).toMatch(/^FAIL {2}evidence for demo/);
      expect(text.out).toMatch(/^problems {2}ledger [1-9]/m);
      expect(text.err).toMatch(/the ledger has \d+ problem/);

      const json = cli([...args, ...runs, '--json']);
      expect(json.code).toBe(1);
      const result = JSON.parse(json.out);
      expect(validateEvidenceResult(result).errors).toEqual([]);
      expect(result).toMatchObject({ pass: false, findings: [] });
      expect(result.problems).toContainEqual(
        expect.objectContaining({
          kind: 'ledger',
          invariant: 2,
          reason: expect.stringMatching(/./),
        }),
      );
    });

    it('fails on a problem found only while loading the ledger', () => {
      const bad = writeLedgerDir(at('misnamed'), evidenceLedger());
      writeFileSync(
        join(bad, 'config.mjs'),
        `export default { modules: [${BINDING}] };\n`,
      );
      writeFileSync(join(bad, 'ledger', 'stray.alr.json'), '{}');
      const r = cli([
        'evidence',
        '--ledger',
        bad,
        '--run',
        at('shard1.json'),
        '--run',
        at('shard2.json'),
        '--json',
      ]);
      expect(r.code).toBe(1);
      expect(JSON.parse(r.out)).toMatchObject({
        pass: false,
        problems: expect.arrayContaining([
          expect.objectContaining({ kind: 'ledger', invariant: 1 }),
        ]),
      });
    });

    it('fails when the checker lacks a module the ledger requires, also with subjects left unresolved', () => {
      const bare = writeLedgerDir(at('bare'), evidenceLedger());
      const config = (text: string) =>
        writeFileSync(join(bare, 'config.mjs'), `export default ${text};\n`);
      const args = ['evidence', '--ledger', bare];
      const runs = ['--run', at('shard1.json'), '--run', at('shard2.json')];
      const problem = { kind: 'ledger', module: 'test@1' };
      config('{ evidence: { resolveSubjects: false } }');
      for (const more of [[], ['--no-config']]) {
        expect(cli(['check', '--ledger', bare, ...more]).code).toBe(1);
        const r = cli([...args, ...runs, '--json', ...more]);
        expect(r.code).toBe(1);
        expect(r.err).toMatch(/lacks required module test@1/);
        const result = JSON.parse(r.out);
        expect(validateEvidenceResult(result).errors).toEqual([]);
        expect(result.pass).toBe(false);
        expect(result.problems).toEqual([expect.objectContaining(problem)]);
      }
    });

    it('leaves problems out of a passing result', () => {
      const r = cli([
        'evidence',
        '--ledger',
        dir,
        '--run',
        at('shard1.json'),
        '--run',
        at('shard2.json'),
        '--json',
      ]);
      expect(r.code).toBe(0);
      const result = JSON.parse(r.out);
      expect(result.pass).toBe(true);
      expect(result).not.toHaveProperty('problems');
    });

    it('applies a --profile file: observed proposals need covers, SEC covers must be e2e', () => {
      write(
        'unit-sec.json',
        runFile([
          {
            file: 'u.spec.ts',
            name: 'sec in unit',
            covers: ['C-2', 'P-1'],
            outcome: 'passed',
          },
        ]),
      );
      const r = cli([
        'evidence',
        '--ledger',
        dir,
        '--run',
        at('shard1.json'),
        '--run',
        at('shard2.json'),
        '--profile',
        at('acme.mjs'),
      ]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('profiles  acme@0.1');
      expect(r.out).toContain(
        'uncovered [P-1]: proposal P-1 requires a passing cover and has none',
      );
      const sec = cli([
        'evidence',
        '--ledger',
        dir,
        '--run',
        at('unit-sec.json'),
        '--profile',
        at('acme.mjs'),
        '--json',
      ]);
      const result = JSON.parse(sec.out);
      expect(
        result.findings.filter((f: { kind: string }) => f.kind === 'profile'),
      ).toEqual([
        {
          kind: 'profile',
          profile: 'acme@0.1',
          subject: 'C-2',
          case: { file: 'u.spec.ts', name: 'sec in unit' },
          reason: 'a SEC claim counts only covers from an .e2e-spec.ts file',
        },
      ]);
    });

    it('counts a cover of an open proposal that the profile requires, in evidence and report', () => {
      const d = writeLedgerDir(
        at('entries'),
        ledger(...evidenceLedger().records.slice(0, 1), {
          type: 'statement',
          id: 'E-1.proposal',
          at: AT,
          by: 'bot',
          stance: 'proposes',
          proposal: {
            content: content('Entry one.', ['ts:pkg#E1']),
            reason: 'observed',
          },
          ext: { acme: { status: 'observed' } },
        }),
      );
      writeFileSync(
        join(d, 'config.mjs'),
        `export default { modules: [${BINDING}] };\n`,
      );
      const cases = [
        ...covered,
        {
          file: 'a.spec.ts',
          name: 'four',
          covers: ['C-4'],
          outcome: 'passed' as const,
        },
        {
          file: 'e.spec.ts',
          name: 'entry one',
          covers: ['E-1.proposal'],
          outcome: 'passed' as const,
        },
      ];
      write('entries.json', runFile(cases));
      const r = cli([
        'evidence',
        '--ledger',
        d,
        '--run',
        at('entries.json'),
        '--profile',
        at('acme.mjs'),
        '--json',
      ]);
      const result = JSON.parse(r.out);
      expect(result.findings).toEqual([]);
      expect(
        result.subjects.find((x: { id: string }) => x.id === 'E-1.proposal'),
      ).toMatchObject({ required: true, status: 'covered' });
      expect(r.code).toBe(0);
      const md = cli([
        'report',
        '--ledger',
        d,
        '--run',
        at('entries.json'),
      ]).out;
      expect(md).toContain(
        '### E-1.proposal\n\n- by: bot (autonomous) · at: 2026-01-01T00:00:00Z\n- labels: `acme.status=observed`\n- reason: observed\n- covers:\n  - e.spec.ts › entry one (passed)',
      );
      expect(
        cli(['report', '--ledger', d, '--profile', at('acme.mjs')]).code,
      ).toBe(2); // report takes no profiles
    });

    it('loads profiles from the config, validated like modules', () => {
      const cfg = write(
        'with-profile.mjs',
        `import acme from './acme.mjs';\nexport default { modules: [${BINDING}], profiles: [acme] };\n`,
      );
      const r = cli([
        'evidence',
        '--ledger',
        dir,
        '--config',
        cfg,
        '--run',
        at('shard1.json'),
        '--run',
        at('shard2.json'),
      ]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('profiles  acme@0.1');
      const bad = write(
        'bad-profile.mjs',
        `export default { modules: [${BINDING}], profiles: [{ id: 'Bad', version: '1' }] };\n`,
      );
      const b = cli([
        'evidence',
        '--ledger',
        dir,
        '--config',
        bad,
        '--run',
        at('shard1.json'),
      ]);
      expect(b.code).toBe(2);
      expect(b.err).toMatch(/profiles\[0\]: id must be a name/);
      const twice = cli([
        'evidence',
        '--ledger',
        dir,
        '--config',
        cfg,
        '--profile',
        at('acme.mjs'),
        '--run',
        at('shard1.json'),
      ]);
      expect(twice.code).toBe(2);
      expect(twice.err).toMatch(/profile acme is given twice/);
    });

    it('exits 2 for usage and load errors', () => {
      expect(cli(['evidence', '--ledger', dir]).code).toBe(2);
      expect(
        cli(['evidence', '--ledger', dir, '--run', at('nope.json')]).code,
      ).toBe(2);
      write('other-run.json', runFile([], 'r2'));
      const mixed = cli([
        'evidence',
        '--ledger',
        dir,
        '--run',
        at('shard1.json'),
        '--run',
        at('other-run.json'),
      ]);
      expect(mixed.code).toBe(2);
      expect(mixed.err).toMatch(/different runs/);
      write('not-run.json', { cases: [] });
      expect(
        cli(['evidence', '--ledger', dir, '--run', at('not-run.json')]).code,
      ).toBe(2);
      write('empty-profile.mjs', 'export const x = 1;\n');
      expect(
        cli([
          'evidence',
          '--ledger',
          dir,
          '--run',
          at('shard1.json'),
          '--profile',
          at('empty-profile.mjs'),
        ]).err,
      ).toMatch(/exports no profile/);
    });
  });

  describe('evidence --exec and --report', () => {
    /**
     * Plays a test command with the covers reporter: writes the run file it is given, under the run id it is given, then exits with the code given.
     */
    const writer = () =>
      write(
        'writer.cjs',
        `const fs = require('fs');
const [file, code] = process.argv.slice(2);
if (file !== 'none') {
  const run = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(process.env.ASSURANCE_COVERS_FILE, JSON.stringify({ ...run, runId: process.env.ASSURANCE_RUN_ID }));
}
process.exit(Number(code || 0));
`,
      );
    const testCommand = (shard: string, code = 0) =>
      `"${process.execPath}" "${at('writer.cjs')}" "${shard === 'none' ? 'none' : at(shard)}" ${code}`;

    it('runs each command with one run id and its own covers file, and checks the merged run', () => {
      writer();
      const r = cli([
        'evidence',
        '--ledger',
        dir,
        '--exec',
        testCommand('shard1.json'),
        '--exec',
        testCommand('shard2.json'),
      ]);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/^PASS {2}evidence for demo/);
      expect(r.err).toMatch(/evidence: running .*writer\.cjs/);
    });

    it('fails after reporting when a command fails, and errors when one writes no run file', () => {
      writer();
      const failed = cli([
        'evidence',
        '--ledger',
        dir,
        '--exec',
        testCommand('shard1.json', 3),
        '--exec',
        testCommand('shard2.json'),
      ]);
      expect(failed.code).toBe(1);
      expect(failed.out).toMatch(/^FAIL {2}evidence/);
      expect(failed.out).toMatch(/^problems {2}command 1$/m);
      expect(failed.err).toMatch(/exited 3[\s\S]*a test command failed/);
      const none = cli([
        'evidence',
        '--ledger',
        dir,
        '--exec',
        testCommand('none'),
      ]);
      expect(none.code).toBe(2);
      expect(none.err).toMatch(
        /wrote no covers run .*does the command register @tsyche\/assurance-ledger\/vitest-reporter/,
      );
    });

    it('removes its run folder, also when a command fails or writes no run file', () => {
      writer();
      const tmp = at('tmp');
      mkdirSync(tmp);
      const env = { TMPDIR: tmp };
      const evidence = (...commands: string[]) =>
        cli(
          [
            'evidence',
            '--ledger',
            dir,
            ...commands.flatMap((c) => ['--exec', c]),
          ],
          undefined,
          env,
        ).code;
      expect(
        evidence(testCommand('shard1.json'), testCommand('shard2.json')),
      ).toBe(0);
      expect(
        evidence(testCommand('shard1.json', 3), testCommand('shard2.json')),
      ).toBe(1);
      expect(evidence(testCommand('none'))).toBe(2);
      expect(readdirSync(tmp)).toEqual([]);
    });

    it('--update writes the report; without it, a stale or missing report fails', () => {
      writer();
      const report = at('REPORT.md');
      const args = [
        'evidence',
        '--ledger',
        dir,
        '--exec',
        testCommand('shard1.json'),
        '--exec',
        testCommand('shard2.json'),
        '--report',
        report,
        '--group-by',
        'id:^([^-]+)',
      ];
      expect(cli([...args, '--update']).code).toBe(0);
      const text = readFileSync(report, 'utf8');
      expect(text).toMatch(/^# demo assurance report/);
      expect(text).toContain('### C\n');
      expect(cli(args).code).toBe(0);
      writeFileSync(report, text.replace(/\n/g, '\r\n')); // a Windows checkout's line endings
      expect(cli(args).code).toBe(0);
      writeFileSync(report, `${text}edited\n`);
      const stale = cli(args);
      expect(stale.code).toBe(1);
      expect(stale.err).toMatch(
        /REPORT\.md is out of date; run again with --update/,
      );
      expect(stale.out).toMatch(/^FAIL {2}evidence/);
      const json = JSON.parse(cli([...args, '--json']).out);
      expect(json).toMatchObject({
        pass: false,
        findings: [],
        problems: [
          {
            kind: 'report',
            reason: expect.stringMatching(/REPORT\.md is out of date$/),
          },
        ],
      });
      expect(validateEvidenceResult(json).errors).toEqual([]);
    });

    it('exits 2 for --run with --exec, --update or --group-by without --report, and a bad --group-by', () => {
      writer();
      expect(
        cli([
          'evidence',
          '--ledger',
          dir,
          '--run',
          at('shard1.json'),
          '--exec',
          testCommand('shard1.json'),
        ]).code,
      ).toBe(2);
      expect(
        cli([
          'evidence',
          '--ledger',
          dir,
          '--run',
          at('shard1.json'),
          '--update',
        ]).code,
      ).toBe(2);
      expect(
        cli([
          'evidence',
          '--ledger',
          dir,
          '--run',
          at('shard1.json'),
          '--group-by',
          'id:^(',
        ]).code,
      ).toBe(2);
      expect(
        cli([
          'evidence',
          '--ledger',
          dir,
          '--run',
          at('shard1.json'),
          '--report',
          at('R.md'),
          '--group-by',
          'id:(',
        ]).code,
      ).toBe(2);
    });
  });

  describe('config.json', () => {
    let cdir: string;
    beforeEach(() => {
      cdir = writeLedgerDir(
        join(tmp, `json-${Math.random().toString(36).slice(2)}`),
        evidenceLedger(),
      );
    });

    it('is data: builtins and evidence options, never executed', () => {
      writeFileSync(
        join(cdir, 'config.json'),
        JSON.stringify({
          $comment: 'data only',
          builtins: true,
          evidence: { resolveSubjects: false },
        }),
      );
      const r = cli([
        'evidence',
        '--ledger',
        cdir,
        '--run',
        at('shard1.json'),
        '--run',
        at('shard2.json'),
        '--json',
      ]);
      expect(r.code).not.toBe(2);
      expect(JSON.parse(r.out).notChecked).toBeUndefined();
    });

    it('refuses modules or profiles (they need code), unknown keys, and a directory with config.json and config.mjs both', () => {
      writeFileSync(join(cdir, 'config.json'), JSON.stringify({ modules: [] }));
      expect(cli(['check', '--ledger', cdir]).err).toMatch(
        /modules need code; use config\.mjs/,
      );
      writeFileSync(
        join(cdir, 'config.json'),
        JSON.stringify({ colour: 'red' }),
      );
      expect(cli(['check', '--ledger', cdir]).err).toMatch(
        /colour is not a config option/,
      );
      writeFileSync(
        join(cdir, 'config.json'),
        JSON.stringify({ evidence: { strict: true } }),
      );
      expect(cli(['check', '--ledger', cdir]).err).toMatch(
        /evidence\.strict is not an option/,
      );
      writeFileSync(join(cdir, 'config.json'), '{}');
      writeFileSync(join(cdir, 'config.mjs'), 'export default {};\n');
      const both = cli(['check', '--ledger', cdir]);
      expect(both.code).toBe(2);
      expect(both.err).toMatch(
        /has both config\.json and config\.mjs; keep one/,
      );
    });
  });

  describe('report', () => {
    it('prints deterministic markdown, grouped, with covers from the run', () => {
      const args = [
        'report',
        '--ledger',
        dir,
        '--run',
        at('shard2.json'),
        '--run',
        at('shard1.json'),
        '--group-by',
        'ext.acme.kind',
      ];
      const a = cli(args);
      expect(a.code).toBe(0);
      expect(a.out).toMatch(/^# demo assurance report/);
      expect(a.out).toContain('### ext.acme.kind: SEC\n\n#### C-2\n');
      expect(a.out).toContain('  - a.e2e-spec.ts › two (passed)');
      expect(cli(args).out).toBe(a.out);
      const reversed = cli([
        'report',
        '--ledger',
        dir,
        '--run',
        at('shard1.json'),
        '--run',
        at('shard2.json'),
        '--group-by',
        'ext.acme.kind',
      ]);
      expect(reversed.out).toBe(a.out);
    });

    it('prints JSON with --format json, and reads mirrors with --outside', () => {
      const r = cli(['report', '--ledger', dir, '--format', 'json']);
      expect(r.code).toBe(0);
      const report = JSON.parse(r.out);
      expect(report.claims.map((c: { id: string }) => c.id)).toEqual([
        'C-1',
        'C-2',
        'C-3',
        'C-4',
        'C-5',
        'C-6',
      ]);
      expect(report.open.map((p: { id: string }) => p.id)).toEqual([
        'P-1',
        'P-2',
      ]);
      expect(report.claims[4].mirrorStatus).toBeUndefined();

      mkdirSync(at('outside', 'doc'), { recursive: true });
      writeFileSync(at('outside', 'doc', 'C-5'), 'Five is mirrored.\n');
      const cfg = write(
        'mirrors.mjs',
        `import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const b = ${BINDING};
export default { modules: [{ ...b, readMirror: (l, state) => readFileSync(join(state.slice(4), l.slice(4)), 'utf8'), compare: (m, t) => m.trim() === t.trim() }] };
`,
      );
      const m = cli([
        'report',
        '--ledger',
        dir,
        '--config',
        cfg,
        '--outside',
        `dir:${at('outside')}`,
      ]);
      expect(m.code).toBe(0);
      expect(m.out).toContain('- mirror: `src:doc/C-5` · status: matches');
    });

    it('exits 2 for a bad format or group path', () => {
      expect(cli(['report', '--ledger', dir, '--format', 'html']).code).toBe(2);
      expect(
        cli(['report', '--ledger', dir, '--group-by', 'ext..kind']).code,
      ).toBe(2);
    });
  });
});

describe('CLI: drafting, accepting and appending', () => {
  let tmp: string;
  let dir: string;
  const drafts = () => join(dir, 'drafts');
  const files = () => readdirSync(join(dir, 'ledger')).sort();
  beforeEach(() => {
    tmp = scratch('cli-authoring');
    dir = writeLedgerDir(tmp, evidenceLedger());
    writeFileSync(
      join(dir, 'config.mjs'),
      `export default { modules: [${BINDING}] };\n`,
    );
  });
  afterEach(() => removeScratch(tmp));

  it('appends into the range folder of the new number when the ledger keeps its records in range folders', () => {
    const l = evidenceLedger();
    // numbered up to 0099, so the next record opens 0100-0199
    const first = 100 - l.records.length;
    const names = l.records.map((_, i) => {
      const n = first + i;
      return `0000-0099/${String(n).padStart(4, '0')}-r.alr.json`;
    });
    const folders = writeLedgerDir(scratch('cli-folders'), l, names);
    writeFileSync(
      join(folders, 'config.mjs'),
      `export default { modules: [${BINDING}] };\n`,
    );
    try {
      expect(cli(['check', '--ledger', folders]).code).toBe(0);
      const draft = join(folders, 'drafts', 'F-9.alr.json');
      expect(
        cli([
          'new',
          'finding',
          '--ledger',
          folders,
          '--id',
          'F-9',
          '--by',
          'bob',
          '--stance',
          'notes',
          '--content',
          'Noted.',
        ]).code,
      ).toBe(0);
      const appended = cli(['append', '--ledger', folders, '--draft', draft]);
      expect(appended.code).toBe(0);
      expect(appended.out).toMatch(
        /appended F-9: .*ledger\/0100-0199\/0100-noted\.alr\.json/,
      );
      expect(readdirSync(join(folders, 'ledger')).sort()).toEqual([
        '0000-0099',
        '0100-0199',
      ]);
      expect(cli(['check', '--ledger', folders]).code).toBe(0);
    } finally {
      removeScratch(dirname(folders));
    }
  });

  it('new decision writes a draft with a placeholder; accept refuses it until the placeholder is written', () => {
    const n = cli([
      'new',
      'decision',
      '--ledger',
      dir,
      '--id',
      'd3',
      '--title',
      'Retire one',
      '--withdraw',
      'C-1',
      '--answer',
      'O-1=declined:it is secure',
    ]);
    expect(n.code).toBe(0);
    expect(n.out).toMatch(
      /wrote .*drafts\/d3\.alr\.json\nedit \/settles\/0\/because \(marked TODO\(assurance-ledger\)\) before adding it/,
    );
    const draftPath = join(drafts(), 'd3.alr.json');
    const draft = JSON.parse(readFileSync(draftPath, 'utf8'));
    expect(draft).toMatchObject({
      type: 'decision',
      id: 'd3',
      settles: [{ claim: 'C-1', withdraw: true, supersedes: 'g' }],
      answers: [
        { statement: 'O-1', outcome: 'declined', reason: 'it is secure' },
      ],
    });
    expect(draft.acceptedBy).toBeUndefined();
    // the draft doesn't disturb the ledger
    expect(cli(['check', '--ledger', dir]).code).toBe(0);

    const refused = cli([
      'accept',
      '--ledger',
      dir,
      '--draft',
      draftPath,
      '--principal',
      'alice',
    ]);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/placeholders .* at \/settles\/0\/because/);

    draft.settles[0].because = 'C-1 is covered by C-6 now';
    writeFileSync(draftPath, JSON.stringify(draft, null, 2));
    const byAgent = cli([
      'accept',
      '--ledger',
      dir,
      '--draft',
      draftPath,
      '--principal',
      'bot',
    ]);
    expect(byAgent.code).toBe(1);
    expect(byAgent.err).toMatch(
      /would make the ledger fail[\s\S]*acceptor bot is an agent, not a human/,
    );

    const ok = cli([
      'accept',
      '--ledger',
      dir,
      '--draft',
      draftPath,
      '--principal',
      'alice',
    ]);
    expect(ok.err).toBe('');
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(
      /accepted d3 by alice: appended .*ledger\/0009-retire-one\.alr\.json/,
    );
    expect(ok.out).toMatch(
      /attribution, not proof[\s\S]*Review of the pull request that adds this file is the guarantee/,
    );
    expect(existsSync(draftPath)).toBe(false);
    expect(files()[8]).toBe('0009-retire-one.alr.json');
    const rec = JSON.parse(
      readFileSync(join(dir, 'ledger', '0009-retire-one.alr.json'), 'utf8'),
    );
    expect(rec.acceptedBy).toEqual([
      { principal: 'alice', digest: expect.stringMatching(/^sha256:/) },
    ]);
    expect(cli(['check', '--ledger', dir]).code).toBe(0);
  });

  it('accepts a proposal as a new claim with --settle <CLAIM>=proposal:<ID>', () => {
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd3',
        '--title',
        'Accept P-1',
        '--settle',
        'C-7=proposal:P-1',
        '--answer',
        'P-1=accepted:it is real',
      ]).code,
    ).toBe(0);
    const r = cli([
      'accept',
      '--ledger',
      dir,
      '--draft',
      join(drafts(), 'd3.alr.json'),
      '--principal',
      'bob',
    ]);
    expect(r.code).toBe(0);
    const evidence = cli(['report', '--ledger', dir, '--format', 'json']);
    expect(
      JSON.parse(evidence.out).open.map((p: { id: string }) => p.id),
    ).toEqual(['P-2']);
  });

  it('new decision reads claim content from a file and refuses bad input', () => {
    const file = join(tmp, 'c7.json');
    writeFileSync(file, JSON.stringify(content('Seven.', ['ts:pkg#Z'])));
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd3',
        '--title',
        'Seven',
        '--settle',
        `C-7=${file}`,
      ]).code,
    ).toBe(0);
    expect(
      cli([
        'accept',
        '--ledger',
        dir,
        '--draft',
        join(drafts(), 'd3.alr.json'),
        '--principal',
        'alice',
      ]).code,
    ).toBe(0);
    // refused (1): content problems; usage (2): malformed arguments
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd4',
        '--title',
        'x',
        '--withdraw',
        'C-99',
      ]).code,
    ).toBe(1);
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'g',
        '--title',
        'x',
        '--withdraw',
        'C-2',
      ]).code,
    ).toBe(1);
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd4',
        '--title',
        'x',
        '--settle',
        'C-8',
      ]).code,
    ).toBe(2);
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd4',
        '--title',
        'x',
        '--answer',
        'P-2=maybe',
      ]).code,
    ).toBe(2);
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd4',
        '--settle',
        `C-8=${file}`,
      ]).code,
    ).toBe(2);
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd4',
        '--title',
        'x',
        '--settle',
        `C-8=${join(tmp, 'missing.json')}`,
      ]).code,
    ).toBe(2);
    expect(cli(['new', 'thing', '--ledger', dir]).code).toBe(2);
    expect(cli(['new', '--ledger', dir]).code).toBe(2);
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd4',
        '--title',
        'x',
        '--principal',
        'alice',
      ]).code,
    ).toBe(2);
  });

  it('new sets at to now with the local offset; accept keeps it, and the acceptance carries it', () => {
    const before = Math.floor(Date.now() / 1000) * 1000;
    const n = cli(
      [
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd3',
        '--title',
        'x',
        '--withdraw',
        'C-2',
        '--because',
        'b',
      ],
      undefined,
      { TZ: 'Asia/Kolkata' },
    );
    expect(n.code).toBe(0);
    const draftPath = join(drafts(), 'd3.alr.json');
    const draft = JSON.parse(readFileSync(draftPath, 'utf8'));
    expect(draft.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/);
    expect(Date.parse(draft.at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(draft.at)).toBeLessThanOrEqual(Date.now());
    expect(
      cli([
        'accept',
        '--ledger',
        dir,
        '--draft',
        draftPath,
        '--principal',
        'alice',
      ]).code,
    ).toBe(0);
    const rec = JSON.parse(
      readFileSync(join(dir, 'ledger', files()[8]), 'utf8'),
    );
    expect(rec.at).toBe(draft.at);
    expect(rec.acceptedBy[0].digest).toBe(decisionDigest(draft));

    for (const [kind, extra] of [
      ['proposal', ['--content', join(tmp, 'p.json'), '--reason', 'r']],
      ['finding', ['--stance', 'notes', '--content', 'n']],
    ] as const) {
      writeFileSync(
        join(tmp, 'p.json'),
        JSON.stringify(content('Nine.', ['ts:pkg#N'])),
      );
      expect(
        cli(
          [
            'new',
            kind,
            '--ledger',
            dir,
            '--id',
            `X-${kind}`,
            '--by',
            'bot',
            ...extra,
          ],
          undefined,
          { TZ: 'UTC' },
        ).code,
      ).toBe(0);
      expect(
        JSON.parse(readFileSync(join(drafts(), `X-${kind}.alr.json`), 'utf8'))
          .at,
      ).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    }
  });

  it('new takes --at, and refuses a malformed one as a usage error', () => {
    const at = '2026-11-28T14:05:00-05:00';
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd3',
        '--title',
        'x',
        '--withdraw',
        'C-2',
        '--because',
        'b',
        '--at',
        at,
      ]).code,
    ).toBe(0);
    expect(
      JSON.parse(readFileSync(join(drafts(), 'd3.alr.json'), 'utf8')).at,
    ).toBe(at);
    // earlier than every record in the ledger: still accepted, since position is the order
    expect(
      cli([
        'new',
        'finding',
        '--ledger',
        dir,
        '--id',
        'F-1',
        '--by',
        'bot',
        '--stance',
        'notes',
        '--content',
        'n',
        '--at',
        '2020-01-01T00:00:00Z',
      ]).code,
    ).toBe(0);
    expect(
      cli([
        'append',
        '--ledger',
        dir,
        '--draft',
        join(drafts(), 'F-1.alr.json'),
      ]).code,
    ).toBe(0);
    expect(cli(['check', '--ledger', dir]).code).toBe(0);
    for (const bad of [
      '2026-11-28T14:05:00',
      '2026-11-28',
      'now',
      '2026-11-28T14:05:00-0500',
    ]) {
      const r = cli([
        'new',
        'finding',
        '--ledger',
        dir,
        '--id',
        'F-2',
        '--by',
        'bot',
        '--stance',
        'notes',
        '--content',
        'n',
        '--at',
        bad,
      ]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(
        /--at: at .* is not an RFC 3339 date-time with an offset/,
      );
    }
    expect(
      cli([
        'new',
        'finding',
        '--ledger',
        dir,
        '--id',
        'F-2',
        '--by',
        'bot',
        '--stance',
        'notes',
        '--content',
        'n',
        '--at',
        at,
        '--at',
        at,
      ]).code,
    ).toBe(2);
    expect(existsSync(join(drafts(), 'F-2.alr.json'))).toBe(false);
  });

  it("accept keeps the draft's at, and refuses a draft without one or with a malformed one", () => {
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd3',
        '--title',
        'x',
        '--withdraw',
        'C-2',
        '--because',
        'b',
      ]).code,
    ).toBe(0);
    const draftPath = join(drafts(), 'd3.alr.json');
    const draft = JSON.parse(readFileSync(draftPath, 'utf8'));
    delete draft.at;
    writeFileSync(draftPath, JSON.stringify(draft));
    const missing = cli([
      'accept',
      '--ledger',
      dir,
      '--draft',
      draftPath,
      '--principal',
      'alice',
    ]);
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(
      /does not validate against the schema: \/ must have required property 'at'/,
    );
    writeFileSync(draftPath, JSON.stringify({ ...draft, at: '2026-11-28' }));
    expect(
      cli([
        'accept',
        '--ledger',
        dir,
        '--draft',
        draftPath,
        '--principal',
        'alice',
      ]).err,
    ).toMatch(/does not validate against the schema: \/at/);
    expect(existsSync(draftPath)).toBe(true);
  });

  it('refuses to overwrite an existing draft', () => {
    const args = [
      'new',
      'decision',
      '--ledger',
      dir,
      '--id',
      'd3',
      '--title',
      'x',
      '--withdraw',
      'C-2',
      '--because',
      'b',
    ];
    expect(cli(args).code).toBe(0);
    const again = cli(args);
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/a draft already exists/);
  });

  it('new proposal and new finding draft statements; append adds them, accept refuses them', () => {
    const file = join(tmp, 'p.json');
    writeFileSync(file, JSON.stringify(content('One, better.', ['ts:pkg#A'])));
    expect(
      cli([
        'new',
        'proposal',
        '--ledger',
        dir,
        '--id',
        'P-9',
        '--by',
        'bot',
        '--about',
        'C-1',
        '--content',
        file,
        '--reason',
        'clearer',
      ]).code,
    ).toBe(0);
    const p = join(drafts(), 'P-9.alr.json');
    expect(
      cli(['accept', '--ledger', dir, '--draft', p, '--principal', 'alice'])
        .err,
    ).toMatch(/not a decision; append statements/);
    const appended = cli([
      'append',
      '--ledger',
      dir,
      '--draft',
      p,
      '--principal',
      'alice',
    ]);
    expect(appended.code).toBe(0);
    expect(appended.out).toMatch(
      /appended P-9 \(sponsored by alice\): .*ledger\/0009-one-better\.alr\.json[\s\S]*Review of the pull request/,
    );
    expect(existsSync(p)).toBe(false);

    const f = cli([
      'new',
      'finding',
      '--ledger',
      dir,
      '--id',
      'F-1',
      '--by',
      'bob',
      '--stance',
      'opposes',
      '--about',
      'C-2',
      '--content',
      'It leaks a token.',
      '--fingerprint',
      'C-2|leak',
    ]);
    expect(f.code).toBe(0);
    expect(
      JSON.parse(readFileSync(join(drafts(), 'F-1.alr.json'), 'utf8')),
    ).toMatchObject({
      stance: 'opposes',
      ext: { assurance: { fingerprint: 'C-2|leak' } },
    });
    // a second finding with the same fingerprint, while the first is still a draft
    const dupDraft = cli([
      'new',
      'finding',
      '--ledger',
      dir,
      '--id',
      'F-2',
      '--by',
      'bot',
      '--stance',
      'notes',
      '--content',
      'Leak.',
      '--fingerprint',
      'C-2|leak',
    ]);
    expect(dupDraft.code).toBe(1);
    expect(dupDraft.out.trim()).toBe('F-1');
    expect(
      cli([
        'append',
        '--ledger',
        dir,
        '--draft',
        join(drafts(), 'F-1.alr.json'),
      ]).code,
    ).toBe(0);
    expect(files()[9]).toBe('0010-it-leaks-a-token.alr.json');
    expect(cli(['check', '--ledger', dir]).code).toBe(0);
  });

  describe('sponsoring a proposal', () => {
    const newProposal = (by: string) => {
      const file = join(tmp, 'p.json');
      writeFileSync(file, JSON.stringify(content('Nine.', ['ts:pkg#A'])));
      const r = cli(
        `new proposal --ledger ${dir} --id P-9 --by ${by} --content ${file} --reason useful`.split(
          ' ',
        ),
      );
      expect(r.code).toBe(0);
      return join(drafts(), 'P-9.alr.json');
    };
    const newFinding = (stance: string) => {
      const r = cli(
        `new finding --ledger ${dir} --id F-9 --by bot --stance ${stance} --about C-1 --content Hm`.split(
          ' ',
        ),
      );
      expect(r.code).toBe(0);
      return join(drafts(), 'F-9.alr.json');
    };
    const append = (draft: string, ...sponsor: string[]) =>
      cli([
        'append',
        '--ledger',
        dir,
        '--draft',
        draft,
        ...sponsor.flatMap((p) => ['--principal', p]),
      ]);

    it.each(['bot', 'ci'])(
      'refuses a proposal by %s without a sponsor, changing nothing',
      (by) => {
        const p = newProposal(by);
        const before = readFileSync(p, 'utf8');
        const r = append(p);
        expect(r.code).toBe(1);
        expect(r.err).toMatch(/needs a human sponsor[\s\S]*--principal/);
        expect(readFileSync(p, 'utf8')).toBe(before);
        expect(files()).toHaveLength(8);
      },
    );

    it('appends a sponsored proposal, read as assisted', () => {
      const p = newProposal('bot');
      expect(append(p, 'alice').code).toBe(0);
      expect(existsSync(p)).toBe(false);
      expect(cli(['check', '--ledger', dir]).code).toBe(0);
      const brief = JSON.parse(
        cli(['brief', '--ledger', dir, '--locator', 'ts:pkg#A', '--json']).out,
      );
      expect(brief.open).toEqual([
        expect.objectContaining({ statement: 'P-9', tier: 'assisted' }),
      ]);
    });

    it('accepts an approval the draft already carries, and refuses a stale one', () => {
      const p = newProposal('bot');
      const draft = JSON.parse(readFileSync(p, 'utf8'));
      const approvedBy = [
        { principal: 'alice', digest: statementDigest(draft) },
      ];
      writeFileSync(p, JSON.stringify({ ...draft, at: AT, approvedBy }));
      expect(append(p).err).toMatch(/no approval in approvedBy counts/);
      writeFileSync(p, JSON.stringify({ ...draft, approvedBy }));
      expect(append(p, 'bob').err).toMatch(/already has approvedBy/);
      expect(append(p).code).toBe(0);
    });

    it('refuses a sponsor who is not a human on the roster', () => {
      const p = newProposal('bot');
      for (const who of ['bot', 'carol']) {
        const r = append(p, who);
        expect(r.code).toBe(1);
        expect(r.err).toContain(who);
      }
      expect(files()).toHaveLength(8);
    });

    it("appends a human's proposal without a sponsor, and refuses one", () => {
      const p = newProposal('bob');
      expect(append(p, 'alice').err).toMatch(/by a human/);
      expect(append(p).code).toBe(0);
    });

    it.each(['notes', 'opposes'])(
      "appends an agent's finding (%s) unaided, and refuses a sponsor",
      (stance) => {
        const f = newFinding(stance);
        expect(append(f, 'alice').err).toMatch(/only a proposal/);
        expect(append(f).code).toBe(0);
      },
    );

    it("refuses a proposal by unknown, which can't be sponsored", () => {
      const p = newProposal('bot');
      const draft = JSON.parse(readFileSync(p, 'utf8'));
      writeFileSync(p, JSON.stringify({ ...draft, by: 'unknown' }));
      expect(append(p).err).toMatch(/no known author can't be sponsored/);
    });

    it('needs proofs that verify when the ledger requires a proof scheme', () => {
      const g = genesis({
        sets: {
          roster: { add: [ALICE, BOB, BOT] },
          modules: { require: ['fake-sig@1'] },
        },
      });
      const [a] = g.acceptedBy;
      const proved = writeLedgerDir(
        scratch('cli-proofs'),
        ledger({ ...g, acceptedBy: [{ ...a, proof: sign(ALICE, a.digest) }] }),
      );
      writeFileSync(
        join(proved, 'config.mjs'),
        `export default { modules: [{ kind: 'proof-scheme', id: 'fake-sig', version: '1',
          verify: (digest, proof, identity) => !!identity && proof.value === identity.value + ':' + digest }] };\n`,
      );
      const draft = join(proved, 'draft.json');
      const add = (record: object, ...rest: string[]) => {
        writeFileSync(draft, JSON.stringify(record));
        return cli(['append', '--ledger', proved, '--draft', draft, ...rest]);
      };
      const proposal = (by: string) =>
        statement({
          id: `P-${by}`,
          by,
          stance: 'proposes',
          proposal: { content: content('Nine.'), reason: 'useful' },
        });
      try {
        expect(add(proposal('bob')).err).toMatch(/requires a proof/);
        const p = proposal('bot');
        const digest = statementDigest(p);
        expect(add(p, '--principal', 'alice').err).toMatch(/requires a proof/);
        const signed = { ...p, proof: sign(BOT, digest) };
        expect(add(signed, '--principal', 'alice').err).toMatch(
          /no approval in approvedBy counts/,
        );
        const ok = add({
          ...signed,
          approvedBy: [
            { principal: 'alice', digest, proof: sign(ALICE, digest) },
          ],
        });
        expect(ok.err).toBe('');
        expect(ok.code).toBe(0);
      } finally {
        removeScratch(dirname(proved));
      }
    });

    it('refuses a draft that does not validate before sponsoring it', () => {
      const p = newProposal('bot');
      writeFileSync(p, '{"type":"statement","stance":"proposes"}');
      expect(append(p, 'alice').err).toMatch(/does not validate/);
    });
  });

  describe('reject', () => {
    const reject = (where: string, principal: string, ...ids: string[]) =>
      cli([
        'reject',
        '--ledger',
        where,
        '--id',
        'd3',
        ...ids.flatMap((id) => ['--statement', id]),
        '--principal',
        principal,
        '--reason',
        'not worth it',
      ]);

    it('declines several proposals with one record, which passes against the base', () => {
      git(tmp, 'init', '-q');
      git(tmp, 'add', '-A');
      git(tmp, 'commit', '-qm', 'base');
      const r = reject(dir, 'alice', 'P-1', 'P-2');
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(r.out).toMatch(
        /rejected P-1, P-2 in d3 by alice: appended .*ledger\/0009-reject-p-1-p-2\.alr\.json/,
      );
      expect(files()).toHaveLength(9);
      expect(existsSync(drafts())).toBe(false);
      expect(
        cli(['check', '--ledger', '.assurance', '--base-rev', 'HEAD'], tmp)
          .code,
      ).toBe(0);
      const brief = JSON.parse(
        cli([
          'brief',
          '--ledger',
          dir,
          '--locator',
          'ts:pkg#G',
          '--locator',
          'ts:pkg#H',
          '--json',
        ]).out,
      );
      expect(brief.open).toEqual([]);
      expect(brief.declined).toEqual([
        expect.objectContaining({ statement: 'P-1', reason: 'not worth it' }),
        expect.objectContaining({ statement: 'P-2', reason: 'not worth it' }),
      ]);
    });

    it('follows range folders', () => {
      const l = evidenceLedger();
      const folders = writeLedgerDir(
        scratch('cli-reject'),
        l,
        l.records.map((_, i) => `0000-0099/${92 + i}-r.alr.json`),
      );
      writeFileSync(
        join(folders, 'config.mjs'),
        `export default { modules: [${BINDING}] };\n`,
      );
      try {
        expect(reject(folders, 'alice', 'P-1').code).toBe(0);
        expect(readdirSync(join(folders, 'ledger', '0100-0199'))).toEqual([
          '0100-reject-p-1.alr.json',
        ]);
      } finally {
        removeScratch(dirname(folders));
      }
    });

    it('refuses what is not an open proposal, or an acceptor who is not a human, and writes nothing', () => {
      const cases: [string, string[], RegExp][] = [
        ['alice', ['P-1', 'P-404'], /P-404 is not a statement/],
        ['alice', ['P-3'], /P-3 is not open/],
        ['alice', ['N-1'], /N-1 is not a proposal/],
        ['bot', ['P-1'], /acceptor bot is an agent, not a human/],
        ['carol', ['P-1'], /acceptor carol is not on the roster/],
      ];
      for (const [who, ids, message] of cases) {
        const r = reject(dir, who, ...ids);
        expect(r.code).toBe(1);
        expect(r.err).toMatch(message);
      }
      expect(files()).toHaveLength(8);
    });

    it('needs at least one --statement', () => {
      expect(reject(dir, 'alice').code).toBe(2);
    });
  });

  it('new finding refuses a duplicate of an open statement, printing its id', () => {
    const r = cli([
      'new',
      'finding',
      '--ledger',
      dir,
      '--id',
      'F-1',
      '--by',
      'bot',
      '--stance',
      'notes',
      '--about',
      'C-1',
      '--content',
      'Stale.',
      '--fingerprint',
      'C-1|stale-doc',
    ]);
    expect(r.code).toBe(1);
    expect(r.out.trim()).toBe('N-1');
    expect(r.err).toMatch(/already exists: N-1; not drafting a duplicate/);
    expect(existsSync(drafts())).toBe(false);
    expect(
      cli([
        'new',
        'finding',
        '--ledger',
        dir,
        '--id',
        'F-1',
        '--by',
        'bot',
        '--stance',
        'supports',
        '--content',
        'x',
      ]).code,
    ).toBe(2);
  });

  it('refuses to add to a ledger that already fails its check', () => {
    writeFileSync(join(dir, 'ledger', 'stray.json'), '{}');
    expect(
      cli([
        'new',
        'decision',
        '--ledger',
        dir,
        '--id',
        'd3',
        '--title',
        'x',
        '--withdraw',
        'C-2',
        '--because',
        'b',
      ]).code,
    ).toBe(0);
    const r = cli([
      'accept',
      '--ledger',
      dir,
      '--draft',
      join(drafts(), 'd3.alr.json'),
      '--principal',
      'alice',
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the ledger already fails its check/);
    expect(existsSync(join(drafts(), 'd3.alr.json'))).toBe(true);
  });

  it('refuses a draft that does not validate, or that already carries acceptedBy', () => {
    mkdirSync(drafts(), { recursive: true });
    const bad = join(drafts(), 'bad.alr.json');
    writeFileSync(
      bad,
      JSON.stringify({
        type: 'decision',
        id: 'd3',
        settles: [{ claim: 'C-9' }],
      }),
    );
    expect(
      cli(['accept', '--ledger', dir, '--draft', bad, '--principal', 'alice'])
        .err,
    ).toMatch(/does not validate against the schema/);
    writeFileSync(
      bad,
      JSON.stringify({
        type: 'decision',
        id: 'd3',
        title: 'x',
        settles: [
          { claim: 'C-2', withdraw: true, supersedes: 'g', because: 'b' },
        ],
        acceptedBy: [],
      }),
    );
    expect(
      cli(['accept', '--ledger', dir, '--draft', bad, '--principal', 'alice'])
        .err,
    ).toMatch(/already has acceptedBy/);
    writeFileSync(bad, '{"type":"statement","type":"statement"}');
    expect(cli(['append', '--ledger', dir, '--draft', bad]).err).toMatch(
      /not I-JSON/,
    );
    expect(
      cli([
        'accept',
        '--ledger',
        dir,
        '--draft',
        join(drafts(), 'missing.json'),
        '--principal',
        'alice',
      ]).code,
    ).toBe(2);
  });

  it('needs a ledger directory', () => {
    const single = join(tmp, 'single.json');
    writeFileSync(single, JSON.stringify(ledger()));
    const r = cli([
      'new',
      'finding',
      '--ledger',
      single,
      '--id',
      'F-1',
      '--by',
      'bot',
      '--stance',
      'notes',
      '--content',
      'x',
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/needs a ledger directory/);
  });
});

describe('CLI: brief --changed', () => {
  let repo: string;
  let dir: string;
  beforeAll(() => {
    repo = scratch('cli-changed');
    dir = writeLedgerDir(repo, evidenceLedger());
    writeFileSync(
      join(dir, 'config.mjs'),
      `export default { modules: [${BINDING}] };\n`,
    );
    mkdirSync(join(repo, 'pkg'));
    writeFileSync(join(repo, 'pkg', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(repo, 'other.md'), 'x\n');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
  });
  afterAll(() => removeScratch(repo));

  it('maps changed files to locators with the bindings and builds the brief', () => {
    const none = cli(['brief', '--changed', '--ledger', dir, '--json'], repo);
    expect(none.code).toBe(0);
    expect(none.err).toMatch(/no changed files/);
    expect(JSON.parse(none.out)).toMatchObject({ locators: [], claims: [] });

    writeFileSync(join(repo, 'pkg', 'a.ts'), 'export const a = 2;\n');
    const r = cli(['brief', '--changed', '--ledger', dir, '--json'], repo);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/1 changed file mapped to 1 locator/);
    const b = JSON.parse(r.out);
    expect(b.locators).toEqual(['ts:pkg#A']);
    expect(b.claims.map((c: { claim: string }) => c.claim)).toEqual(['C-1']);
  });

  it('adds the branch changes since --base, and combines with --locator', () => {
    git(repo, 'checkout', '-q', '-b', 'work');
    git(repo, 'commit', '-q', '-am', 'change a');
    writeFileSync(join(repo, 'other.md'), 'y\n');
    const withoutBase = JSON.parse(
      cli(['brief', '--changed', '--ledger', dir, '--json'], repo).out,
    );
    expect(withoutBase.locators).toEqual([]);
    const withBase = cli(
      [
        'brief',
        '--changed',
        '--base',
        'main',
        '--ledger',
        dir,
        '--locator',
        'ts:pkg#B',
        '--json',
      ],
      repo,
    );
    expect(withBase.err).toMatch(/2 changed files mapped to 1 locator/);
    expect(JSON.parse(withBase.out).locators).toEqual(['ts:pkg#B', 'ts:pkg#A']);
  });

  it('exits 2 for --base without --changed, a bad base, or no repository', () => {
    expect(
      cli(
        ['brief', '--base', 'main', '--ledger', dir, '--locator', 'ts:x'],
        repo,
      ).code,
    ).toBe(2);
    expect(
      cli(['brief', '--changed', '--base', 'nope', '--ledger', dir], repo).code,
    ).toBe(2);
    const outside = scratch('cli-nogit');
    try {
      const d = writeLedgerDir(outside, evidenceLedger());
      writeFileSync(
        join(d, 'config.mjs'),
        `export default { modules: [${BINDING}] };\n`,
      );
      // only meaningful when the scratch directory is not itself inside a repository
      const inRepo =
        spawnSync('git', ['-C', outside, 'rev-parse', '--show-toplevel'])
          .status === 0;
      if (!inRepo)
        expect(cli(['brief', '--changed', '--ledger', d], outside).err).toMatch(
          /needs the ledger to be inside a git repository/,
        );
    } finally {
      removeScratch(outside);
    }
  });
});
