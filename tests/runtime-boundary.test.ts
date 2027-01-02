import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  SyntaxKind,
  type Node,
  type SourceFile,
} from 'typescript/ast';
import {
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isNamedExports,
  isNamedImports,
  isNamespaceExport,
  isNamespaceImport,
  isStringLiteral,
} from 'typescript/ast/is';
import {API} from 'typescript/sync';
import type {ProjectManifest} from '../src/lib/project-manifest';
import {
  isCanonicalProjectManifest,
  isLegacyProjectManifest,
} from '../src/lib/project-manifest';
import {
  isCanonicalProjectManifest as isCanonicalFromValidate,
  isLegacyProjectManifest as isLegacyFromValidate,
} from '../src/lib/validate';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

type RuntimeImportKind =
  | 'import'
  | 'export'
  | 'dynamic-import'
  | 'require'
  | 'import-equals';

type RuntimeImport = {
  kind: RuntimeImportKind;
  specifier: string | null;
};

type UnresolvedRuntimeImport = {
  fromFile: string | null;
  kind: RuntimeImportKind | 'entry' | 'parse';
  specifier: string | null;
};

type RuntimeGraph = {
  files: Set<string>;
  tsFiles: Set<string>;
  externalSpecifiers: Map<string, Set<string>>;
  nonStaticImports: RuntimeImport[];
  unresolved: UnresolvedRuntimeImport[];
};

const ALLOWED_EXTERNAL_ROOTS = new Set(['react', 'remotion']);

const toRelative = (filePath: string): string => {
  return path.relative(repoRoot, filePath).split(path.sep).join('/');
};

const isFile = (filePath: string): boolean => {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
};

const withApi = <T>(callback: (api: API) => T): T => {
  const api = new API({cwd: repoRoot});
  try {
    return callback(api);
  } finally {
    api.close();
  }
};

const withSourceFile = <T>(
  api: API,
  filePath: string,
  sourceText: string | undefined,
  callback: (sourceFile: SourceFile) => T,
): T => {
  const text = sourceText ?? readFileSync(filePath, 'utf8');
  const retained = api.createSourceFile(filePath, text);
  try {
    return callback(retained.sourceFile);
  } finally {
    retained.dispose();
  }
};

type NodeWithChildren = Node & {
  getChildren: (sourceFile?: SourceFile) => readonly Node[];
};

/**
 * Walks every node in the compiler-produced AST, including tokens/list nodes.
 * RemoteNode exposes getChildren() from the TypeScript 7 native compiler API.
 */
const visitAst = (
  node: Node,
  sourceFile: SourceFile,
  visitor: (node: Node) => void,
): void => {
  visitor(node);
  const children = (node as NodeWithChildren).getChildren(sourceFile);
  for (const child of children) {
    visitAst(child, sourceFile, visitor);
  }
};

/**
 * Collects module specifiers that are actual runtime imports/exports.
 * Type-only imports/exports (including inline `type` specifiers) are excluded,
 * matching TypeScript/esbuild elision semantics.
 */
const collectRuntimeImports = (sourceFile: SourceFile): RuntimeImport[] => {
  const imports: RuntimeImport[] = [];

  const add = (kind: RuntimeImportKind, specifier: string | null): void => {
    imports.push({kind, specifier});
  };

  visitAst(sourceFile, sourceFile, (node) => {
    if (isImportDeclaration(node)) {
      const specifier = isStringLiteral(node.moduleSpecifier)
        ? node.moduleSpecifier.text
        : null;
      const clause = node.importClause;

      if (!clause) {
        // Side-effect import: `import './module';`
        add('import', specifier);
        return;
      }

      if (clause.phaseModifier === SyntaxKind.TypeKeyword) {
        // `import type ...`
        return;
      }

      let hasRuntimeBinding = clause.name !== undefined;
      const bindings = clause.namedBindings;

      if (bindings) {
        if (isNamespaceImport(bindings)) {
          hasRuntimeBinding = true;
        } else if (
          isNamedImports(bindings) &&
          bindings.elements.some((element) => !element.isTypeOnly)
        ) {
          hasRuntimeBinding = true;
        }
      }

      if (hasRuntimeBinding) {
        add('import', specifier);
      }
      return;
    }

    if (isExportDeclaration(node)) {
      if (node.moduleSpecifier && !node.isTypeOnly) {
        const specifier = isStringLiteral(node.moduleSpecifier)
          ? node.moduleSpecifier.text
          : null;
        const clause = node.exportClause;

        if (!clause) {
          // `export * from './module';`
          add('export', specifier);
        } else if (isNamespaceExport(clause)) {
          // `export * as ns from './module';`
          add('export', specifier);
        } else if (
          isNamedExports(clause) &&
          clause.elements.some((element) => !element.isTypeOnly)
        ) {
          add('export', specifier);
        }
      }
      return;
    }

    if (isImportEqualsDeclaration(node)) {
      if (
        !node.isTypeOnly &&
        isExternalModuleReference(node.moduleReference)
      ) {
        const expression = node.moduleReference.expression;
        add(
          'import-equals',
          isStringLiteral(expression) ? expression.text : null,
        );
      }
      return;
    }

    if (isCallExpression(node)) {
      if (node.expression.kind === SyntaxKind.ImportKeyword) {
        const argument = node.arguments[0];
        add(
          'dynamic-import',
          argument && isStringLiteral(argument) ? argument.text : null,
        );
      } else if (
        isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        node.arguments.length > 0
      ) {
        const argument = node.arguments[0];
        add(
          'require',
          argument && isStringLiteral(argument) ? argument.text : null,
        );
      }
    }
  });

  return imports;
};

