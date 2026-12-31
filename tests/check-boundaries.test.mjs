import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBoundaries } from '../scripts/check-boundaries.mjs';

function makeTempProject(files) {
  const root = mkdtempSync(join(tmpdir(), 'railcountry-boundary-test-'));
  mkdirSync(join(root, 'src/core'), { recursive: true });
  mkdirSync(join(root, 'src/scene'), { recursive: true });
  mkdirSync(join(root, 'tests'), { recursive: true });
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(root, relPath);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return root;
}

test('real RailCountry src/core passes boundary check with zero violations and zero cycles', () => {
  const res = checkBoundaries({ repoRoot: process.cwd() });
  assert.equal(res.ok, true, `unexpected violations: ${JSON.stringify(res.violations)}`);
  assert.ok(res.scannedFiles.length >= 10);
});

test('detects cross-layer static import from core into scene and three', () => {
  const root = makeTempProject({
    'src/scene/helper.js': 'export const x = 1;\n',
    'src/core/bad.js': "import { x } from '../scene/helper.js';\nimport * as THREE from 'three';\nexport const y = x + (THREE ? 1 : 0);\n"
  });
  try {
    const res = checkBoundaries({ repoRoot: root });
    assert.equal(res.ok, false);
    const types = res.violations.map(v => v.type).sort();
    assert.deepEqual(types, ['FORBIDDEN_SCENE_DEPENDENCY', 'FORBIDDEN_THREE_DEPENDENCY']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detects cross-layer re-export from core to scene and test modules', () => {
  const root = makeTempProject({
    'src/scene/mesh.js': 'export const m = 1;\n',
    'tests/helper.js': 'export const t = 2;\n',
    'src/core/leak.js': "export { m } from '../scene/mesh.js';\nexport { t } from '../../tests/helper.js';\n"
  });
  try {
    const res = checkBoundaries({ repoRoot: root });
    assert.equal(res.ok, false);
    const types = res.violations.map(v => v.type).sort();
    assert.deepEqual(types, ['FORBIDDEN_SCENE_DEPENDENCY', 'FORBIDDEN_TEST_DEPENDENCY']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detects bidirectional cycle in core and prints full chain', () => {
  const root = makeTempProject({
    'src/core/a.js': "import { b } from './b.js';\nexport const a = b + 1;\n",
    'src/core/b.js': "import { a } from './a.js';\nexport const b = a + 1;\n"
  });
  try {
    const res = checkBoundaries({ repoRoot: root });
    assert.equal(res.ok, false);
    const cyc = res.violations.find(v => v.type === 'CYCLIC_DEPENDENCY');
    assert.ok(cyc, 'expected CYCLIC_DEPENDENCY');
    assert.deepEqual(cyc.chain, ['src/core/a.js', 'src/core/b.js', 'src/core/a.js']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('records dynamic import as uncovered syntax warning', () => {
  const root = makeTempProject({
    'src/core/dyn.js': "export async function load() { return import('./other.js'); }\n",
    'src/core/other.js': 'export const ok = true;\n'
  });
  try {
    const res = checkBoundaries({ repoRoot: root });
    assert.equal(res.ok, true);
    assert.equal(res.uncoveredWarnings.length, 1);
    assert.deepEqual(res.uncoveredWarnings[0].syntax, ['dynamic_import']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
