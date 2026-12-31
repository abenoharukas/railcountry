import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE_EXTS = new Set(['.js', '.mjs', '.cjs']);

// Strip single-line and block comments to avoid false positives in comment text
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

export function extractModuleSpecifiers(source) {
  const clean = stripComments(source);
  const staticImports = [];
  const uncovered = [];

  // Static ES module import / export ... from '...' and side-effect import '...'
  const fromRe = /(?:^|[\s;{}()])(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = fromRe.exec(clean)) !== null) {
    const stmt = m[0].trim();
    const specifier = m[1];
    const kind = stmt.startsWith('export') ? 're-export' : 'import';
    staticImports.push({ kind, specifier });
  }

  // Track uncovered dynamic syntax explicitly
  const dynRe = /\bimport\s*\(/g;
  if (dynRe.test(clean)) {
    uncovered.push('dynamic_import');
  }
  const reqRe = /\brequire\s*\(/g;
  if (reqRe.test(clean)) {
    uncovered.push('commonjs_require');
  }

  return { staticImports, uncovered };
}

function collectFilesRecursive(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = resolve(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectFilesRecursive(full));
    } else if (CODE_EXTS.has(extname(name))) {
      out.push(full);
    }
  }
  return out.sort();
}

function resolveRelativeTarget(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier);
  try {
    if (statSync(base).isFile()) return base;
  } catch { /* try with extensions */ }
  for (const ext of ['.js', '.mjs']) {
    try {
      if (statSync(base + ext).isFile()) return base + ext;
    } catch { /* continue */ }
  }
  try {
    if (statSync(resolve(base, 'index.js')).isFile()) return resolve(base, 'index.js');
  } catch { /* unresolved */ }
  return base;
}

/**
 * Checks module dependency boundaries starting from `coreDir`:
 * - Forbids any static import/re-export into `sceneDir`, `three`, or `testsDir`
 * - Detects any import cycles within `coreDir` with full cycle chains
 * - Records uncovered syntax (dynamic import / require)
 */
export function checkBoundaries({
  repoRoot = process.cwd(),
  coreDir = resolve(repoRoot, 'src/core'),
  sceneDir = resolve(repoRoot, 'src/scene'),
  testsDir = resolve(repoRoot, 'tests')
} = {}) {
  const files = collectFilesRecursive(coreDir);
  const rel = (p) => relative(repoRoot, p).replace(/\\/g, '/');

  const adj = new Map();
  const violations = [];
  const uncoveredWarnings = [];

  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    const { staticImports, uncovered } = extractModuleSpecifiers(src);
    if (uncovered.length > 0) {
      uncoveredWarnings.push({ file: rel(file), syntax: uncovered });
    }

    const deps = [];
    for (const { kind, specifier } of staticImports) {
      if (specifier === 'three' || specifier.startsWith('three/')) {
        violations.push({
          type: 'FORBIDDEN_THREE_DEPENDENCY',
          kind,
          from: rel(file),
          specifier,
          chain: [rel(file), specifier]
        });
        continue;
      }

      if (specifier.startsWith('.')) {
        const target = resolveRelativeTarget(file, specifier);
        const relToScene = relative(sceneDir, target);
        if (!relToScene.startsWith('..') && relToScene !== '') {
          violations.push({
            type: 'FORBIDDEN_SCENE_DEPENDENCY',
            kind,
            from: rel(file),
            target: rel(target),
            specifier,
            chain: [rel(file), rel(target)]
          });
          continue;
        }
        const relToTests = relative(testsDir, target);
        if (!relToTests.startsWith('..') && relToTests !== '') {
          violations.push({
            type: 'FORBIDDEN_TEST_DEPENDENCY',
            kind,
            from: rel(file),
            target: rel(target),
            specifier,
            chain: [rel(file), rel(target)]
          });
          continue;
        }
        deps.push(target);
      }
    }
    adj.set(file, deps);
  }

  // Cycle detection via DFS (report canonical cycles once)
  const visited = new Set();
  const onStack = new Set();
  const stack = [];
  const seenCycles = new Set();

  const dfs = (node) => {
    visited.add(node);
    onStack.add(node);
    stack.push(node);
    for (const next of (adj.get(node) || [])) {
      if (!adj.has(next)) continue;
      if (!visited.has(next)) {
        dfs(next);
      } else if (onStack.has(next)) {
        const startIdx = stack.indexOf(next);
        const cycleNodes = [...stack.slice(startIdx), next].map(rel);
        const key = [...stack.slice(startIdx)].map(rel).sort().join('|');
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          violations.push({
            type: 'CYCLIC_DEPENDENCY',
            kind: 'cycle',
            from: cycleNodes[0],
            chain: cycleNodes
          });
        }
      }
    }
    stack.pop();
    onStack.delete(node);
  };

  for (const file of files) {
    if (!visited.has(file)) dfs(file);
  }

  return {
    ok: violations.length === 0,
    scannedFiles: files.map(rel),
    violations,
    uncoveredWarnings
  };
}

function main() {
  const result = checkBoundaries();
  console.log(`[check-boundaries] scanned ${result.scannedFiles.length} core files`);
  if (result.uncoveredWarnings.length > 0) {
    console.log(`  uncovered syntax (${result.uncoveredWarnings.length}):`);
    for (const w of result.uncoveredWarnings) {
      console.log(`    - ${w.file}: ${w.syntax.join(', ')}`);
    }
  }
  if (result.violations.length > 0) {
    console.error(`[check-boundaries] FAILED with ${result.violations.length} violation(s):`);
    for (const v of result.violations) {
      console.error(`  [${v.type}] (${v.kind}) ${v.chain.join(' -> ')}`);
    }
    process.exit(1);
  }
  console.log('[check-boundaries] PASS: 0 boundary violations, 0 cycles.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
