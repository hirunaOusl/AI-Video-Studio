import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import Ajv from 'ajv';
import * as sceneLibrary from '../src/components/scenes';
import {
  getReusableSceneEntry,
  isReusableSceneId,
  REUSABLE_SCENE_IDS,
  reusableSceneRegistry,
} from '../src/registry/scenes';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const scenesDir = path.join(repoRoot, 'src', 'components', 'scenes');

const expectedScenes = [
  {
    id: 'hook',
    componentName: 'HookScene',
    propsTypeName: 'HookSceneProps',
    fileName: 'HookScene.tsx',
  },
  {
    id: 'title',
    componentName: 'TitleScene',
    propsTypeName: 'TitleSceneProps',
    fileName: 'TitleScene.tsx',
  },
  {
    id: 'text',
    componentName: 'TextScene',
    propsTypeName: 'TextSceneProps',
    fileName: 'TextScene.tsx',
  },
  {
    id: 'image',
    componentName: 'ImageScene',
    propsTypeName: 'ImageSceneProps',
    fileName: 'ImageScene.tsx',
  },
  {
    id: 'split-screen',
    componentName: 'SplitScreenScene',
    propsTypeName: 'SplitScreenSceneProps',
    fileName: 'SplitScreenScene.tsx',
  },
  {
    id: 'comparison',
    componentName: 'ComparisonScene',
    propsTypeName: 'ComparisonSceneProps',
    fileName: 'ComparisonScene.tsx',
  },
  {
    id: 'timeline',
    componentName: 'TimelineScene',
    propsTypeName: 'TimelineSceneProps',
    fileName: 'TimelineScene.tsx',
  },
  {
    id: 'quote',
    componentName: 'QuoteScene',
    propsTypeName: 'QuoteSceneProps',
    fileName: 'QuoteScene.tsx',
  },
  {
    id: 'statistics',
    componentName: 'StatisticsScene',
    propsTypeName: 'StatisticsSceneProps',
    fileName: 'StatisticsScene.tsx',
  },
  {
    id: 'cta',
    componentName: 'CtaScene',
    propsTypeName: 'CtaSceneProps',
    fileName: 'CtaScene.tsx',
  },
] as const;

test('scene registry exposes the 10 stable scene IDs in deterministic order', () => {
  assert.deepEqual(
    [...REUSABLE_SCENE_IDS],
    expectedScenes.map((scene) => scene.id),
  );
  assert.equal(REUSABLE_SCENE_IDS.length, 10);
  assert.deepEqual(Object.keys(reusableSceneRegistry), [...REUSABLE_SCENE_IDS]);
});

test('each scene registry entry maps an ID to a component and matching props schema path', () => {
  for (const scene of expectedScenes) {
    const entry = getReusableSceneEntry(scene.id);

    assert.equal(entry.id, scene.id);
    assert.equal(reusableSceneRegistry[scene.id], entry);
    assert.equal(typeof entry.component, 'function');
    assert.equal(
      entry.propsSchemaPath,
      `contracts/scene-props/${scene.id}.schema.json`,
      `${scene.id} schema path`,
    );
    assert.ok(
      existsSync(path.join(repoRoot, entry.propsSchemaPath)),
      `${scene.id} schema file must exist`,
    );
    assert.equal(isReusableSceneId(scene.id), true);
  }

  assert.equal(isReusableSceneId('not-a-scene'), false);
  assert.throws(
    () => getReusableSceneEntry('not-a-scene'),
    /Unknown reusable scene "not-a-scene"/,
  );
});

test('scene-props directory contains exactly the 10 mapped schema files', () => {
  const schemaFiles = readdirSync(path.join(repoRoot, 'contracts', 'scene-props'))
    .filter((fileName) => fileName.endsWith('.schema.json'))
    .sort();
  const expectedSchemaFiles = expectedScenes
    .map((scene) => `${scene.id}.schema.json`)
    .sort();

  assert.deepEqual(schemaFiles, expectedSchemaFiles);
});

