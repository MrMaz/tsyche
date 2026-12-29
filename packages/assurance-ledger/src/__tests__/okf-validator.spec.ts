import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { exportView } from '../export-view';
import { writeExport } from '../format-files';
import { okfFormat } from '../formats';
import { readLedger } from '../reader';

import {
  FIXTURES,
  MODULES,
  approve,
  content,
  decision,
  exampleLedger,
  exampleModules,
  genesis,
  ledger,
  removeScratch,
  scratch,
  statement,
} from './helpers';

// Checks exports with OKF's own validator, not our reading of the spec: see fixtures/okf/README.md.
const VALIDATOR = join(FIXTURES, 'okf', 'validate.py');
const required = process.env.OKF_PYTHON;
const python = required ?? 'python3';
const available =
  spawnSync(python, ['-c', 'import yaml'], { stdio: 'ignore' }).status === 0;

// Named by OKF_PYTHON and unusable: fail, so that CI can't pass by skipping.
if (required && !available)
  throw new Error(`OKF_PYTHON (${required}) can't import yaml; install PyYAML`);

(available ? describe : describe.skip)("OKF's own validator", () => {
  let dir: string;
  beforeEach(() => {
    dir = scratch('okf-validator');
  });
  afterEach(() => removeScratch(dir));

  const validate = (): unknown => {
    const r = spawnSync(python, [VALIDATOR, dir, '--json'], {
      encoding: 'utf8',
    });
    if (!r.stdout) throw new Error(`the validator failed: ${r.stderr}`);
    return JSON.parse(r.stdout);
  };
  const exportOkf = (v: Awaited<ReturnType<typeof readLedger>>) => {
    expect(v.failures).toEqual([]);
    writeExport(dir, { format: 'okf', namespace: v.namespace }, (previous) =>
      okfFormat.export!(v, previous),
    );
  };
  const clean = (files: number) => ({
    okf_version: okfFormat.version,
    files_checked: files,
    findings: [],
  });

  it('finds nothing wrong with the example ledger', async () => {
    exportOkf(await readLedger(exampleLedger(), { modules: exampleModules() }));
    expect(validate()).toMatchObject(clean(4));
  });

  it('finds nothing wrong with every kind of claim', async () => {
    const proposed = content('Proposed by an agent.');
    const v = await readLedger(
      ledger(
        genesis(),
        approve(
          statement({
            id: 'p1',
            by: 'bot',
            stance: 'proposes',
            proposal: { content: proposed, reason: 'Why.' },
          }),
          'alice',
        ),
        decision(
          {
            id: 'd1',
            title: 'Settle: "all" of\nthem',
            settles: [
              { claim: 'agent', content: proposed },
              {
                claim: 'odd',
                content: content(
                  'Quotes " and \', a colon: # a hash\n---\ntype: Fake\n\u2028 é 🙂 `code`',
                ),
              },
              // names OKF reserves, or that differ only by case
              {
                claim: 'index',
                content: content('Index.', undefined, { enforced: false }),
              },
              { claim: 'Rev', content: content('Upper.') },
              { claim: 'rev', content: content('Lower.') },
              { claim: 'x'.repeat(300), content: content('Long id.') },
              {
                claim: 'linked',
                content: content('Depends.', ['ts:pkg#A'], {
                  dependsOn: ['index', 'rev'],
                  mirror: 'src:doc/linked',
                }),
              },
            ],
            answers: [
              {
                statement: 'p1',
                outcome: 'accepted',
                reason: 'Yes.',
                claim: 'agent',
              },
            ],
          },
          'alice',
          'bob',
        ),
        decision({
          id: 'd2',
          settles: [
            {
              claim: 'odd',
              withdraw: true,
              supersedes: 'd1',
              because: 'Obsolete.',
            },
          ],
        }),
      ),
      { modules: MODULES },
    );
    exportOkf(v);
    expect(validate()).toMatchObject(clean(8));

    // again, over an index someone added to
    const index = join(dir, 'index.md');
    writeFileSync(
      index,
      readFileSync(index, 'utf8').replace('---\n', '---\nlicense: MIT\n'),
    );
    exportOkf(v);
    expect(readFileSync(index, 'utf8')).toContain('license: MIT');
    expect(validate()).toMatchObject(clean(8));

    // narrowed: a dependency outside the export is no broken link
    exportOkf(
      exportView(v, { claims: (id) => id === 'linked', subjects: false }),
    );
    expect(readFileSync(index, 'utf8')).toContain('license: MIT');
    expect(validate()).toMatchObject(clean(2));
  });

  it('does find something wrong with a bad bundle', () => {
    mkdirSync(join(dir, 'claims'));
    writeFileSync(join(dir, 'claims', 'a.md'), '---\ntype: [\n---\n');
    expect(validate()).toMatchObject({ errors: 1 });
  });
});
