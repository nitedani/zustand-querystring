// Checks the import graph of src: no cycles, and no module reaching one its layer must not.
// Edges are every literal import and export-from, type-only ones included.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');

const isTest = file =>
  /\.test\.tsx?$/.test(file) || file === 'browser-test-helpers.tsx';

const walk = dir =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });

const production = walk(src)
  .map(path => relative(src, path))
  .filter(file => /\.tsx?$/.test(file) && !isTest(file.split('/').pop()))
  .sort();

// A relative specifier names a file in src; a bare one names its package.
const target = (from, specifier) => {
  if (!specifier.startsWith('.')) {
    const parts = specifier.split('/');
    return {
      pkg: parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0],
    };
  }
  const base = join(dirname(join(src, from)), specifier).replace(/\.js$/, '');
  const file = ['.ts', '.tsx'].map(ext => base + ext).find(existsSync);
  if (!file)
    problems.push(`${from} imports "${specifier}", which isn't a file in src`);
  return { file: file ? relative(src, file) : specifier };
};

const nodeOf = to => to.file ?? to.pkg;

const problems = [];

const edges = new Map(
  production.map(file => {
    const { importedFiles } = ts.preProcessFile(
      readFileSync(join(src, file), 'utf8'),
      true,
      true,
    );
    return [
      file,
      importedFiles.map(({ fileName }) => nodeOf(target(file, fileName))),
    ];
  }),
);

for (const [file, deps] of edges) {
  for (const dep of deps) {
    if (dep.includes('.') && isTest(dep.split('/').pop())) {
      problems.push(`${file} imports the test file ${dep}`);
    }
  }
}

// Cycles: a depth-first walk that meets a module still on its stack.
const state = new Map();
const visit = (file, stack) => {
  state.set(file, 'open');
  for (const dep of edges.get(file) ?? []) {
    if (!edges.has(dep)) continue;
    if (state.get(dep) === 'open') {
      problems.push(
        `cycle: ${[...stack.slice(stack.indexOf(dep)), dep].join(' -> ')}`,
      );
    } else if (!state.has(dep)) {
      visit(dep, [...stack, dep]);
    }
  }
  state.set(file, 'done');
};
for (const file of edges.keys()) if (!state.has(file)) visit(file, [file]);

// The path from a module to everything it reaches, directly or through others.
const pathsFrom = file => {
  const paths = new Map([[file, [file]]]);
  const queue = [file];
  while (queue.length) {
    const current = queue.shift();
    for (const dep of edges.get(current) ?? []) {
      if (paths.has(dep)) continue;
      paths.set(dep, [...paths.get(current), dep]);
      if (edges.has(dep)) queue.push(dep);
    }
  }
  paths.delete(file);
  return paths;
};

const core = [
  'middleware.ts',
  'browser.ts',
  'state.ts',
  'href.ts',
  'changes.ts',
  'query.ts',
];
const formats = production.filter(file => file.startsWith('format/'));
const internal = new Set(production);

// Each rule: the modules it covers, and what none of them may reach.
const rules = [
  { from: formats, never: [...core, 'zustand', 'lodash-es'] },
  {
    from: ['query.ts'],
    never: [
      'browser.ts',
      'state.ts',
      'href.ts',
      'changes.ts',
      'middleware.ts',
      'zustand',
      'lodash-es',
    ],
  },
  {
    from: ['changes.ts'],
    never: [
      'browser.ts',
      'state.ts',
      'href.ts',
      'query.ts',
      'middleware.ts',
      'zustand',
    ],
  },
  {
    from: ['state.ts'],
    never: ['browser.ts', 'href.ts', 'middleware.ts', 'zustand'],
  },
  { from: ['href.ts'], never: ['browser.ts', 'middleware.ts', 'zustand'] },
  { from: ['browser.ts'], never: ['middleware.ts', 'href.ts'] },
  { from: ['index.ts'], never: ['format/plain.ts', 'format/json.ts'] },
];

for (const file of ['own.ts', 'format/types.ts', 'format/decode.ts']) {
  if (!edges.has(file))
    problems.push(`${file} is named by a rule but isn't in src`);
  for (const dep of edges.get(file) ?? []) {
    if (internal.has(dep))
      problems.push(`${file} must import nothing from src: it imports ${dep}`);
  }
}

for (const { from, never } of rules) {
  for (const file of from) {
    if (!edges.has(file)) {
      problems.push(`${file} is named by a rule but isn't in src`);
      continue;
    }
    const reached = pathsFrom(file);
    for (const banned of never) {
      if (banned === file || !reached.has(banned)) continue;
      const kind = internal.has(banned) ? '' : 'the package ';
      problems.push(
        `${file} must not reach ${kind}${banned}: ${reached.get(banned).join(' -> ')}`,
      );
    }
  }
}

if (problems.length) {
  console.error(`check-imports: ${problems.length} problem(s) in src\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(
  `check-imports: ${production.length} modules, ${[...edges.values()].flat().length} imports, no cycles, every layer rule holds`,
);