test('each registry schema path points to a strict draft-07 schema that compiles in Ajv', () => {
  for (const scene of expectedScenes) {
    const entry = getReusableSceneEntry(scene.id);
    const schema = JSON.parse(
      readFileSync(path.join(repoRoot, entry.propsSchemaPath), 'utf8'),
    ) as {
      $schema?: unknown;
      type?: unknown;
      additionalProperties?: unknown;
      required?: unknown;
    };

    assert.equal(
      schema.$schema,
      'http://json-schema.org/draft-07/schema#',
      `${scene.id} draft-07`,
    );
    assert.equal(schema.type, 'object', `${scene.id} object type`);
    assert.equal(
      schema.additionalProperties,
      false,
      `${scene.id} additionalProperties`,
    );
    assert.ok(
      Array.isArray(schema.required) && schema.required.length > 0,
      `${scene.id} required properties`,
    );

    try {
      new Ajv({allErrors: true, strict: true}).compile(
        schema as Record<string, unknown>,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      assert.fail(`${scene.id} schema failed to compile: ${message}`);
    }
  }
});

test('scene library barrel exports all 10 components and matching scene files exist', () => {
  const sceneFiles = readdirSync(scenesDir)
    .filter((fileName) => /Scene\.tsx$/.test(fileName))
    .sort();
  const expectedFiles = expectedScenes
    .map((scene) => scene.fileName)
    .sort();

  assert.deepEqual(sceneFiles, expectedFiles);

  for (const scene of expectedScenes) {
    const exported = sceneLibrary[scene.componentName];

    assert.equal(
      typeof exported,
      'function',
      `${scene.componentName} must be exported from the barrel`,
    );
    assert.equal(
      exported,
      getReusableSceneEntry(scene.id).component,
      `${scene.componentName} must reference the same component as the registry`,
    );
  }
});

test('each scene defines an explicit props type and exports it with an explicit FC annotation', () => {
  const barrelSource = readFileSync(path.join(scenesDir, 'index.ts'), 'utf8');

  for (const scene of expectedScenes) {
    const filePath = path.join(scenesDir, scene.fileName);
    const source = readFileSync(filePath, 'utf8');
    const moduleBaseName = scene.fileName.replace(/\.tsx$/, '');

    assert.match(
      source,
      new RegExp(`export type ${scene.propsTypeName} = \\{`),
      `${scene.fileName} must define ${scene.propsTypeName}`,
    );
    assert.match(
      source,
      new RegExp(
        `export const ${scene.componentName}: FC<${scene.propsTypeName}>`,
      ),
      `${scene.fileName} must type ${scene.componentName} with ${scene.propsTypeName}`,
    );
    assert.match(
      barrelSource,
      new RegExp(
        `export type \\{[^}]*\\b${scene.propsTypeName}\\b[^}]*\\} from './${moduleBaseName}';`,
      ),
      `barrel must export ${scene.propsTypeName}`,
    );
    assert.match(
      barrelSource,
      new RegExp(
        `export \\{${scene.componentName}\\} from './${moduleBaseName}';`,
      ),
      `barrel must export ${scene.componentName}`,
    );
  }
});

test('ImageScene uses Remotion Img and staticFile and scenes do not reference remote URLs', () => {
  const imageSource = readFileSync(path.join(scenesDir, 'ImageScene.tsx'), 'utf8');
  assert.match(imageSource, /\bImg\b/);
  assert.match(imageSource, /\bstaticFile\(/);
  assert.doesNotMatch(imageSource, /https?:\/\//);

  for (const scene of expectedScenes) {
    const source = readFileSync(path.join(scenesDir, scene.fileName), 'utf8');
    assert.doesNotMatch(
      source,
      /https?:\/\//,
      `${scene.fileName} must not reference remote URLs`,
    );
  }
});
