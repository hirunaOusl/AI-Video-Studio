import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  loadProjectPlanSource,
  loadReusableSceneCatalog,
  resolveProjectRelativePath,
} from '../scripts/lib/project-files';
import {validateRegisteredProject} from '../scripts/lib/project-discovery';
import {validateProjectDirectory} from '../scripts/lib/validate-project';
import {
  REUSABLE_SCENE_IDS,
  reusableSceneRegistry,
} from '../src/registry/scenes';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const readJson = <T = unknown>(relativePath: string): T => {
  return JSON.parse(
    readFileSync(path.join(repoRoot, relativePath), 'utf8'),
  ) as T;
};

const projectSchema = readJson<Record<string, unknown>>(
  'contracts/project.schema.json',
);

const writeText = (filePath: string, content: string): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
};

const writeJson = (filePath: string, value: unknown): void => {
  writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

const createCanonicalProject = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  slug: 'studio-intro',
  title: 'Reusable Scenes, Repeatable Videos',
  template: 'explainer',
  style: 'cinematic-dark',
  compositionId: 'StudioIntro',
  fps: 30,
  width: 1920,
  height: 1080,
  aspectRatio: '16:9',
  durationInFrames: 720,
  script: 'script.json',
  ...overrides,
});

const createCanonicalScript = (): Record<string, unknown> => ({
  projectSlug: 'studio-intro',
  title: 'Reusable Scenes, Repeatable Videos',
  template: 'explainer',
  style: 'cinematic-dark',
  scenes: [
    {
      id: 'hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 150,
      props: {
        eyebrow: 'AI Video Studio',
        headline: 'A clear hook for the video.',
        support: 'A short supporting line that frames the idea.',
      },
    },
    {
      id: 'problem-stats',
      component: 'statistics',
      slot: 'problem',
      title: 'Problem',
      durationInFrames: 180,
      props: {
        heading: 'By the numbers',
        stats: [
          {value: '3', label: 'Layers reused'},
          {value: '100%', label: 'Consistent style'},
        ],
      },
    },
    {
      id: 'solution-comparison',
      component: 'comparison',
      slot: 'solution',
      title: 'Solution',
      durationInFrames: 240,
      props: {
        heading: 'Manual vs reusable',
        left: {
          label: 'Manual',
          title: 'Start from zero',
          points: ['Rebuild the layout', 'Re-time every scene'],
        },
        right: {
          label: 'Reusable',
          title: 'Start from a library',
          points: ['Pick a validated scene', 'Let timing calculate itself'],
        },
      },
    },
    {
      id: 'cta',
      component: 'cta',
      slot: 'cta',
      title: 'Call to Action',
      durationInFrames: 150,
      props: {
        eyebrow: 'The takeaway',
        headline: 'Build once. Re-render anytime.',
        support: 'Keep every scene structured and reusable.',
        action: 'Start with one reusable scene.',
      },
    },
  ],
});

const createLegacyProject = (slug: string): Record<string, unknown> => ({
  slug,
  title: 'Legacy Temp Project',
  template: 'explainer',
  style: 'cinematic-dark',
  compositionId: 'LegacyTemp',
  fps: 30,
  width: 1920,
  height: 1080,
  aspectRatio: '16:9',
  durationInFrames: 120,
  scenePlan: 'scene-plan.json',
});

const createLegacyScenePlan = (slug: string): Record<string, unknown> => {
  const sceneIds = ['S01Hook', 'S02Problem', 'S03Solution', 'S04Cta'];
  const slots = ['hook', 'problem', 'solution', 'cta'];

  return {
    projectSlug: slug,
    template: 'explainer',
    style: 'cinematic-dark',
    scenes: sceneIds.map((id, index) => ({
      id,
      slot: slots[index] ?? 'cta',
      title: `Scene ${index + 1}`,
      startFrame: index * 30,
      durationInFrames: 30,
      props: {label: id},
    })),
  };
};

const LEGACY_LOCAL_SCENES = [
  'S01Hook',
  'S02Problem',
  'S03Solution',
  'S04Cta',
] as const;

test('canonical temp project loads through manifest-first dispatch and returns a resolved plan', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  const projectDir = path.join(tempRoot, 'project');
  writeJson(path.join(projectDir, 'project.json'), createCanonicalProject());
  writeJson(path.join(projectDir, 'script.json'), createCanonicalScript());

  const result = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'studio-intro',
  });

  assert.equal(result.valid, true);
  if (!result.valid || result.planKind !== 'script') {
    return;
  }

  assert.equal(result.totalDurationInFrames, 720);
  assert.equal(result.durationSeconds, 24);
  assert.equal(result.resolvedPlan.source, 'script');
  assert.equal(result.resolvedPlan.scenes.length, 4);
  assert.deepEqual(
    result.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 570],
  );
});

