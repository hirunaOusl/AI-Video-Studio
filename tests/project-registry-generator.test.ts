import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  discoverProjects,
  type ValidDiscoveredProject,
} from '../scripts/lib/project-discovery';
import {
  decideSyncExitCode,
  generateProjectsRegistrySource,
} from '../scripts/lib/project-registry-generator';
import {syncProjectsRegistry} from '../scripts/sync-projects';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const createLegacyDiscoveredProject = (
  slug: string,
  options: {
    localSceneIds?: string[];
    scenePlanPointer?: string;
    compositionId?: string;
  } = {},
): ValidDiscoveredProject => {
  const title = `Project ${slug}`;
  return {
    slug,
    valid: true,
    planKind: 'scenePlan',
    project: {
      slug,
      title,
      template: 'explainer',
      style: 'cinematic-dark',
      compositionId: options.compositionId ?? 'TestComposition',
      fps: 30,
      width: 1920,
      height: 1080,
      aspectRatio: '16:9',
      durationInFrames: 30,
      scenePlan: options.scenePlanPointer ?? 'scene-plan.json',
    },
    scenePlan: {
      projectSlug: slug,
      template: 'explainer',
      style: 'cinematic-dark',
      scenes: [],
    },
    localSceneIds: options.localSceneIds ?? [],
    totalDurationInFrames: 30,
    durationSeconds: 1,
  };
};

const createCanonicalDiscoveredProject = (
  slug: string,
  options: {
    localSceneIds?: string[];
    scriptPointer?: string;
    compositionId?: string;
  } = {},
): ValidDiscoveredProject => {
  const title = `Project ${slug}`;
  const script = {
    projectSlug: slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    scenes: [],
  };
  return {
    slug,
    valid: true,
    planKind: 'script',
    project: {
      slug,
      title,
      template: 'explainer',
      style: 'cinematic-dark',
      compositionId: options.compositionId ?? 'TestComposition',
      fps: 30,
      width: 1920,
      height: 1080,
      aspectRatio: '16:9',
      durationInFrames: 30,
      script: options.scriptPointer ?? 'script.json',
    },
    script,
    resolvedPlan: {
      source: 'script',
      projectSlug: slug,
      title,
      template: 'explainer',
      style: 'cinematic-dark',
      fps: 30,
      scenes: [],
      totalDurationInFrames: 30,
      durationSeconds: 1,
    },
    localSceneIds: options.localSceneIds ?? [],
    totalDurationInFrames: 30,
    durationSeconds: 1,
  };
};

const writeText = (filePath: string, content: string): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
};

const writeJson = (filePath: string, value: unknown): void => {
  writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

const createSyncTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-sync-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });

  const projectDir = path.join(tempRoot, 'projects', 'temp-demo');
  const sceneIds = ['S01Hook', 'S02Problem', 'S03Solution', 'S04Cta'];
  const slots = ['hook', 'problem', 'solution', 'cta'];

  writeJson(path.join(projectDir, 'project.json'), {
    slug: 'temp-demo',
    title: 'Temporary Demo',
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'TempDemo',
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 120,
    scenePlan: 'scene-plan.json',
  });
  writeJson(path.join(projectDir, 'scene-plan.json'), {
    projectSlug: 'temp-demo',
    template: 'explainer',
    style: 'cinematic-dark',
    scenes: sceneIds.map((id, index) => ({
      id,
      slot: slots[index],
      title: `Scene ${index + 1}`,
      startFrame: index * 30,
      durationInFrames: 30,
      props: {label: id},
    })),
  });
  writeText(
    path.join(projectDir, 'scenes', 'index.ts'),
    [
      'export const sceneRegistry = {',
      ...sceneIds.map((id) => `  ${id}: () => null,`),
      '};',
      '',
    ].join('\n'),
  );

  return tempRoot;
};