const readRuntimeImports = (
  api: API,
  filePath: string,
  sourceText?: string,
): RuntimeImport[] => {
  return withSourceFile(api, filePath, sourceText, collectRuntimeImports);
};

const resolveRelativeSpecifier = (
  fromFile: string,
  specifier: string,
): string | null => {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.json`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  return candidates.find((candidate) => isFile(candidate)) ?? null;
};

const packageRoot = (specifier: string): string => {
  if (specifier.startsWith('@')) {
    return specifier.split('/').slice(0, 2).join('/');
  }
  return specifier.split('/')[0] ?? specifier;
};

const traceRuntimeGraph = (entryFile: string): RuntimeGraph => {
  return withApi((api) => {
    const absoluteEntry = path.resolve(entryFile);
    const files = new Set<string>();
    const tsFiles = new Set<string>();
    const externalSpecifiers = new Map<string, Set<string>>();
    const nonStaticImports: RuntimeImport[] = [];
    const unresolved: UnresolvedRuntimeImport[] = [];
    const queue: string[] = [];

    if (isFile(absoluteEntry)) {
      queue.push(absoluteEntry);
    } else {
      unresolved.push({
        fromFile: null,
        kind: 'entry',
        specifier: toRelative(absoluteEntry),
      });
    }

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current || files.has(current)) {
        continue;
      }
      files.add(current);

      if (current.endsWith('.json')) {
        continue;
      }
      if (!current.endsWith('.ts') && !current.endsWith('.tsx')) {
        continue;
      }

      tsFiles.add(current);

      let runtimeImports: RuntimeImport[];
      try {
        runtimeImports = readRuntimeImports(api, current);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        unresolved.push({
          fromFile: current,
          kind: 'parse',
          specifier: message,
        });
        continue;
      }

      for (const runtimeImport of runtimeImports) {
        const {kind, specifier} = runtimeImport;

        if (
          kind === 'dynamic-import' ||
          kind === 'require' ||
          kind === 'import-equals'
        ) {
          nonStaticImports.push(runtimeImport);
        }

        if (specifier === null) {
          unresolved.push({fromFile: current, kind, specifier: null});
          continue;
        }

        if (specifier.startsWith('.')) {
          const resolved = resolveRelativeSpecifier(current, specifier);
          if (!resolved) {
            unresolved.push({fromFile: current, kind, specifier});
            continue;
          }
          if (!files.has(resolved)) {
            queue.push(resolved);
          }
        } else {
          const root = packageRoot(specifier);
          let specifiers = externalSpecifiers.get(root);
          if (!specifiers) {
            specifiers = new Set<string>();
            externalSpecifiers.set(root, specifiers);
          }
          specifiers.add(specifier);
        }
      }
    }

    return {
      files,
      tsFiles,
      externalSpecifiers,
      nonStaticImports,
      unresolved,
    };
  });
};

test('manifest guards are mutually exclusive and re-exported from validate', () => {
  const base = {
    slug: 'demo',
    title: 'Demo',
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'Demo',
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 30,
  };

  const legacy: ProjectManifest = {
    ...base,
    scenePlan: 'scene-plan.json',
  };
  const canonical: ProjectManifest = {
    ...base,
    script: 'script.json',
  };
  const both = {
    ...base,
    scenePlan: 'scene-plan.json',
    script: 'script.json',
  } as unknown as ProjectManifest;
  const neither = {...base} as unknown as ProjectManifest;

  assert.equal(isLegacyProjectManifest(legacy), true);
  assert.equal(isCanonicalProjectManifest(legacy), false);
  assert.equal(isLegacyProjectManifest(canonical), false);
  assert.equal(isCanonicalProjectManifest(canonical), true);
  assert.equal(isLegacyProjectManifest(both), false);
  assert.equal(isCanonicalProjectManifest(both), false);
  assert.equal(isLegacyProjectManifest(neither), false);
  assert.equal(isCanonicalProjectManifest(neither), false);

  assert.equal(isLegacyFromValidate, isLegacyProjectManifest);
  assert.equal(isCanonicalFromValidate, isCanonicalProjectManifest);

  const legacyWithNonString = {
    ...base,
    scenePlan: 123,
  } as unknown as ProjectManifest;
  const canonicalWithNonString = {
    ...base,
    script: 123,
  } as unknown as ProjectManifest;
  assert.equal(isLegacyProjectManifest(legacyWithNonString), false);
  assert.equal(isCanonicalProjectManifest(canonicalWithNonString), false);

  const describe = (project: ProjectManifest): string => {
    if (isLegacyProjectManifest(project)) {
      return `legacy:${project.scenePlan}`;
    }
    if (isCanonicalProjectManifest(project)) {
      return `canonical:${project.script}`;
    }
    return 'unrecognized';
  };

  assert.equal(describe(legacy), 'legacy:scene-plan.json');
  assert.equal(describe(canonical), 'canonical:script.json');
  assert.equal(describe(both), 'unrecognized');
  assert.equal(describe(neither), 'unrecognized');
});

test('runtime import collector distinguishes type-only imports/exports from runtime imports', () => {
  const syntheticSource = `
import type {TypeOnly} from './type-only';
import {type NamedType, runtimeValue} from './mixed-import';
import {type AllType} from './all-type-named';
import {type AlsoAllType} from './all-type-import';
import defaultValue from './default-import';
import * as namespaceValue from './namespace-import';
import './side-effect';
import equalsValue = require('./import-equals');
export type {ExportedType} from './type-export';
export {type ExportedNamedType, runtimeThing} from './mixed-export';
export {type OnlyType} from './all-type-export';
export type * from './type-star-export';
export * from './star-export';
export * as namespaceExport from './namespace-export';
const lazy = import('./dynamic-import');
const required = require('./required');
`;

  const runtimeImports = withApi((api) =>
    readRuntimeImports(api, 'synthetic.ts', syntheticSource),
  );
  const specifiers = runtimeImports
    .map((runtimeImport) => runtimeImport.specifier)
    .sort();

  assert.deepEqual(specifiers, [
    './default-import',
    './dynamic-import',
    './import-equals',
    './mixed-export',
    './mixed-import',
    './namespace-export',
    './namespace-import',
    './required',
    './side-effect',
    './star-export',
  ]);

  const kindBySpecifier = Object.fromEntries(
    runtimeImports.map((runtimeImport) => [
      runtimeImport.specifier,
      runtimeImport.kind,
    ]),
  );
  assert.equal(kindBySpecifier['./mixed-import'], 'import');
  assert.equal(kindBySpecifier['./mixed-export'], 'export');
  assert.equal(kindBySpecifier['./dynamic-import'], 'dynamic-import');
  assert.equal(kindBySpecifier['./required'], 'require');
  assert.equal(kindBySpecifier['./import-equals'], 'import-equals');

  for (const excluded of [
    './type-only',
    './all-type-named',
    './all-type-import',
    './type-export',
    './all-type-export',
    './type-star-export',
  ]) {
    assert.equal(
      specifiers.includes(excluded),
      false,
      `type-only module must be excluded: ${excluded}`,
    );
  }
});

test('project-manifest.ts has zero runtime imports and only a type-only import', () => {
  const filePath = path.join(repoRoot, 'src/lib/project-manifest.ts');

  withApi((api) => {
    withSourceFile(api, filePath, undefined, (sourceFile) => {
      assert.deepEqual(collectRuntimeImports(sourceFile), []);

      const importDeclarations = sourceFile.statements.filter(
        isImportDeclaration,
      );
      assert.equal(importDeclarations.length, 1);
      assert.equal(
        importDeclarations[0]?.importClause?.phaseModifier,
        SyntaxKind.TypeKeyword,
      );
    });
  });

  const graph = traceRuntimeGraph(filePath);
  assert.deepEqual(
    [...graph.files].map(toRelative),
    ['src/lib/project-manifest.ts'],
  );
  assert.equal(graph.externalSpecifiers.size, 0);
  assert.deepEqual(graph.unresolved, []);
  assert.deepEqual(graph.nonStaticImports, []);
});

test('resolve-plan.ts only runtime-imports timing.ts', () => {
  const filePath = path.join(repoRoot, 'src/lib/resolve-plan.ts');

  const runtimeImports = withApi((api) => readRuntimeImports(api, filePath));
  assert.deepEqual(
    runtimeImports.map((runtimeImport) => runtimeImport.specifier).sort(),
    ['./timing'],
  );

  const graph = traceRuntimeGraph(filePath);
  assert.deepEqual(
    [...graph.files].map(toRelative).sort(),
    ['src/lib/resolve-plan.ts', 'src/lib/timing.ts'],
  );
  assert.equal(graph.externalSpecifiers.size, 0);
  assert.deepEqual(graph.unresolved, []);
  assert.deepEqual(graph.nonStaticImports, []);
  assert.equal(
    graph.files.has(path.join(repoRoot, 'src/lib/project-manifest.ts')),
    false,
    'type-only project-manifest import must not be traversed as runtime',
  );
});

test('browser runtime entry traces only browser-safe runtime imports', () => {
  const graph = traceRuntimeGraph(path.join(repoRoot, 'src/index.ts'));

  assert.deepEqual(graph.unresolved, []);
  assert.deepEqual(graph.nonStaticImports, []);

  const externalRoots = [...graph.externalSpecifiers.keys()].sort();
  const unexpectedRoots = externalRoots.filter(
    (root) => !ALLOWED_EXTERNAL_ROOTS.has(root),
  );
  assert.deepEqual(
    unexpectedRoots,
    [],
    `Unexpected external runtime packages: ${unexpectedRoots.join(', ')}`,
  );
  assert.ok(externalRoots.includes('react'));
  assert.ok(externalRoots.includes('remotion'));

  const externalSpecifiers = [...graph.externalSpecifiers.values()].flatMap(
    (specifiers) => [...specifiers],
  );
  for (const specifier of externalSpecifiers) {
    assert.equal(
      specifier === 'ajv' || specifier.startsWith('ajv/'),
      false,
      `Ajv must not be reachable: ${specifier}`,
    );
    assert.equal(
      specifier.startsWith('node:'),
      false,
      `Node builtin must not be reachable: ${specifier}`,
    );
    assert.equal(
      ['fs', 'path', 'url', 'fs/promises'].includes(specifier),
      false,
      `Node builtin must not be reachable: ${specifier}`,
    );
  }

  const relativeFiles = [...graph.files].map(toRelative);
  for (const expected of [
    'src/index.ts',
    'src/Root.tsx',
    'src/compositions/ProjectComposition.tsx',
    'src/registry/projects.ts',
    'src/registry/build-project-registry.ts',
    'src/registry/projects.generated.ts',
    'src/registry/scenes.ts',
    'src/registry/styles.ts',
    'src/registry/templates.ts',
    'src/lib/resolve-plan.ts',
    'src/lib/timing.ts',
    'src/lib/theme.ts',
    'src/lib/animation.ts',
  ]) {
    assert.ok(
      relativeFiles.includes(expected),
      `expected runtime file: ${expected}`,
    );
  }

  for (const forbidden of [
    'src/lib/validate.ts',
    'src/lib/validate-script.ts',
    'scripts/lib/project-discovery.ts',
    'scripts/lib/project-registry-generator.ts',
    'scripts/sync-projects.ts',
  ]) {
    assert.equal(
      relativeFiles.includes(forbidden),
      false,
      `module must not be reachable at runtime: ${forbidden}`,
    );
  }
  assert.equal(
    relativeFiles.some((file) => file.includes('project-discovery')),
    false,
    'runtime must not depend on filesystem discovery',
  );
  assert.equal(
    relativeFiles.some((file) => file.startsWith('scripts/')),
    false,
    'scripts/ must not be reachable at runtime',
  );
  assert.equal(
    relativeFiles.some((file) => file.startsWith('node_modules/')),
    false,
    'node_modules must not be traversed as runtime source files',
  );

  // JSON project data is a runtime leaf import of the current static registry.
  assert.ok(
    graph.files.has(
      path.join(repoRoot, 'projects/demo-explainer/project.json'),
    ),
    'JSON project imports should be traversed as runtime leaves',
  );
});

test('project discovery runtime graph cannot reach browser project registry or compositions', () => {
  const discoveryEntry = path.join(
    repoRoot,
    'scripts/lib/project-discovery.ts',
  );
  const graph = traceRuntimeGraph(discoveryEntry);

  // The only non-literal runtime import is the deferred local-scene loader
  // (`import(pathToFileURL(...).href)`) in project-discovery.ts.
  const deferredLocalSceneLoads = graph.unresolved.filter(
    (entry) =>
      entry.kind === 'dynamic-import' &&
      entry.specifier === null &&
      entry.fromFile === discoveryEntry,
  );
  assert.equal(deferredLocalSceneLoads.length, 1);
  assert.deepEqual(
    graph.unresolved.filter(
      (entry) => !deferredLocalSceneLoads.includes(entry),
    ),
    [],
  );
  assert.deepEqual(
    graph.nonStaticImports.map((entry) => [entry.kind, entry.specifier]),
    [['dynamic-import', null]],
  );

  for (const externalRoot of ['ajv', 'node:fs', 'node:path', 'node:url']) {
    assert.equal(
      graph.externalSpecifiers.has(externalRoot),
      true,
      `expected discovery runtime dependency: ${externalRoot}`,
    );
  }

  const relativeFiles = [...graph.files].map(toRelative);
  for (const expected of [
    'scripts/lib/project-discovery.ts',
    'scripts/lib/validate-project.ts',
    'scripts/lib/project-files.ts',
    'src/registry/scenes.ts',
    'src/lib/project-manifest.ts',
    'src/lib/validate.ts',
    'src/lib/validate-script.ts',
    'src/lib/resolve-plan.ts',
    'src/lib/timing.ts',
  ]) {
    assert.ok(
      relativeFiles.includes(expected),
      `expected discovery runtime file: ${expected}`,
    );
  }

  for (const forbidden of [
    'src/registry/projects.ts',
    'src/registry/projects.generated.ts',
    'src/Root.tsx',
    'src/compositions/ProjectComposition.tsx',
  ]) {
    assert.equal(
      relativeFiles.includes(forbidden),
      false,
      `discovery runtime graph must not reach: ${forbidden}`,
    );
  }

  assert.equal(
    relativeFiles.some((file) => file.startsWith('projects/')),
    false,
    'discovery runtime graph must not statically import project data or local scene modules',
  );
});

test('registry sync runtime graph cannot reach runtime or generated project registry', () => {
  const syncEntry = path.join(repoRoot, 'scripts/sync-projects.ts');
  const discoveryEntry = path.join(
    repoRoot,
    'scripts/lib/project-discovery.ts',
  );
  const graph = traceRuntimeGraph(syncEntry);

  const deferredLocalSceneLoads = graph.unresolved.filter(
    (entry) =>
      entry.kind === 'dynamic-import' &&
      entry.specifier === null &&
      entry.fromFile === discoveryEntry,
  );
  assert.equal(deferredLocalSceneLoads.length, 1);
  assert.deepEqual(
    graph.unresolved.filter(
      (entry) => !deferredLocalSceneLoads.includes(entry),
    ),
    [],
  );

  const relativeFiles = [...graph.files].map(toRelative);
  for (const expected of [
    'scripts/sync-projects.ts',
    'scripts/lib/project-registry-generator.ts',
    'scripts/lib/project-discovery.ts',
    'scripts/lib/validate-project.ts',
    'src/registry/scenes.ts',
  ]) {
    assert.ok(
      relativeFiles.includes(expected),
      `expected sync runtime file: ${expected}`,
    );
  }

  for (const forbidden of [
    'src/registry/projects.ts',
    'src/registry/projects.generated.ts',
    'src/Root.tsx',
    'src/compositions/ProjectComposition.tsx',
  ]) {
    assert.equal(
      relativeFiles.includes(forbidden),
      false,
      `sync runtime graph must not reach: ${forbidden}`,
    );
  }

  assert.equal(
    relativeFiles.some((file) => file.startsWith('projects/')),
    false,
    'sync runtime graph must not statically import project data or local scene modules',
  );
});

test('generated project registry runtime graph stays browser-safe and data-only', () => {
  const graph = traceRuntimeGraph(
    path.join(repoRoot, 'src/registry/projects.generated.ts'),
  );

  assert.deepEqual(graph.unresolved, []);
  assert.deepEqual(graph.nonStaticImports, []);

  const unexpectedRoots = [...graph.externalSpecifiers.keys()].filter(
    (root) => !ALLOWED_EXTERNAL_ROOTS.has(root),
  );
  assert.deepEqual(
    unexpectedRoots,
    [],
    `generated registry must only reach react/remotion externally, found: ${unexpectedRoots.join(', ')}`,
  );

  const relativeFiles = [...graph.files].map(toRelative);
  for (const expected of [
    'src/registry/projects.generated.ts',
    'projects/demo-explainer/project.json',
    'projects/demo-explainer/scene-plan.json',
    'projects/demo-explainer/scenes/index.ts',
  ]) {
    assert.ok(
      relativeFiles.includes(expected),
      `expected generated registry runtime file: ${expected}`,
    );
  }

  for (const forbidden of [
    'src/registry/projects.ts',
    'src/Root.tsx',
    'src/compositions/ProjectComposition.tsx',
    'src/lib/validate.ts',
    'src/lib/validate-script.ts',
  ]) {
    assert.equal(
      relativeFiles.includes(forbidden),
      false,
      `generated registry runtime graph must not reach: ${forbidden}`,
    );
  }

  assert.equal(
    relativeFiles.some((file) => file.startsWith('scripts/')),
    false,
    'generated registry must not reach Node-side scripts',
  );
});

test('Studio client runtime graph stays browser-safe and separate from server code', () => {
  const graph = traceRuntimeGraph(
    path.join(repoRoot, 'studio/client/main.tsx'),
  );

  assert.deepEqual(graph.unresolved, []);
  assert.deepEqual(graph.nonStaticImports, []);

  const allowedStudioClientRoots = new Set([
    'react',
    'react-dom',
    'remotion',
    '@remotion/player',
  ]);
  const unexpectedRoots = [...graph.externalSpecifiers.keys()].filter(
    (root) => !allowedStudioClientRoots.has(root),
  );
  assert.deepEqual(
    unexpectedRoots,
    [],
    `Studio client must only reach browser runtime packages, found: ${unexpectedRoots.join(', ')}`,
  );
  assert.ok(graph.externalSpecifiers.has('react'));
  assert.ok(graph.externalSpecifiers.has('react-dom'));
  assert.ok(graph.externalSpecifiers.has('remotion'));
  assert.ok(graph.externalSpecifiers.has('@remotion/player'));

  const externalSpecifiers = [...graph.externalSpecifiers.values()].flatMap(
    (specifiers) => [...specifiers],
  );
  for (const specifier of externalSpecifiers) {
    assert.equal(
      specifier === 'ajv' || specifier.startsWith('ajv/'),
      false,
      `Ajv must not be reachable from the Studio client: ${specifier}`,
    );
    assert.equal(
      specifier.startsWith('node:'),
      false,
      `Node builtin must not be reachable from the Studio client: ${specifier}`,
    );
    assert.equal(
      ['fs', 'path', 'url', 'fs/promises', 'http', 'crypto'].includes(
        specifier,
      ),
      false,
      `Node builtin must not be reachable from the Studio client: ${specifier}`,
    );
  }

  const relativeFiles = [...graph.files].map(toRelative);
  for (const expected of [
    'studio/client/main.tsx',
    'studio/client/App.tsx',
    'studio/client/components/Dashboard.tsx',
    'studio/client/components/StudioAiWorkflow.tsx',
    'studio/client/components/ProjectWorkspace.tsx',
    'studio/client/components/ProjectPreview.tsx',
    'studio/client/components/ImageAssetPicker.tsx',
    'studio/client/components/ImageVisualControls.tsx',
    'studio/client/components/StudioTimelineEditor.tsx',
    'studio/client/components/StudioOverlayEditor.tsx',
    'studio/client/components/StudioAssetManager.tsx',
    'studio/client/components/StudioAudioEditor.tsx',
    'studio/client/components/StudioExportPanel.tsx',
    'studio/client/studio-image-assets.ts',
    'studio/client/styles.css',
    'studio/shared/assets.ts',
    'studio/shared/studio-preview.ts',
    'studio/shared/slug.ts',
    'src/compositions/ProjectComposition.tsx',
    'src/compositions/StudioComposition.tsx',
    'src/registry/projects.ts',
    'src/registry/projects.generated.ts',
  ]) {
    assert.ok(
      relativeFiles.includes(expected),
      `expected Studio client runtime file: ${expected}`,
    );
  }

  for (const forbidden of [
    'studio/server/server.ts',
    'studio/server/projects.ts',
    'studio/server/sanitize.ts',
    'studio/server/client-bundle.ts',
    'scripts/lib/project-discovery.ts',
    'scripts/lib/validate-project.ts',
    'src/lib/validate.ts',
    'src/lib/validate-script.ts',
  ]) {
    assert.equal(
      relativeFiles.includes(forbidden),
      false,
      `Studio client runtime graph must not reach: ${forbidden}`,
    );
  }
  assert.equal(
    relativeFiles.some((file) => file.startsWith('studio/server/')),
    false,
    'Studio client must not reach server-only modules',
  );
  assert.equal(
    relativeFiles.some((file) => file.startsWith('scripts/')),
    false,
    'Studio client must not reach Node-side scripts',
  );
});

test('Studio autosave and recovery helpers stay browser-safe and Node/server-free', () => {
  const expectedFilesByEntry: Readonly<Record<string, readonly string[]>> = {
    'studio/client/studio-autosave.ts': [
      'studio/client/studio-autosave.ts',
      'studio/client/studio-editor.ts',
      'studio/client/studio-scene-props.ts',
    ],
    'studio/client/studio-recovery.ts': [
      'studio/client/studio-recovery.ts',
      'studio/client/studio-autosave.ts',
      'studio/client/studio-editor.ts',
      'studio/client/studio-scene-props.ts',
      'studio/shared/slug.ts',
      'studio/shared/studio-timeline.ts',
    ],
    'studio/client/studio-history.ts': [
      'studio/client/studio-history.ts',
      'studio/client/studio-autosave.ts',
      'studio/client/studio-editor.ts',
      'studio/client/studio-scene-props.ts',
    ],
    'studio/client/studio-scene-props.ts': [
      'studio/client/studio-scene-props.ts',
    ],
    'studio/client/studio-image-assets.ts': [
      'studio/client/studio-image-assets.ts',
      'studio/shared/assets.ts',
      'studio/shared/slug.ts',
    ],
  };
  for (const [relativeEntry, expectedFiles] of Object.entries(
    expectedFilesByEntry,
  )) {
    const graph = traceRuntimeGraph(
      path.join(repoRoot, relativeEntry),
    );
    assert.deepEqual(graph.unresolved, [], relativeEntry);
    assert.deepEqual(graph.nonStaticImports, [], relativeEntry);
    assert.equal(
      graph.externalSpecifiers.size,
      0,
      `${relativeEntry} must not import external runtime packages`,
    );
    const relativeFiles = [...graph.files].map(toRelative);
    for (const expected of expectedFiles) {
      assert.ok(
        relativeFiles.includes(expected),
        `expected ${relativeEntry} runtime file: ${expected}`,
      );
    }
    for (const forbidden of [
      'studio/server/server.ts',
      'studio/server/projects.ts',
      'studio/server/sanitize.ts',
      'studio/server/studio-store.ts',
      'studio/server/studio-document-validation.ts',
      'scripts/lib/project-discovery.ts',
      'scripts/lib/validate-project.ts',
      'src/lib/validate.ts',
      'src/lib/validate-script.ts',
    ]) {
      assert.equal(
        relativeFiles.includes(forbidden),
        false,
        `${relativeEntry} runtime graph must not reach: ${forbidden}`,
      );
    }
    assert.equal(
      relativeFiles.some((file) => file.startsWith('studio/server/')),
      false,
      `${relativeEntry} must not reach server-only modules`,
    );
    assert.equal(
      relativeFiles.some((file) => file.startsWith('scripts/')),
      false,
      `${relativeEntry} must not reach Node-side scripts`,
    );
    assert.equal(
      relativeFiles.some((file) => file.startsWith('node_modules/')),
      false,
      `${relativeEntry} must not traverse node_modules`,
    );
  }
});

test('Studio shared API types are type-only and Studio server graph stays server-side', () => {
  const sharedApiPath = path.join(repoRoot, 'studio/shared/api.ts');
  assert.deepEqual(
    withApi((api) => readRuntimeImports(api, sharedApiPath)),
    [],
  );
  const sharedSlugPath = path.join(repoRoot, 'studio/shared/slug.ts');
  assert.deepEqual(
    withApi((api) => readRuntimeImports(api, sharedSlugPath)),
    [],
  );

  const serverEntry = path.join(repoRoot, 'studio/server/server.ts');
  const graph = traceRuntimeGraph(serverEntry);
  const discoveryEntry = path.join(
    repoRoot,
    'scripts/lib/project-discovery.ts',
  );

  const deferredLocalSceneLoads = graph.unresolved.filter(
    (entry) =>
      entry.kind === 'dynamic-import' &&
      entry.specifier === null &&
      entry.fromFile === discoveryEntry,
  );
  assert.equal(deferredLocalSceneLoads.length, 1);
  assert.deepEqual(
    graph.unresolved.filter(
      (entry) => !deferredLocalSceneLoads.includes(entry),
    ),
    [],
  );

  for (const externalRoot of [
    'node:http',
    'node:path',
    'node:url',
    'esbuild',
    'react',
    'remotion',
  ]) {
    assert.equal(
      graph.externalSpecifiers.has(externalRoot),
      true,
      `expected Studio server runtime dependency: ${externalRoot}`,
    );
  }
  assert.equal(graph.externalSpecifiers.has('@remotion/player'), false);

  const relativeFiles = [...graph.files].map(toRelative);
  for (const expected of [
    'studio/server/server.ts',
    'studio/server/assets.ts',
    'studio/server/ai-workflow.ts',
    'studio/server/render-jobs.ts',
    'studio/server/studio-publish.ts',
    'studio/server/projects.ts',
    'studio/server/sanitize.ts',
    'studio/server/client-bundle.ts',
    'studio/shared/assets.ts',
    'studio/shared/slug.ts',
    'scripts/lib/project-discovery.ts',
    'scripts/lib/ai/ai-config.ts',
    'scripts/sync-projects.ts',
  ]) {
    assert.ok(
      relativeFiles.includes(expected),
      `expected Studio server runtime file: ${expected}`,
    );
  }

  for (const forbidden of [
    'studio/client/main.tsx',
    'studio/client/App.tsx',
    'src/registry/projects.ts',
    'src/registry/projects.generated.ts',
    'src/Root.tsx',
    'src/compositions/ProjectComposition.tsx',
  ]) {
    assert.equal(
      relativeFiles.includes(forbidden),
      false,
      `Studio server runtime graph must not reach client/composition modules: ${forbidden}`,
    );
  }
  assert.equal(
    relativeFiles.some((file) => file.startsWith('studio/client/')),
    false,
    'Studio server must not import client-only modules',
  );
});

test('Studio shared timeline engine stays browser-safe and Node-free', () => {
  const documentPath = path.join(repoRoot, 'studio/shared/studio-document.ts');
  assert.deepEqual(
    withApi((api) => readRuntimeImports(api, documentPath)),
    [],
  );

  const timelinePath = path.join(repoRoot, 'studio/shared/studio-timeline.ts');
  const graph = traceRuntimeGraph(timelinePath);
  assert.deepEqual(graph.unresolved, []);
  assert.deepEqual(graph.nonStaticImports, []);
  assert.equal(graph.externalSpecifiers.size, 0);
  assert.deepEqual(
    [...graph.files].map(toRelative).sort(),
    [
      'studio/shared/studio-timeline.ts',
      'studio/shared/studio-motion.ts',
      'studio/shared/studio-preview.ts',
    ].sort(),
  );
});

test('Studio shared image asset helpers stay browser-safe and Node-free', () => {
  const assetsPath = path.join(repoRoot, 'studio/shared/assets.ts');
  const graph = traceRuntimeGraph(assetsPath);
  assert.deepEqual(graph.unresolved, []);
  assert.deepEqual(graph.nonStaticImports, []);
  assert.equal(graph.externalSpecifiers.size, 0);
  assert.deepEqual(
    [...graph.files].map(toRelative).sort(),
    ['studio/shared/assets.ts', 'studio/shared/slug.ts'].sort(),
  );

  const previewPath = path.join(repoRoot, 'studio/shared/studio-preview.ts');
  const previewGraph = traceRuntimeGraph(previewPath);
  assert.deepEqual(previewGraph.unresolved, []);
  assert.deepEqual(previewGraph.nonStaticImports, []);
  assert.equal(previewGraph.externalSpecifiers.size, 0);
  assert.deepEqual(
    [...previewGraph.files].map(toRelative).sort(),
    ['studio/shared/studio-preview.ts'],
  );

  const renderPath = path.join(repoRoot, 'studio/shared/studio-render.ts');
  const renderGraph = traceRuntimeGraph(renderPath);
  assert.deepEqual(renderGraph.unresolved, []);
  assert.deepEqual(renderGraph.nonStaticImports, []);
  assert.equal(renderGraph.externalSpecifiers.size, 0);
  assert.deepEqual(
    [...renderGraph.files].map(toRelative).sort(),
    ['studio/shared/studio-preview.ts', 'studio/shared/studio-render.ts'].sort(),
  );
});