test('allows nested project-relative pointers inside the project folder', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-nested-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  const projectDir = path.join(tempRoot, 'project');
  writeJson(
    path.join(projectDir, 'project.json'),
    createCanonicalProject({script: 'nested/script.json'}),
  );
  writeJson(
    path.join(projectDir, 'nested', 'script.json'),
    createCanonicalScript(),
  );

  const result = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'studio-intro',
  });

  assert.equal(result.valid, true);
  if (result.valid) {
    assert.equal(result.planKind, 'script');
  }
});

test('legacy temp project keeps working through the legacy scenePlan path', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-legacy-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  const projectDir = path.join(tempRoot, 'project');
  writeJson(
    path.join(projectDir, 'project.json'),
    createLegacyProject('legacy-temp'),
  );
  writeJson(
    path.join(projectDir, 'scene-plan.json'),
    createLegacyScenePlan('legacy-temp'),
  );

  const result = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'legacy-temp',
    localSceneComponentIds: LEGACY_LOCAL_SCENES,
  });

  assert.equal(result.valid, true);
  if (!result.valid || result.planKind !== 'scenePlan') {
    return;
  }
  assert.equal(result.scenePlan.scenes.length, 4);
  assert.equal(result.totalDurationInFrames, 120);
  assert.equal(result.durationSeconds, 4);
  assert.equal(result.project.scenePlan, 'scene-plan.json');

  const withoutLocalAllowlist = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'legacy-temp',
  });
  assert.equal(withoutLocalAllowlist.valid, false);
  if (!withoutLocalAllowlist.valid) {
    assert.match(
      withoutLocalAllowlist.errors.join('\n'),
      /no scene component is registered/,
    );
  }
});

test('registered DemoExplainer still validates with unchanged legacy result fields', async () => {
  const result = await validateRegisteredProject('demo-explainer', repoRoot);
  assert.equal(result.valid, true);
  if (!result.valid || result.planKind !== 'scenePlan') {
    assert.fail('expected demo-explainer to validate as a legacy project');
  }

  assert.equal(result.project.slug, 'demo-explainer');
  assert.equal(result.project.scenePlan, 'scene-plan.json');
  assert.equal(result.scenePlan.scenes.length, 4);
  assert.equal(result.totalDurationInFrames, 810);
  assert.equal(result.durationSeconds, 27);

  const unknown = await validateRegisteredProject('no-such-project', repoRoot);
  assert.equal(unknown.valid, false);
  if (!unknown.valid) {
    assert.match(unknown.errors.join('\n'), /Unknown project "no-such-project"/);
  }
});

test('resolveProjectRelativePath rejects unsafe and Windows-specific pointer forms', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-paths-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  const projectDir = path.join(tempRoot, 'project');
  mkdirSync(projectDir, {recursive: true});

  const cases: Array<{pointer: string; pattern: RegExp}> = [
    {pointer: '', pattern: /non-empty project-relative path/},
    {pointer: '   ', pattern: /non-empty project-relative path/},
    {pointer: ' script.json', pattern: /whitespace/},
    {pointer: 'script.json ', pattern: /whitespace/},
    {pointer: 'script\u0000.json', pattern: /NUL character/},
    {pointer: 'C:\\Windows\\win.ini', pattern: /must be project-relative/},
    {pointer: 'C:/Windows/win.ini', pattern: /must be project-relative/},
    {pointer: 'C:script.json', pattern: /must be project-relative/},
    {pointer: '\\\\server\\share\\script.json', pattern: /must be project-relative/},
    {pointer: '//server/share/script.json', pattern: /must be project-relative/},
    {pointer: '\\script.json', pattern: /must be project-relative/},
    {pointer: '/script.json', pattern: /must be project-relative/},
    {pointer: 'script.json:stream', pattern: /must be project-relative/},
    {pointer: '../outside-script.json', pattern: /traversal segments/},
    {pointer: '..\\outside-script.json', pattern: /traversal segments/},
    {pointer: 'sub/../../outside-script.json', pattern: /traversal segments/},
    {pointer: 'sub\\..\\..\\outside-script.json', pattern: /traversal segments/},
    {pointer: 'a/../b.json', pattern: /traversal segments/},
  ];

  for (const {pointer, pattern} of cases) {
    assert.throws(
      () => resolveProjectRelativePath(projectDir, pointer, 'script'),
      pattern,
      `script pointer ${JSON.stringify(pointer)}`,
    );
    assert.throws(
      () => resolveProjectRelativePath(projectDir, pointer, 'scenePlan'),
      pattern,
      `scenePlan pointer ${JSON.stringify(pointer)}`,
    );
  }
});