test('generates deterministic source sorted by slug without timestamps', () => {
  const projects = [
    createLegacyDiscoveredProject('zeta', {localSceneIds: ['CustomZeta']}),
    createCanonicalDiscoveredProject('alpha'),
    createLegacyDiscoveredProject('mid', {localSceneIds: ['CustomMid']}),
  ];
  const originalOrder = projects.map((project) => project.slug);

  const first = generateProjectsRegistrySource(projects);
  const second = generateProjectsRegistrySource([...projects].reverse());
  const third = generateProjectsRegistrySource(projects);

  assert.equal(first, second);
  assert.equal(first, third);
  assert.deepEqual(
    projects.map((project) => project.slug),
    originalOrder,
    'generation must not mutate the input list order',
  );

  const alphaImport = first.indexOf(
    "from '../../projects/alpha/project.json'",
  );
  const midImport = first.indexOf("from '../../projects/mid/project.json'");
  const zetaImport = first.indexOf(
    "from '../../projects/zeta/project.json'",
  );
  assert.ok(alphaImport >= 0);
  assert.ok(midImport > alphaImport);
  assert.ok(zetaImport > midImport);

  const alphaEntry = first.indexOf("  'alpha': {");
  const midEntry = first.indexOf("  'mid': {");
  const zetaEntry = first.indexOf("  'zeta': {");
  assert.ok(alphaEntry >= 0);
  assert.ok(midEntry > alphaEntry);
  assert.ok(zetaEntry > midEntry);

  assert.match(first, /AUTO-GENERATED FILE/);
  assert.doesNotMatch(first, /\b20\d{2}-\d{2}-\d{2}\b/);
  assert.doesNotMatch(first, /\b\d{2}:\d{2}:\d{2}\b/);
  assert.doesNotMatch(first, /generated\s+(?:at|on)\b/i);
});

test('generates canonical and legacy imports with POSIX-normalized paths', () => {
  const source = generateProjectsRegistrySource([
    createCanonicalDiscoveredProject('studio-intro', {
      scriptPointer: 'nested\\script.json',
    }),
    createLegacyDiscoveredProject('legacy-demo'),
  ]);

  assert.ok(
    source.includes(
      "import legacyDemoProject from '../../projects/legacy-demo/project.json';",
    ),
  );
  assert.ok(
    source.includes(
      "import legacyDemoScenePlan from '../../projects/legacy-demo/scene-plan.json';",
    ),
  );
  assert.ok(
    source.includes(
      "import studioIntroProject from '../../projects/studio-intro/project.json';",
    ),
  );
  assert.ok(
    source.includes(
      "import studioIntroScript from '../../projects/studio-intro/nested/script.json';",
    ),
  );
  assert.equal(source.includes('\\'), false);
  assert.equal(
    source.includes("projects/legacy-demo/script.json"),
    false,
  );
  assert.equal(
    source.includes("projects/studio-intro/scene-plan.json"),
    false,
  );

  assert.ok(
    source.includes(`  'studio-intro': {
    planKind: 'script',
    manifest: studioIntroProject as unknown as CanonicalProjectManifest,
    script: studioIntroScript as unknown as ScriptPlan,
    scenes: {},
  },`),
  );
  assert.ok(
    source.includes(`  'legacy-demo': {
    planKind: 'scenePlan',
    manifest: legacyDemoProject as unknown as LegacyProjectManifest,
    scenePlan: legacyDemoScenePlan as unknown as ScenePlan,
    scenes: {},
  },`),
  );

  assert.throws(
    () =>
      generateProjectsRegistrySource([
        createCanonicalDiscoveredProject('bad-pointer', {
          scriptPointer: '../outside.json',
        }),
      ]),
    /must be project-relative/,
  );
});

test('imports local scenes only when present and emits an empty object otherwise', () => {
  const source = generateProjectsRegistrySource([
    createLegacyDiscoveredProject('has-local', {
      localSceneIds: ['CustomA'],
    }),
    createCanonicalDiscoveredProject('no-local', {localSceneIds: []}),
  ]);

  assert.ok(
    source.includes(
      "import {sceneRegistry as hasLocalScenes} from '../../projects/has-local/scenes';",
    ),
  );
  assert.ok(source.includes('scenes: hasLocalScenes,'));
  assert.equal(source.includes('projects/no-local/scenes'), false);
  assert.equal(source.includes('noLocalScenes'), false);
  assert.ok(source.includes('scenes: {},'));
});

test('fails clearly on generated identifier collisions including a-1 and a1', () => {
  assert.throws(
    () =>
      generateProjectsRegistrySource([
        createLegacyDiscoveredProject('a-1'),
        createLegacyDiscoveredProject('a1'),
      ]),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /identifier collision/i);
      assert.match(error.message, /"a-1"/);
      assert.match(error.message, /"a1"/);
      assert.match(error.message, /"a1Project"/);
      return true;
    },
  );

  const safeSource = generateProjectsRegistrySource([
    createCanonicalDiscoveredProject('1-demo'),
  ]);
  assert.ok(
    safeSource.includes(
      "import project1DemoProject from '../../projects/1-demo/project.json';",
    ),
  );
  assert.equal(/import\s+1DemoProject\s/.test(safeSource), false);
});

