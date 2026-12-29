import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadLedger } from '../loader';
import { validateLedger } from '../schema';

import {
  genesis,
  git,
  ledger,
  removeScratch,
  scratch,
  writeLedgerDir,
} from './helpers';

const CLI = join(__dirname, '..', '..', 'dist', 'cli.js');
if (!existsSync(CLI))
  throw new Error(
    `cli-malformed.spec: ${CLI} is not built; run pnpm build first`,
  );

const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

describe('CLI: input of the wrong type is reported, not trusted', () => {
  let tmp: string;
  let dir: string;
  beforeEach(() => {
    tmp = scratch('cli-malformed');
    dir = writeLedgerDir(tmp, ledger());
  });
  afterEach(() => removeScratch(tmp));

  it.each([
    ['null', 'null'],
    ['a number', '5'],
    ['an array', '[]'],
    [
      'a decision whose acceptedBy is a number',
      JSON.stringify({ ...genesis(), acceptedBy: 5 }),
    ],
    [
      'a decision whose acceptedBy holds null',
      JSON.stringify({ ...genesis(), acceptedBy: [null] }),
    ],
    ['a statement whose id is a number', '{"type":"statement","id":5}'],
  ])('a record that is %s fails invariant 1', (_what, text) => {
    writeFileSync(join(dir, 'ledger', '0001-x.alr.json'), text);
    const run = join(tmp, 'run.json');
    writeFileSync(
      run,
      '{"runId":"r","time":"2026-01-01T00:00:00Z","cases":[]}',
    );
    for (const command of [
      ['check'],
      ['head'],
      ['report'],
      ['evidence', '--run', run],
      ['brief', '--locator', 'ts:a'],
    ]) {
      const r = cli(...command, '--ledger', dir);
      expect(r.err).not.toMatch(/internal error/);
      expect(r.out + r.err).toMatch(/invariant 1.*does not validate/);
      expect(r.code).toBe(1);
    }
  });

  it('malformed records load as they are, for the checker to report', () => {
    const file = join(tmp, 'single.json');
    writeFileSync(
      file,
      '{"assuranceLedger":"0.1","namespace":"demo","records":[null,{"id":7}]}',
    );
    expect(loadLedger(file).ledger.records).toEqual([null, { id: 7 }]);
  });

  it('a single-file ledger keeps every member, for validateLedger to see', () => {
    const file = join(tmp, 'single.json');
    const doc = { ...ledger(genesis()), $schema: 5, extra: true };
    writeFileSync(file, JSON.stringify(doc));
    const loaded = loadLedger(file);
    expect(loaded.ledger).toEqual(doc);
    expect(validateLedger(loaded.ledger).valid).toBe(false);
  });

  it('compares against a base that holds malformed records', () => {
    const file = join(dir, 'ledger', '0001-x.alr.json');
    writeFileSync(file, 'null');
    git(tmp, 'init', '-q');
    git(tmp, 'add', '-A');
    git(tmp, 'commit', '-qm', 'base');
    writeFileSync(file, JSON.stringify(genesis()));
    const r = spawnSync(
      process.execPath,
      [CLI, 'check', '--ledger', '.assurance', '--base-rev', 'HEAD'],
      { encoding: 'utf8', cwd: tmp },
    );
    expect(r.stdout).toMatch(/base record 0 was altered or removed/);
    expect(r.status).toBe(1);
  });

  it('names --draft first when accept or append lacks its flags', () => {
    expect(cli('accept', '--ledger', dir).err).toMatch(/--draft is required/);
    expect(cli('append', '--ledger', dir, '--principal', '').err).toMatch(
      /--draft is required/,
    );
  });

  it('a wrong default export is refused although named exports are valid', () => {
    const config = join(tmp, 'c.mjs');
    writeFileSync(config, 'export default null;\nexport const modules = [];\n');
    expect(cli('check', '--ledger', dir, '--config', config).code).toBe(2);
  });

  it.each(['5', 'null', '"x"', '[]'])(
    'a config that exports %s is refused, not ignored',
    (value) => {
      const config = join(tmp, 'c.mjs');
      writeFileSync(config, `export default ${value};\n`);
      const r = cli('check', '--ledger', dir, '--config', config);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/c\.mjs: must export an object/);
    },
  );

  it.each([
    ['"plain"', /cannot load: plain/],
    ['null', /cannot load: null/],
    ['{ code: 5 }', /cannot load: {"code":5}/],
    [
      'Object.create({ toString: null, toJSON() { throw 1; } })',
      /no text form/,
    ],
    ['new Error("broken")', /cannot load: broken/],
  ])('a config that throws %s says so', (thrown, message) => {
    const config = join(tmp, 'c.mjs');
    writeFileSync(config, `throw ${thrown};\n`);
    const r = cli('check', '--ledger', dir, '--config', config);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(message);
    expect(r.err).not.toMatch(/internal error/);
  });
});