test('loader rejects unsafe pointers without reading an existing outside file', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-loader-paths-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  const projectDir = path.join(tempRoot, 'project');
  mkdirSync(projectDir, {recursive: true});

  writeJson(
    path.join(tempRoot, 'outside-script.json'),
    createCanonicalScript(),
  );

  for (const pointer of [
    '../outside-script.json',
    'C:\\Windows\\win.ini',
    '//server/share/script.json',
    'sub/../../outside-script.json',
  ]) {
    writeJson(
      path.join(projectDir, 'project.json'),
      createCanonicalProject({script: pointer}),
    );
    const source = loadProjectPlanSource({
      projectDir,
      folderSlug: 'studio-intro',
      projectSchema,
    });
    assert.equal(source.valid, false, pointer);
    if (!source.valid) {
      assert.match(
        source.errors.join('\n'),
        /must be project-relative|traversal segments/,
        pointer,
      );
    }

    const result = validateProjectDirectory({
      rootDir: repoRoot,
      projectDir,
      folderSlug: 'studio-intro',
    });
    assert.equal(result.valid, false, pointer);
  }
});

test('manifest schema is validated before any plan file is read', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-manifest-first-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  const projectDir = path.join(tempRoot, 'project');
  mkdirSync(projectDir, {recursive: true});

  // Valid JSON at the referenced path, but malformed JSON content. If the plan
  // were read, the error would mention invalid JSON or the plan file.
  writeText(path.join(projectDir, 'broken.json'), '{ not valid json');

  const invalidProject = createCanonicalProject({script: 'broken.json'});
  delete invalidProject.compositionId;
  writeJson(path.join(projectDir, 'project.json'), invalidProject);

  const invalidResult = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'studio-intro',
  });
  assert.equal(invalidResult.valid, false);
  if (!invalidResult.valid) {
    const joined = invalidResult.errors.join('\n');
    assert.match(joined, /compositionId/);
    assert.doesNotMatch(joined, /broken\.json|invalid JSON|does not exist/);
  }

  // Both pointers (neither plan file exists).
  writeJson(
    path.join(projectDir, 'project.json'),
    createCanonicalProject({
      script: 'missing-script.json',
      scenePlan: 'missing-scene-plan.json',
    }),
  );
  const both = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'studio-intro',
  });
  assert.equal(both.valid, false);
  if (!both.valid) {
    const joined = both.errors.join('\n');
    assert.match(joined, /must define exactly one of "script" or "scenePlan"/);
    assert.doesNotMatch(joined, /missing-script|missing-scene-plan|does not exist/);
  }

  // Neither pointer.
  const neitherProject = createCanonicalProject();
  delete neitherProject.script;
  writeJson(path.join(projectDir, 'project.json'), neitherProject);
  const neither = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'studio-intro',
  });
  assert.equal(neither.valid, false);
  if (!neither.valid) {
    assert.match(
      neither.errors.join('\n'),
      /must define exactly one of "script" or "scenePlan"/,
    );
  }
});

test('missing and malformed plan files produce contextual loader errors', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-plan-errors-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  const projectDir = path.join(tempRoot, 'project');
  mkdirSync(projectDir, {recursive: true});
  writeJson(
    path.join(projectDir, 'project.json'),
    createCanonicalProject({script: 'missing.json'}),
  );

  const missing = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'studio-intro',
  });
  assert.equal(missing.valid, false);
  if (!missing.valid) {
    const joined = missing.errors.join('\n');
    assert.match(joined, /missing\.json/);
    assert.match(joined, /does not exist/);
  }

  writeJson(
    path.join(projectDir, 'project.json'),
    createCanonicalProject({script: 'script.json'}),
  );
  writeText(path.join(projectDir, 'script.json'), '{ broken json');

  const malformed = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'studio-intro',
  });
  assert.equal(malformed.valid, false);
  if (!malformed.valid) {
    const joined = malformed.errors.join('\n');
    assert.match(joined, /projects\/studio-intro\/script\.json/);
    assert.match(joined, /invalid JSON/);
  }
});