test('excludes invalid projects when given a discovery result', () => {
  const validProject = createCanonicalDiscoveredProject('alpha');
  const discoveryResult = {
    valid: [validProject],
    invalid: [
      {
        slug: 'broken',
        valid: false as const,
        errors: ['project.json: invalid'],
      },
    ],
  };

  const fromResult = generateProjectsRegistrySource(discoveryResult);
  const fromValidList = generateProjectsRegistrySource([validProject]);

  assert.equal(fromResult, fromValidList);
  assert.equal(fromResult.includes('broken'), false);
  assert.equal(fromResult.includes("'alpha': {"), true);
});

test('generated registry file matches current discovery output and includes DemoExplainer and how-ai-works', async () => {
  const discovery = await discoverProjects(repoRoot);
  const expected = generateProjectsRegistrySource(discovery);
  const actual = readFileSync(
    path.join(repoRoot, 'src', 'registry', 'projects.generated.ts'),
    'utf8',
  );

  assert.equal(actual, expected);

  const importedProjectSlugs = new Set(
    [...actual.matchAll(/from '\.\.\/\.\.\/projects\/([^/]+)\//g)]
      .map((match) => match[1])
      .filter((slug): slug is string => slug !== undefined),
  );
  assert.deepEqual([...importedProjectSlugs], [
    'demo-explainer',
    'how-ai-works',
  ]);

  assert.ok(
    actual.includes(
      "import demoExplainerProject from '../../projects/demo-explainer/project.json';",
    ),
  );
  assert.ok(
    actual.includes(
      "import demoExplainerScenePlan from '../../projects/demo-explainer/scene-plan.json';",
    ),
  );
  assert.ok(
    actual.includes(
      "import {sceneRegistry as demoExplainerScenes} from '../../projects/demo-explainer/scenes';",
    ),
  );
  assert.ok(
    actual.includes(
      "import howAiWorksProject from '../../projects/how-ai-works/project.json';",
    ),
  );
  assert.ok(
    actual.includes(
      "import howAiWorksScript from '../../projects/how-ai-works/script.json';",
    ),
  );
  assert.match(actual, /planKind: 'scenePlan'/);
  assert.match(
    actual,
    /scenePlan: demoExplainerScenePlan as unknown as ScenePlan/,
  );
  assert.match(actual, /scenes: demoExplainerScenes/);
  assert.match(actual, /'how-ai-works': \{/);
  assert.match(actual, /planKind: 'script'/);
  assert.match(
    actual,
    /script: howAiWorksScript as unknown as ScriptPlan/,
  );
  assert.match(actual, /scenes: \{\}/);
  assert.doesNotMatch(actual, /demoExplainerScript|demo-explainer\/script\.json/);

  // Browser-safe and data-only: no Node builtins, Ajv, validation, or runtime logic.
  assert.doesNotMatch(actual, /from 'node:/);
  assert.doesNotMatch(actual, /from 'ajv/);
  assert.doesNotMatch(actual, /\/validate/);
  assert.doesNotMatch(actual, /\b(?:process|require|Date|Math\.random)\b/);
});

test('implements the complete sync exit-code policy matrix', () => {
  assert.equal(
    decideSyncExitCode({
      validProjectCount: 1,
      invalidProjectCount: 1,
      registryStale: true,
    }),
    0,
  );
  assert.equal(
    decideSyncExitCode({
      validProjectCount: 1,
      invalidProjectCount: 1,
      registryStale: false,
      strict: true,
    }),
    1,
  );
  assert.equal(
    decideSyncExitCode({
      validProjectCount: 1,
      invalidProjectCount: 0,
      registryStale: true,
      strict: true,
    }),
    0,
  );
  assert.equal(
    decideSyncExitCode({
      validProjectCount: 1,
      invalidProjectCount: 0,
      registryStale: true,
      check: true,
    }),
    1,
  );
  assert.equal(
    decideSyncExitCode({
      validProjectCount: 1,
      invalidProjectCount: 1,
      registryStale: false,
      check: true,
    }),
    1,
  );
  assert.equal(
    decideSyncExitCode({
      validProjectCount: 1,
      invalidProjectCount: 0,
      registryStale: false,
      check: true,
    }),
    0,
  );
  assert.equal(
    decideSyncExitCode({
      validProjectCount: 0,
      invalidProjectCount: 0,
      registryStale: false,
    }),
    1,
  );

  for (const validProjectCount of [0, 1]) {
    for (const invalidProjectCount of [0, 1]) {
      for (const registryStale of [false, true]) {
        for (const strict of [false, true]) {
          for (const check of [false, true]) {
            const hasValid = validProjectCount > 0;
            const hasInvalid = invalidProjectCount > 0;
            let expected = 1;
            if (hasValid) {
              if (check) {
                expected = registryStale || hasInvalid ? 1 : 0;
              } else if (strict) {
                expected = hasInvalid ? 1 : 0;
              } else {
                expected = 0;
              }
            }
            assert.equal(
              decideSyncExitCode({
                validProjectCount,
                invalidProjectCount,
                registryStale,
                strict,
                check,
              }),
              expected,
              `valid=${validProjectCount} invalid=${invalidProjectCount} stale=${String(registryStale)} strict=${String(strict)} check=${String(check)}`,
            );
          }
        }
      }
    }
  }
});

test('check mode never modifies files and sync avoids rewriting unchanged output', async (t) => {
  const tempRoot = createSyncTempRoot(t);
  const generatedFilePath = path.join(
    tempRoot,
    'src',
    'registry',
    'projects.generated.ts',
  );

  const expectedSource = generateProjectsRegistrySource(
    await discoverProjects(tempRoot),
  );

  const missingCheck = await syncProjectsRegistry({
    rootDir: tempRoot,
    generatedFilePath,
    check: true,
    quiet: true,
  });
  assert.equal(missingCheck.exitCode, 1);
  assert.equal(missingCheck.stale, true);
  assert.equal(missingCheck.wrote, false);
  assert.equal(existsSync(generatedFilePath), false);
  assert.equal(existsSync(path.dirname(generatedFilePath)), false);

  const staleContent = '// stale broken generated registry\nimport x from "node:fs";\n';
  mkdirSync(path.dirname(generatedFilePath), {recursive: true});
  writeFileSync(generatedFilePath, staleContent, 'utf8');
  const staleMtime = statSync(generatedFilePath).mtimeMs;

  const staleCheck = await syncProjectsRegistry({
    rootDir: tempRoot,
    generatedFilePath,
    check: true,
    quiet: true,
  });
  assert.equal(staleCheck.exitCode, 1);
  assert.equal(staleCheck.stale, true);
  assert.equal(staleCheck.wrote, false);
  assert.equal(readFileSync(generatedFilePath, 'utf8'), staleContent);
  assert.equal(statSync(generatedFilePath).mtimeMs, staleMtime);

  const writeResult = await syncProjectsRegistry({
    rootDir: tempRoot,
    generatedFilePath,
    quiet: true,
  });
  assert.equal(writeResult.exitCode, 0);
  assert.equal(writeResult.stale, true);
  assert.equal(writeResult.wrote, true);
  assert.equal(writeResult.generatedSource, expectedSource);
  assert.equal(readFileSync(generatedFilePath, 'utf8'), expectedSource);
  assert.ok(
    expectedSource.includes(
      "import tempDemoScenePlan from '../../projects/temp-demo/scene-plan.json';",
    ),
  );
  assert.ok(
    expectedSource.includes(
      "import {sceneRegistry as tempDemoScenes} from '../../projects/temp-demo/scenes';",
    ),
  );
  assert.equal(
    readdirSync(path.dirname(generatedFilePath)).some((entry) =>
      entry.includes('.tmp'),
    ),
    false,
  );

  const writtenMtime = statSync(generatedFilePath).mtimeMs;
  const secondWrite = await syncProjectsRegistry({
    rootDir: tempRoot,
    generatedFilePath,
    quiet: true,
  });
  assert.equal(secondWrite.exitCode, 0);
  assert.equal(secondWrite.stale, false);
  assert.equal(secondWrite.wrote, false);
  assert.equal(statSync(generatedFilePath).mtimeMs, writtenMtime);

  const upToDateCheck = await syncProjectsRegistry({
    rootDir: tempRoot,
    generatedFilePath,
    check: true,
    quiet: true,
  });
  assert.equal(upToDateCheck.exitCode, 0);
  assert.equal(upToDateCheck.stale, false);
  assert.equal(upToDateCheck.wrote, false);
  assert.equal(readFileSync(generatedFilePath, 'utf8'), expectedSource);
  assert.equal(statSync(generatedFilePath).mtimeMs, writtenMtime);
});
