// Packs the package as it would publish, checks the tarball holds what package.json points to and nothing
// but dist and the package files, then imports and requires every public entry by the package's name.
// Run it after the build.
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = createRequire(import.meta.url)('../package.json');
const temp = mkdtempSync(join(tmpdir(), 'check-package-'));
process.on('exit', () => rmSync(temp, { recursive: true, force: true }));

const problems = [];

try {
  execFileSync('pnpm', ['pack', '--pack-destination', temp], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const tarball = readdirSync(temp).find(file => file.endsWith('.tgz'));
  if (!tarball) throw new Error('pnpm pack wrote no tarball');
  execFileSync('tar', ['-xzf', join(temp, tarball), '-C', temp]);

  // A consumer's node_modules: the unpacked package, and its dependencies and peers from this workspace.
  const modules = join(temp, 'app', 'node_modules');
  mkdirSync(modules, { recursive: true });
  const unpacked = join(modules, manifest.name);
  renameSync(join(temp, 'package'), unpacked);
  const needs = [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ];
  for (const name of needs) {
    symlinkSync(
      realpathSync(join(root, 'node_modules', name)),
      join(modules, name),
    );
  }

  const walk = dir =>
    readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? walk(path) : [relative(unpacked, path)];
    });
  const packed = new Set(walk(unpacked));

  // Every path package.json points to, and the files a published package carries.
  const strings = value =>
    typeof value === 'string'
      ? [value]
      : Object.values(value ?? {}).flatMap(strings);
  const declared = new Set(
    [
      ...strings(manifest.exports),
      ...strings(manifest.typesVersions),
      manifest.main,
      manifest.module,
      manifest.types,
      'package.json',
      'README.md',
      'LICENSE',
    ].map(path => path.replace(/^\.\//, '')),
  );
  for (const path of declared) {
    if (!packed.has(path)) problems.push(`missing from the tarball: ${path}`);
  }
  for (const path of packed) {
    const allowed =
      ['package.json', 'README.md', 'LICENSE'].includes(path) ||
      (path.startsWith('dist/') && !/\.test\.|test-helpers/.test(path));
    if (!allowed) problems.push(`shouldn't be in the tarball: ${path}`);
  }

  // The public value exports of each entry, by both module systems.
  const entries = {
    [manifest.name]: ['createMap', 'querystring'],
    [`${manifest.name}/format/marked`]: [
      'createFormat',
      'default',
      'marked',
      'parse',
      'stringify',
    ],
    [`${manifest.name}/format/plain`]: ['createFormat', 'plain'],
    [`${manifest.name}/format/json`]: ['json'],
  };
  const subpaths = Object.keys(manifest.exports).map(subpath =>
    subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`,
  );
  for (const name of subpaths) {
    if (!(name in entries) && name !== `${manifest.name}/package.json`) {
      problems.push(
        `package.json exports ${name}, which this check doesn't know`,
      );
    }
  }

  const app = join(temp, 'app');
  writeFileSync(
    join(app, 'smoke.mjs'),
    `const entries = ${JSON.stringify(entries)};
const result = {};
for (const name of Object.keys(entries)) {
  const module = await import(name);
  result[name] = Object.keys(module).sort();
}
const { marked } = await import('${manifest.name}/format/marked');
const { plain } = await import('${manifest.name}/format/plain');
const { json } = await import('${manifest.name}/format/json');
for (const format of [marked, plain, json]) {
  const state = { page: 2, tags: ['a', 'b'] };
  if (JSON.stringify(format.parse(format.stringify(state), { initialState: state })) !== JSON.stringify(state)) {
    throw new Error('a format failed to read back what it wrote');
  }
}
const pkg = await import('${manifest.name}/package.json', { with: { type: 'json' } });
result.packageJson = pkg.default.name;
console.log(JSON.stringify(result));
`,
  );
  writeFileSync(
    join(app, 'smoke.cjs'),
    `const entries = ${JSON.stringify(entries)};
const result = {};
for (const name of Object.keys(entries)) {
  result[name] = Object.keys(require(name)).sort();
}
const { querystring } = require('${manifest.name}');
const { createStore } = require('zustand/vanilla');
const store = createStore(querystring(() => ({ page: 1 }), { url: '/?page=:2', key: false }));
if (store.getState().page !== 2) throw new Error('the store did not read its url');
result.packageJson = require('${manifest.name}/package.json').name;
console.log(JSON.stringify(result));
`,
  );

  for (const script of ['smoke.mjs', 'smoke.cjs']) {
    let output;
    try {
      output = execFileSync(process.execPath, [script], {
        cwd: app,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      problems.push(`${script} failed:\n${error.stderr || error.message}`);
      continue;
    }
    const result = JSON.parse(output);
    if (result.packageJson !== manifest.name) {
      problems.push(`${script}: package.json read as ${result.packageJson}`);
    }
    for (const [name, expected] of Object.entries(entries)) {
      if (result[name].join() !== expected.join()) {
        problems.push(
          `${script}: ${name} exports ${result[name].join(', ')}; expected ${expected.join(', ')}`,
        );
      }
    }
  }
} catch (error) {
  problems.push(error.message);
}

if (problems.length) {
  console.error(`check-package: ${problems.length} problem(s)\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(
  `check-package: the tarball holds every declared file and only dist and the package files; ${Object.keys(manifest.exports).length - 1} entries and package.json load by import and require`,
);