test('rejects a symlink escaping the project folder through realpath', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-symlink-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  const projectDir = path.join(tempRoot, 'project');
  mkdirSync(projectDir, {recursive: true});

  const outsideFile = path.join(tempRoot, 'outside-script.json');
  writeJson(outsideFile, createCanonicalScript());
  const outsideDir = path.join(tempRoot, 'outside-dir');
  writeJson(path.join(outsideDir, 'script.json'), createCanonicalScript());

  let pointer = 'symlink-script.json';
  try {
    symlinkSync(
      outsideFile,
      path.join(projectDir, 'symlink-script.json'),
      'file',
    );
  } catch (fileLinkError) {
    const fileLinkCode = (fileLinkError as NodeJS.ErrnoException).code;
    const symlinkDenied =
      fileLinkCode === 'EPERM' ||
      fileLinkCode === 'EACCES' ||
      fileLinkCode === 'ENOTSUP' ||
      fileLinkCode === 'UNKNOWN' ||
      fileLinkCode === 'EINVAL';

    if (process.platform === 'win32' && symlinkDenied) {
      // Windows without Developer Mode may still allow directory junctions,
      // which exercise the same realpath containment check.
      try {
        symlinkSync(outsideDir, path.join(projectDir, 'link-dir'), 'junction');
        pointer = 'link-dir/script.json';
      } catch (junctionError) {
        const junctionCode = (junctionError as NodeJS.ErrnoException).code;
        t.skip(
          `symlink and junction creation unavailable on this system: ${String(fileLinkCode)} / ${String(junctionCode)}`,
        );
        return;
      }
    } else if (symlinkDenied) {
      t.skip(`symlink creation unavailable on this system: ${String(fileLinkCode)}`);
      return;
    } else {
      throw fileLinkError;
    }
  }

  writeJson(
    path.join(projectDir, 'project.json'),
    createCanonicalProject({script: pointer}),
  );

  const result = validateProjectDirectory({
    rootDir: repoRoot,
    projectDir,
    folderSlug: 'studio-intro',
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.match(
      result.errors.join('\n'),
      /escapes the project folder through a symlink/,
    );
  }
});

test('loadReusableSceneCatalog derives IDs and schema paths from src/registry/scenes.ts', () => {
  const result = loadReusableSceneCatalog(repoRoot);

  assert.equal(result.valid, true);
  if (!result.valid) {
    return;
  }

  assert.deepEqual([...result.catalog.ids], [...REUSABLE_SCENE_IDS]);
  assert.deepEqual(
    Object.keys(result.catalog.propsSchemasByComponent),
    [...REUSABLE_SCENE_IDS],
  );

  for (const id of REUSABLE_SCENE_IDS) {
    assert.deepEqual(
      result.catalog.propsSchemasByComponent[id],
      readJson(reusableSceneRegistry[id].propsSchemaPath),
      `${id} schema content`,
    );
  }
});

test('loadReusableSceneCatalog fails closed for missing and malformed schemas', (t) => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-2b3-catalog-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));

  const missingAll = loadReusableSceneCatalog(tempRoot);
  assert.equal(missingAll.valid, false);
  if (!missingAll.valid) {
    assert.equal(missingAll.errors.length, REUSABLE_SCENE_IDS.length);
    for (const error of missingAll.errors) {
      assert.match(error, /Scene catalog configuration error/);
    }
    const joined = missingAll.errors.join('\n');
    assert.match(joined, /"hook"/);
    assert.match(joined, /hook\.schema\.json/);
  }

  const schemaRoot = path.join(tempRoot, 'with-schemas');
  for (const id of REUSABLE_SCENE_IDS) {
    const relativeSchemaPath = reusableSceneRegistry[id].propsSchemaPath;
    const destination = path.join(schemaRoot, relativeSchemaPath);
    mkdirSync(path.dirname(destination), {recursive: true});
    copyFileSync(path.join(repoRoot, relativeSchemaPath), destination);
  }

  writeText(
    path.join(schemaRoot, reusableSceneRegistry.hook.propsSchemaPath),
    '{ malformed json',
  );
  const malformed = loadReusableSceneCatalog(schemaRoot);
  assert.equal(malformed.valid, false);
  if (!malformed.valid) {
    assert.equal(malformed.errors.length, 1);
    assert.match(malformed.errors[0] ?? '', /Scene catalog configuration error/);
    assert.match(malformed.errors[0] ?? '', /"hook"/);
    assert.match(malformed.errors[0] ?? '', /invalid JSON/);
  }

  writeText(
    path.join(schemaRoot, reusableSceneRegistry.hook.propsSchemaPath),
    '[]',
  );
  const nonObject = loadReusableSceneCatalog(schemaRoot);
  assert.equal(nonObject.valid, false);
  if (!nonObject.valid) {
    assert.equal(nonObject.errors.length, 1);
    assert.match(nonObject.errors[0] ?? '', /"hook"/);
    assert.match(nonObject.errors[0] ?? '', /must be a JSON object/);
  }
});
