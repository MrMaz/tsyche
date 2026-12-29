import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import type * as TS from 'typescript';

import { errorMessage, isObject } from '../guards';
import type { ResolveResult } from '../modules';

/**
 * Whether a module is the TypeScript compiler API, going by the function everything here starts from.
 */
function isTypeScript(module: unknown): module is typeof TS {
  return isObject(module) && typeof module.createSourceFile === 'function';
}

/**
 * The TypeScript compiler API, loaded from the repository being checked, or why it can't be.
 */
function loadTypeScript(root: string): { ts: typeof TS } | { reason: string } {
  try {
    const req = createRequire(join(root, 'package.json'));
    const module: unknown = req('typescript');
    if (isTypeScript(module)) return { ts: module };
    return {
      reason: `the typescript installed in ${root} has no compiler API`,
    };
  } catch {
    return {
      reason: `TypeScript isn't installed in ${root} (it is an optional peer dependency), so symbols aren't checked`,
    };
  }
}

/**
 * Every top-level declaration in a source file, with the members of classes and interfaces.
 */
function declaredSymbols(
  ts: typeof TS,
  path: string,
): Map<string, Set<string>> {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const symbols = new Map<string, Set<string>>();
  const memberNames = (
    members: TS.NodeArray<TS.ClassElement | TS.TypeElement>,
  ) =>
    new Set(
      members
        .map((m) => m.name)
        .filter(
          (n): n is TS.Identifier | TS.StringLiteral =>
            !!n && (ts.isIdentifier(n) || ts.isStringLiteral(n)),
        )
        .map((n) => n.text),
    );
  for (const statement of source.statements) {
    if (
      (ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement)) &&
      statement.name
    ) {
      symbols.set(statement.name.text, memberNames(statement.members));
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement)) &&
      statement.name &&
      ts.isIdentifier(statement.name)
    ) {
      symbols.set(statement.name.text, new Set());
    } else if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations)
        if (ts.isIdentifier(d.name)) symbols.set(d.name.text, new Set());
    }
  }
  return symbols;
}

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'coverage']);

/**
 * Package names to their directories (repo-relative), from every package.json under root outside node_modules.
 */
function packageDirs(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (rel: string, depth: number) => {
    const dir = join(root, rel);
    const pj = join(dir, 'package.json');
    if (existsSync(pj)) {
      try {
        const pkg: unknown = JSON.parse(readFileSync(pj, 'utf8'));
        const name = isObject(pkg) ? pkg.name : undefined;
        if (typeof name === 'string' && name && !out.has(name))
          out.set(name, rel || '.');
      } catch {
        // an unreadable package.json names nothing
      }
    }
    if (depth >= 4) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (IGNORED_DIRS.has(e) || e.startsWith('.')) continue;
      const child = rel ? `${rel}/${e}` : e;
      try {
        if (statSync(join(root, child)).isDirectory()) walk(child, depth + 1);
      } catch {
        // unreadable entries are skipped
      }
    }
  };
  walk('', 0);
  return out;
}

const TS_LOCATOR = /^ts:([^#]+)(?:#(.+))?$/;

/**
 * Resolve `ts:` locators against a working tree: `ts:<path>` (a file or
 * directory under root), `ts:<package name>`, and `#Name` or `#Name.member`
 * on a file (a top-level declaration, and a member of a class or interface,
 * one level deep). TypeScript is loaded from the repository; without it, a
 * symbol is `not-checked`.
 */
export function tsResolver(root: string): (locator: string) => ResolveResult {
  let ts: { ts: typeof TS } | { reason: string } | undefined;
  let packages: Map<string, string> | undefined;
  const files = new Map<string, Map<string, Set<string>>>();
  return (locator) => {
    const m = locator.match(TS_LOCATOR);
    if (!m)
      return {
        status: 'unresolved',
        reason:
          'not a ts: locator of the form ts:<path or package>[#Symbol[.member]]',
      };
    const target = m[1];
    const symbol = m[2];
    const safe = !target.startsWith('/') && !target.split('/').includes('..');
    const path = join(root, target);
    if (safe && existsSync(path)) {
      if (!symbol) return { status: 'resolves' };
      if (statSync(path).isDirectory())
        return {
          status: 'not-checked',
          reason: `${target} is a directory; a symbol is checked only in a file`,
        };
      const parts = symbol.split('.');
      if (parts.length > 2)
        return {
          status: 'not-checked',
          reason: `${symbol}: members are checked one level deep`,
        };
      ts ??= loadTypeScript(root);
      if (!('ts' in ts)) return { status: 'not-checked', reason: ts.reason };
      if (!files.has(path)) {
        try {
          files.set(path, declaredSymbols(ts.ts, path));
        } catch (e) {
          return {
            status: 'not-checked',
            reason: `${target} can't be parsed: ${errorMessage(e)}`,
          };
        }
      }
      const members = files.get(path)?.get(parts[0]);
      if (!members)
        return {
          status: 'unresolved',
          reason: `${target} declares no top-level ${parts[0]}`,
        };
      if (parts[1] !== undefined && !members.has(parts[1]))
        return {
          status: 'unresolved',
          reason: `${parts[0]} in ${target} has no member ${parts[1]}`,
        };
      return { status: 'resolves' };
    }
    packages ??= packageDirs(root);
    if (packages.has(target)) {
      return symbol
        ? {
            status: 'not-checked',
            reason: `a symbol in package ${target} is checked only through a file locator`,
          }
        : { status: 'resolves' };
    }
    return {
      status: 'unresolved',
      reason: `${target} is not a file, directory or package under the repository root`,
    };
  };
}
