import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {discoverProjects} from '../scripts/lib/project-discovery';
import {
  GENERATED_PROJECTS_RELATIVE_PATH,
  generateProjectsRegistrySource,
} from '../scripts/lib/project-registry-generator';
import {
  getStudioAiStatus,
  getStudioProjectDetail,
  listStudioProjects,
} from '../studio/server/projects';
import {
  collectSecretValues,
  sanitizeStudioErrors,
  sanitizeStudioText,
} from '../studio/server/sanitize';
import {startStudioServer, type StudioServer} from '../studio/server/server';
import type {
  StudioAiStatus,
  StudioProjectDetailResponse,
  StudioProjectsResponse,
  StudioScenesResponse,
  StudioValidationStatus,
} from '../studio/shared/api';
import {isValidStudioSlug} from '../studio/shared/slug';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const SECRET_VALUE = 'studio-super-secret-value-9471';
const TEST_ENV_VAR = 'STUDIO_TEST_API_KEY';
const FIXTURE_SLUG = 'studio-fixture';
const LEGACY_FIXTURE_SLUG = 'legacy-studio-fixture';
const INVALID_SLUG_FIXTURE = 'broken-project';

const writeText = (filePath: string, content: string): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
};

const writeJson = (filePath: string, value: unknown): void => {
  writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-studio-server-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const writeValidScriptProject = (
  tempRoot: string,
  slug = FIXTURE_SLUG,
): void => {
  const projectDir = path.join(tempRoot, 'projects', slug);
  const title = 'Studio Fixture Project';
  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'StudioFixture',
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 720,
    script: 'script.json',
  });
  writeJson(path.join(projectDir, 'script.json'), {
    projectSlug: slug,
    title,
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
          headline: 'A clear hook for the fixture.',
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
};

const writeValidLegacyProject = (
  tempRoot: string,
  slug = LEGACY_FIXTURE_SLUG,
): void => {
  const projectDir = path.join(tempRoot, 'projects', slug);
  const title = 'Legacy Studio Fixture';
  const scenes = [
    {
      id: 'L01Hook',
      slot: 'hook',
      title: 'Legacy Hook',
      startFrame: 0,
      durationInFrames: 30,
      props: {label: 'Legacy hook'},
      notes: 'Legacy opening note.',
    },
    {
      id: 'L02Problem',
      slot: 'problem',
      title: 'Legacy Problem',
      startFrame: 30,
      durationInFrames: 60,
      props: {label: 'Legacy problem'},
    },
    {
      id: 'L03Solution',
      slot: 'solution',
      title: 'Legacy Solution',
      startFrame: 90,
      durationInFrames: 90,
      props: {label: 'Legacy solution'},
      notes: 'Legacy solution note.',
    },
    {
      id: 'L04Cta',
      slot: 'cta',
      title: 'Legacy CTA',
      startFrame: 180,
      durationInFrames: 30,
      props: {label: 'Legacy cta'},
    },
  ];
  const totalDuration = scenes.reduce(
    (total, scene) => total + scene.durationInFrames,
    0,
  );

  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'LegacyStudioFixture',
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: totalDuration,
    scenePlan: 'scene-plan.json',
  });
  writeJson(path.join(projectDir, 'scene-plan.json'), {
    projectSlug: slug,
    template: 'explainer',
    style: 'cinematic-dark',
    scenes,
  });
  writeText(
    path.join(projectDir, 'scenes', 'index.ts'),
    [
      'export const sceneRegistry = {',
      ...scenes.map(
        (scene) => `  ${JSON.stringify(scene.id)}: () => null,`,
      ),
      '};',
      '',
    ].join('\n'),
  );
};

const writeBrokenProject = (tempRoot: string): void => {
  const projectDir = path.join(tempRoot, 'projects', INVALID_SLUG_FIXTURE);
  writeJson(path.join(projectDir, 'project.json'), {
    slug: INVALID_SLUG_FIXTURE,
    title: 'Broken Project',
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'BrokenProject',
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 30,
    script: 'script.json',
  });
  // The failing local scenes module surfaces a filesystem path in discovery
  // errors; the Studio API must sanitize it before returning the response.
  writeText(
    path.join(projectDir, 'scenes', 'index.ts'),
    "throw new Error('fixture local scene load failure');\n",
  );
};

const writeAiConfig = (
  tempRoot: string,
  options: {readonly apiKeyEnvVar?: string} = {},
): void => {
  const apiKeyEnvVar = options.apiKeyEnvVar ?? TEST_ENV_VAR;
  writeJson(path.join(tempRoot, 'opencode.json'), {
    model: 'tokenrouter/test-model',
    providers: {
      tokenrouter: {
        name: 'TokenRouter',
        env: [apiKeyEnvVar],
        settings: {baseURL: 'https://api.tokenrouter.example/v1'},
        models: {
          'test-model': {
            name: 'Test Model',
            modelID: 'deepseek/test-model',
          },
        },
      },
    },
  });
};

const writeGeneratedRegistry = async (tempRoot: string): Promise<void> => {
  const discovery = await discoverProjects(tempRoot);
  const source = generateProjectsRegistrySource(discovery);
  writeText(path.join(tempRoot, GENERATED_PROJECTS_RELATIVE_PATH), source);
};

const createFixtureRoot = async (
  t: {after: (callback: () => void) => void},
): Promise<string> => {
  const tempRoot = createTempRoot(t);
  writeValidScriptProject(tempRoot);
  writeBrokenProject(tempRoot);
  writeAiConfig(tempRoot);
  await writeGeneratedRegistry(tempRoot);
  return tempRoot;
};

type TestResponse = {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
};

const request = (
  server: StudioServer,
  requestPath: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
  } = {},
): Promise<TestResponse> => {
  return new Promise<TestResponse>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.port,
        path: requestPath,
        method: options.method ?? 'GET',
        headers: {
          Connection: 'close',
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.setTimeout(10_000, () => {
      req.destroy(new Error('Test HTTP request timed out.'));
    });
    req.on('error', reject);
    req.end();
  });
};

const parseJson = <T>(response: TestResponse): T => {
  assert.match(
    String(response.headers['content-type']),
    /^application\/json/,
    'response must be JSON',
  );
  return JSON.parse(response.body) as T;
};

const startFixtureServer = async (
  t: {
    after: (callback: () => void) => void;
  },
  tempRoot: string,
  env: NodeJS.ProcessEnv = {[TEST_ENV_VAR]: SECRET_VALUE},
): Promise<{readonly instance: StudioServer; readonly errors: string[]}> => {
  const errors: string[] = [];
  const instance = await startStudioServer({
    rootDir: tempRoot,
    env,
    port: 0,
    onError: (message) => {
      errors.push(message);
    },
  });
  t.after(async () => {
    await instance.close();
  });
  return {instance, errors};
};

test('slug validation and Studio sanitizers reject unsafe input', () => {
  assert.equal(isValidStudioSlug('demo-explainer'), true);
  assert.equal(isValidStudioSlug('a1-b2'), true);
  for (const invalid of [
    '',
    '.',
    '..',
    '../opencode.json',
    '..\\opencode.json',
    'Demo-Explainer',
    'demo_explainer',
    'demo/explainer',
    'demo explainer',
    '-demo',
    'demo-',
    'a'.repeat(101),
    null,
    42,
  ]) {
    assert.equal(isValidStudioSlug(invalid), false, String(invalid));
  }

  const secrets = collectSecretValues({
    STUDIO_TEST_API_KEY: SECRET_VALUE,
    NORMAL_VALUE: 'not-a-secret',
  });
  assert.ok(secrets.includes(SECRET_VALUE));
  assert.equal(secrets.includes('not-a-secret'), false);

  assert.equal(
    sanitizeStudioText(
      `Provider error with ${SECRET_VALUE} leaked`,
      'Safe fallback.',
      secrets,
    ),
    'Safe fallback.',
  );
  assert.equal(
    sanitizeStudioText(
      'ENOENT: no such file or directory, open "C:\\Users\\private\\opencode.json"',
      'Safe fallback.',
      secrets,
    ),
    'Safe fallback (ENOENT).',
  );
  assert.equal(
    sanitizeStudioText(
      'Could not read /home/private/secret.json',
      'Safe fallback.',
    ),
    'Safe fallback.',
  );
  assert.equal(
    sanitizeStudioText('line one\nline two\u0000', 'Safe fallback.'),
    'line one\\u000aline two\\u0000',
  );
  assert.deepEqual(
    sanitizeStudioErrors(
      [
        'Duplicate error',
        'Duplicate error',
        `Secret ${SECRET_VALUE}`,
        'ENOENT: open C:\\private\\file.json',
      ],
      'Project validation failed safely.',
      secrets,
    ),
    [
      'Duplicate error',
      'Project validation failed safely.',
      'Project validation failed safely (ENOENT).',
    ],
  );
  assert.equal(sanitizeStudioErrors(Array.from({length: 30}, (_, i) => `e${i}`)).length, 25);
});

test('read-only API reports projects, scenes, validation, AI status, and serves the dashboard', async (t) => {
  const tempRoot = await createFixtureRoot(t);
  const {instance, errors} = await startFixtureServer(t, tempRoot);
  const snapshotBefore = {
    project: readFileSync(
      path.join(tempRoot, 'projects', FIXTURE_SLUG, 'project.json'),
      'utf8',
    ),
    script: readFileSync(
      path.join(tempRoot, 'projects', FIXTURE_SLUG, 'script.json'),
      'utf8',
    ),
    config: readFileSync(path.join(tempRoot, 'opencode.json'), 'utf8'),
    entries: readdirSync(tempRoot).sort(),
  };

  assert.equal(instance.host, '127.0.0.1');
  assert.match(instance.url, /^http:\/\/127\.0\.0\.1:\d+$/);

  const health = await request(instance, '/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(parseJson(health), {
    status: 'ok',
    service: 'ai-video-studio',
    readOnly: true,
  });
  assert.match(
    String(health.headers['content-security-policy']),
    /default-src 'self'/,
  );
  assert.equal(health.headers['x-content-type-options'], 'nosniff');
  assert.equal(health.headers['x-frame-options'], 'DENY');
  assert.equal(health.headers['cache-control'], 'no-store');
  assert.equal(health.headers['access-control-allow-origin'], undefined);

  const projectsResponse = await request(instance, '/api/projects');
  assert.equal(projectsResponse.status, 200);
  const projects = parseJson<StudioProjectsResponse>(projectsResponse);
  assert.equal(projects.registry.upToDate, true);
  assert.equal(projects.projects.length, 1);
  assert.equal(projects.invalidProjects.length, 1);

  const project = projects.projects[0];
  assert.ok(project);
  assert.equal(project.slug, FIXTURE_SLUG);
  assert.equal(project.title, 'Studio Fixture Project');
  assert.equal(project.valid, true);
  assert.equal(project.template, 'explainer');
  assert.equal(project.style, 'cinematic-dark');
  assert.equal(project.planKind, 'script');
  assert.equal(project.sceneCount, 4);
  assert.equal(project.width, 1920);
  assert.equal(project.height, 1080);
  assert.equal(project.aspectRatio, '16:9');
  assert.equal(project.durationInFrames, 720);
  assert.equal(project.durationSeconds, 24);
  assert.equal(project.previewAvailable, true);

  const invalidProject = projects.invalidProjects[0];
  assert.ok(invalidProject);
  assert.equal(invalidProject.slug, INVALID_SLUG_FIXTURE);
  assert.equal(invalidProject.valid, false);
  assert.equal(invalidProject.previewAvailable, false);
  assert.equal(invalidProject.errors.length, 1);
  assert.equal(
    invalidProject.errors[0],
    'Project validation failed safely.',
  );
  assert.equal(projectsResponse.body.includes(tempRoot), false);

  const detailResponse = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}`,
  );
  assert.equal(detailResponse.status, 200);
  const detail =
    parseJson<StudioProjectDetailResponse>(detailResponse);
  assert.equal(detail.valid, true);
  if (detail.valid) {
    assert.equal(detail.project.title, 'Studio Fixture Project');
    assert.equal(detail.validation.valid, true);
    assert.deepEqual(detail.validation.errors, []);
  }

  const scenesResponse = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/scenes`,
  );
  assert.equal(scenesResponse.status, 200);
  const scenes = parseJson<StudioScenesResponse>(scenesResponse);
  assert.equal(scenes.valid, true);
  if (scenes.valid) {
    assert.equal(scenes.slug, FIXTURE_SLUG);
    assert.equal(scenes.fps, 30);
    assert.equal(scenes.durationInFrames, 720);
    assert.equal(scenes.scenes.length, 4);
    assert.deepEqual(
      scenes.scenes.map((scene) => ({
        id: scene.id,
        component: scene.component,
        slot: scene.slot,
        title: scene.title,
        startFrame: scene.startFrame,
        durationInFrames: scene.durationInFrames,
      })),
      [
        {
          id: 'hook',
          component: 'hook',
          slot: 'hook',
          title: 'Hook',
          startFrame: 0,
          durationInFrames: 150,
        },
        {
          id: 'problem-stats',
          component: 'statistics',
          slot: 'problem',
          title: 'Problem',
          startFrame: 150,
          durationInFrames: 180,
        },
        {
          id: 'solution-comparison',
          component: 'comparison',
          slot: 'solution',
          title: 'Solution',
          startFrame: 330,
          durationInFrames: 240,
        },
        {
          id: 'cta',
          component: 'cta',
          slot: 'cta',
          title: 'Call to Action',
          startFrame: 570,
          durationInFrames: 150,
        },
      ],
    );
    for (const scene of scenes.scenes) {
      assert.equal('props' in scene, false);
    }
    assert.equal(scenesResponse.body.includes('A clear hook'), false);
  }

  const validationResponse = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/validation`,
  );
  assert.equal(validationResponse.status, 200);
  assert.deepEqual(parseJson<StudioValidationStatus>(validationResponse), {
    slug: FIXTURE_SLUG,
    valid: true,
    errors: [],
  });

  const invalidDetailResponse = await request(
    instance,
    `/api/projects/${INVALID_SLUG_FIXTURE}`,
  );
  assert.equal(invalidDetailResponse.status, 200);
  const invalidDetail = parseJson<StudioProjectDetailResponse>(
    invalidDetailResponse,
  );
  assert.equal(invalidDetail.valid, false);
  if (!invalidDetail.valid) {
    assert.equal(invalidDetail.slug, INVALID_SLUG_FIXTURE);
    assert.equal(invalidDetail.errors[0], 'Project validation failed safely.');
    assert.equal(invalidDetail.validation.valid, false);
  }
  assert.equal(invalidDetailResponse.body.includes(tempRoot), false);

  const invalidScenesResponse = await request(
    instance,
    `/api/projects/${INVALID_SLUG_FIXTURE}/scenes`,
  );
  const invalidScenes = parseJson<StudioScenesResponse>(invalidScenesResponse);
  assert.equal(invalidScenes.valid, false);
  if (!invalidScenes.valid) {
    assert.equal(invalidScenes.errors[0], 'Project validation failed safely.');
  }

  const invalidValidationResponse = await request(
    instance,
    `/api/projects/${INVALID_SLUG_FIXTURE}/validation`,
  );
  const invalidValidation = parseJson<StudioValidationStatus>(
    invalidValidationResponse,
  );
  assert.equal(invalidValidation.valid, false);
  assert.equal(invalidValidation.errors[0], 'Project validation failed safely.');

  const missingResponse = await request(
    instance,
    '/api/projects/missing-project',
  );
  assert.equal(missingResponse.status, 404);
  const missing = parseJson<{error: string; message: string}>(missingResponse);
  assert.equal(missing.error, 'PROJECT_NOT_FOUND');
  assert.equal(missingResponse.body.includes(tempRoot), false);

  const aiResponse = await request(instance, '/api/ai/status');
  assert.equal(aiResponse.status, 200);
  const ai = parseJson<StudioAiStatus>(aiResponse);
  assert.equal(ai.configured, true);
  assert.equal(ai.available, true);
  assert.equal(ai.status, 'ready');
  assert.equal(ai.provider, 'tokenrouter');
  assert.equal(ai.model, 'tokenrouter/test-model');
  assert.equal(ai.modelId, 'deepseek/test-model');
  assert.equal(ai.apiKeyEnvVar, TEST_ENV_VAR);
  assert.equal(ai.apiKeyPresent, true);
  assert.equal(aiResponse.body.includes(SECRET_VALUE), false);
  assert.equal(aiResponse.body.includes(tempRoot), false);
  assert.equal(
    aiResponse.body.includes('https://api.tokenrouter.example/v1'),
    false,
  );

  const htmlResponse = await request(instance, '/');
  assert.equal(htmlResponse.status, 200);
  assert.match(
    String(htmlResponse.headers['content-type']),
    /^text\/html/,
  );
  assert.match(htmlResponse.body, /<div id="root"><\/div>/);
  assert.match(htmlResponse.body, /\/assets\/studio\.js/);
  assert.match(htmlResponse.body, /\/assets\/studio\.css/);
  assert.equal(htmlResponse.body.includes(SECRET_VALUE), false);

  const workspaceHtml = await request(
    instance,
    `/projects/${FIXTURE_SLUG}`,
  );
  assert.equal(workspaceHtml.status, 200);
  assert.match(workspaceHtml.body, /<div id="root"><\/div>/);

  const jsResponse = await request(instance, '/assets/studio.js');
  assert.equal(jsResponse.status, 200);
  assert.match(
    String(jsResponse.headers['content-type']),
    /^text\/javascript/,
  );
  assert.ok(jsResponse.body.length > 100_000);
  assert.equal(jsResponse.body.includes(SECRET_VALUE), false);
  assert.equal(jsResponse.body.includes(tempRoot), false);

  const cssResponse = await request(instance, '/assets/studio.css');
  assert.equal(cssResponse.status, 200);
  assert.match(String(cssResponse.headers['content-type']), /^text\/css/);
  assert.match(cssResponse.body, /--accent:/);

  const headHealth = await request(instance, '/api/health', {method: 'HEAD'});
  assert.equal(headHealth.status, 200);
  assert.equal(headHealth.body, '');
  assert.match(String(headHealth.headers['content-type']), /^application\/json/);

  const snapshotAfter = {
    project: readFileSync(
      path.join(tempRoot, 'projects', FIXTURE_SLUG, 'project.json'),
      'utf8',
    ),
    script: readFileSync(
      path.join(tempRoot, 'projects', FIXTURE_SLUG, 'script.json'),
      'utf8',
    ),
    config: readFileSync(path.join(tempRoot, 'opencode.json'), 'utf8'),
    entries: readdirSync(tempRoot).sort(),
  };
  assert.deepEqual(snapshotAfter, snapshotBefore);
  assert.deepEqual(errors, []);
});

test('read-only API reports legacy scenePlan projects, scenes, validation, and preview availability', async (t) => {
  const tempRoot = createTempRoot(t);
  writeValidLegacyProject(tempRoot);
  await writeGeneratedRegistry(tempRoot);
  const {instance, errors} = await startFixtureServer(t, tempRoot);

  const projectsResponse = await request(instance, '/api/projects');
  assert.equal(projectsResponse.status, 200);
  const projects = parseJson<StudioProjectsResponse>(projectsResponse);
  assert.equal(projects.registry.upToDate, true);
  assert.equal(projects.projects.length, 1);
  assert.equal(projects.invalidProjects.length, 0);

  const project = projects.projects[0];
  assert.ok(project);
  assert.equal(project.slug, LEGACY_FIXTURE_SLUG);
  assert.equal(project.title, 'Legacy Studio Fixture');
  assert.equal(project.planKind, 'scenePlan');
  assert.equal(project.sceneCount, 4);
  assert.equal(project.durationInFrames, 210);
  assert.equal(project.durationSeconds, 7);
  assert.equal(project.previewAvailable, true);

  const detailResponse = await request(
    instance,
    `/api/projects/${LEGACY_FIXTURE_SLUG}`,
  );
  assert.equal(detailResponse.status, 200);
  const detail = parseJson<StudioProjectDetailResponse>(detailResponse);
  assert.equal(detail.valid, true);
  if (detail.valid) {
    assert.equal(detail.project.slug, LEGACY_FIXTURE_SLUG);
    assert.equal(detail.project.title, 'Legacy Studio Fixture');
    assert.equal(detail.project.compositionId, 'LegacyStudioFixture');
    assert.equal(detail.project.planKind, 'scenePlan');
    assert.equal(detail.project.template, 'explainer');
    assert.equal(detail.project.style, 'cinematic-dark');
    assert.equal(detail.project.sceneCount, 4);
    assert.equal(detail.project.durationInFrames, 210);
    assert.equal(detail.project.durationSeconds, 7);
    assert.equal(detail.project.previewAvailable, true);
    assert.deepEqual(detail.validation, {
      slug: LEGACY_FIXTURE_SLUG,
      valid: true,
      errors: [],
    });
  }

  const scenesResponse = await request(
    instance,
    `/api/projects/${LEGACY_FIXTURE_SLUG}/scenes`,
  );
  assert.equal(scenesResponse.status, 200);
  const scenes = parseJson<StudioScenesResponse>(scenesResponse);
  assert.equal(scenes.valid, true);
  if (scenes.valid) {
    assert.equal(scenes.slug, LEGACY_FIXTURE_SLUG);
    assert.equal(scenes.planKind, 'scenePlan');
    assert.equal(scenes.fps, 30);
    assert.equal(scenes.durationInFrames, 210);
    assert.deepEqual(
      scenes.scenes.map((scene) => ({
        id: scene.id,
        component: scene.component,
        slot: scene.slot,
        title: scene.title,
        startFrame: scene.startFrame,
        durationInFrames: scene.durationInFrames,
      })),
      [
        {
          id: 'L01Hook',
          component: 'L01Hook',
          slot: 'hook',
          title: 'Legacy Hook',
          startFrame: 0,
          durationInFrames: 30,
        },
        {
          id: 'L02Problem',
          component: 'L02Problem',
          slot: 'problem',
          title: 'Legacy Problem',
          startFrame: 30,
          durationInFrames: 60,
        },
        {
          id: 'L03Solution',
          component: 'L03Solution',
          slot: 'solution',
          title: 'Legacy Solution',
          startFrame: 90,
          durationInFrames: 90,
        },
        {
          id: 'L04Cta',
          component: 'L04Cta',
          slot: 'cta',
          title: 'Legacy CTA',
          startFrame: 180,
          durationInFrames: 30,
        },
      ],
    );
    assert.equal(scenes.scenes[0]?.notes, 'Legacy opening note.');
    assert.equal(scenes.scenes[1]?.notes, undefined);
    assert.equal(scenes.scenes[2]?.notes, 'Legacy solution note.');
    assert.equal(scenes.scenes[3]?.notes, undefined);
    for (const scene of scenes.scenes) {
      assert.equal('props' in scene, false);
    }
  }

  const validationResponse = await request(
    instance,
    `/api/projects/${LEGACY_FIXTURE_SLUG}/validation`,
  );
  assert.equal(validationResponse.status, 200);
  assert.deepEqual(parseJson<StudioValidationStatus>(validationResponse), {
    slug: LEGACY_FIXTURE_SLUG,
    valid: true,
    errors: [],
  });

  assert.deepEqual(errors, []);
});

test('Studio API rejects traversal, invalid slugs, cross-origin requests, and write methods', async (t) => {
  const tempRoot = await createFixtureRoot(t);
  const {instance, errors} = await startFixtureServer(t, tempRoot);

  const safeApiErrors = [
    {
      path: `/api/projects/${'A'.repeat(3)}`,
      status: 400,
      code: 'INVALID_SLUG',
    },
    {
      path: '/api/projects/studio_fixture',
      status: 400,
      code: 'INVALID_SLUG',
    },
    {
      path: '/api/projects/%2e%2e%2fopencode.json',
      status: 400,
      code: 'INVALID_PATH',
    },
    {
      path: '/api/projects/..%5c..%5copencode.json',
      status: 400,
      code: 'INVALID_PATH',
    },
    {
      path: '/api/projects/studio-fixture%00',
      status: 400,
      code: 'INVALID_PATH',
    },
    {
      path: '/projects/%2e%2e%2fopencode.json',
      status: 400,
      code: 'INVALID_PATH',
    },
    {
      path: '/api/projects/studio-fixture/unknown',
      status: 404,
      code: 'NOT_FOUND',
    },
    {
      path: '/api/unknown',
      status: 404,
      code: 'NOT_FOUND',
    },
  ];

  for (const testCase of safeApiErrors) {
    const response = await request(instance, testCase.path);
    assert.equal(
      response.status,
      testCase.status,
      `status for ${testCase.path}`,
    );
    const body = parseJson<{error: string; message: string}>(response);
    assert.equal(body.error, testCase.code, `code for ${testCase.path}`);
    assert.equal(
      response.body.includes(SECRET_VALUE),
      false,
      `secret leaked for ${testCase.path}`,
    );
    assert.equal(
      response.body.includes(tempRoot),
      false,
      `path leaked for ${testCase.path}`,
    );
    assert.equal(
      response.body.includes('tokenrouter'),
      false,
      `config leaked for ${testCase.path}`,
    );
  }

  const directConfigRequest = await request(instance, '/opencode.json');
  assert.equal(directConfigRequest.status, 404);
  assert.equal(directConfigRequest.body.includes('tokenrouter'), false);
  assert.equal(directConfigRequest.body.includes(SECRET_VALUE), false);

  const invalidProjectRoute = await request(instance, '/projects/Bad_Slug');
  assert.equal(invalidProjectRoute.status, 404);
  assert.match(
    String(invalidProjectRoute.headers['content-type']),
    /^text\/html/,
  );

  const badHost = await request(instance, '/api/health', {
    headers: {Host: 'evil.example'},
  });
  assert.equal(badHost.status, 403);
  assert.equal(
    parseJson<{error: string}>(badHost).error,
    'FORBIDDEN_REQUEST',
  );

  const badOrigin = await request(instance, '/api/projects', {
    headers: {Origin: 'http://evil.example'},
  });
  assert.equal(badOrigin.status, 403);

  const nullOrigin = await request(instance, '/api/projects', {
    headers: {Origin: 'null'},
  });
  assert.equal(nullOrigin.status, 403);

  const crossSiteFetch = await request(instance, '/api/projects', {
    headers: {'Sec-Fetch-Site': 'cross-site'},
  });
  assert.equal(crossSiteFetch.status, 403);

  const badReferer = await request(instance, '/api/projects', {
    headers: {Referer: 'http://evil.example/page'},
  });
  assert.equal(badReferer.status, 403);

  const allowedOrigin = await request(instance, '/api/health', {
    headers: {Origin: instance.url},
  });
  assert.equal(allowedOrigin.status, 200);

  const allowedLocalhost = await request(instance, '/api/health', {
    headers: {
      Host: `localhost:${instance.port}`,
      Origin: `http://localhost:${instance.port}`,
      'Sec-Fetch-Site': 'same-origin',
    },
  });
  assert.equal(allowedLocalhost.status, 200);

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const response = await request(instance, '/api/projects', {method});
    assert.equal(response.status, 405, `method ${method}`);
    assert.equal(response.headers.allow, 'GET, HEAD');
    assert.equal(response.headers['access-control-allow-origin'], undefined);
    assert.equal(
      parseJson<{error: string}>(response).error,
      'METHOD_NOT_ALLOWED',
    );
  }

  const compatibilityResponse = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}`,
  );
  assert.equal(compatibilityResponse.status, 200);
  assert.deepEqual(
    parseJson<StudioProjectDetailResponse>(compatibilityResponse),
    await getStudioProjectDetail(tempRoot, FIXTURE_SLUG, {
      [TEST_ENV_VAR]: SECRET_VALUE,
    }),
  );

  assert.deepEqual(errors, []);
});

test('AI status is safe when configuration or API key is missing or invalid', async (t) => {
  const tempRoot = createTempRoot(t);
  writeValidScriptProject(tempRoot);
  await writeGeneratedRegistry(tempRoot);

  const missingConfig = getStudioAiStatus(tempRoot, {});
  assert.equal(missingConfig.configured, false);
  assert.equal(missingConfig.available, false);
  assert.equal(missingConfig.status, 'config-missing');
  assert.equal(missingConfig.provider, null);
  assert.equal(missingConfig.model, null);
  assert.equal(missingConfig.apiKeyEnvVar, null);
  assert.equal(JSON.stringify(missingConfig).includes(tempRoot), false);

  writeAiConfig(tempRoot);
  const missingKey = getStudioAiStatus(tempRoot, {});
  assert.equal(missingKey.configured, true);
  assert.equal(missingKey.available, false);
  assert.equal(missingKey.status, 'api-key-missing');
  assert.equal(missingKey.apiKeyPresent, false);
  assert.equal(missingKey.apiKeyEnvVar, TEST_ENV_VAR);
  assert.equal(
    missingKey.message.includes('is not set'),
    true,
  );

  writeJson(path.join(tempRoot, 'opencode.json'), {
    model: 'tokenrouter/test-model',
    providers: {
      tokenrouter: {
        env: [TEST_ENV_VAR],
        settings: {baseURL: 'https://api.tokenrouter.example/v1'},
        models: {
          'test-model': {modelID: 'deepseek/test-model'},
        },
      },
    },
  });
  const withSecret = getStudioAiStatus(tempRoot, {
    [TEST_ENV_VAR]: SECRET_VALUE,
  });
  assert.equal(withSecret.available, true);
  assert.equal(withSecret.status, 'ready');
  assert.equal(JSON.stringify(withSecret).includes(SECRET_VALUE), false);

  writeText(
    path.join(tempRoot, 'opencode.json'),
    `{"model":"tokenrouter/test-model","providers":{"tokenrouter":{"env":["${TEST_ENV_VAR}"],"secret":"${SECRET_VALUE}"`,
  );
  const invalidConfig = getStudioAiStatus(tempRoot, {
    [TEST_ENV_VAR]: SECRET_VALUE,
  });
  assert.equal(invalidConfig.configured, false);
  assert.equal(invalidConfig.available, false);
  assert.equal(invalidConfig.status, 'config-invalid');
  const serialized = JSON.stringify(invalidConfig);
  assert.equal(serialized.includes(SECRET_VALUE), false);
  assert.equal(serialized.includes(tempRoot), false);

  writeAiConfig(tempRoot);
  const {instance, errors} = await startFixtureServer(t, tempRoot, {});
  const apiResponse = await request(instance, '/api/ai/status');
  assert.equal(apiResponse.status, 200);
  const body = parseJson<StudioAiStatus>(apiResponse);
  assert.equal(body.status, 'api-key-missing');
  assert.equal(apiResponse.body.includes(tempRoot), false);
  assert.deepEqual(errors, []);
});

test('project listing helper discovers fixtures with sanitized errors without mutating disk', async (t) => {
  const tempRoot = await createFixtureRoot(t);
  const before = readdirSync(path.join(tempRoot, 'projects')).sort();
  const listing = await listStudioProjects(tempRoot, {
    [TEST_ENV_VAR]: SECRET_VALUE,
  });
  const after = readdirSync(path.join(tempRoot, 'projects')).sort();
  assert.deepEqual(after, before);
  assert.equal(listing.projects.length, 1);
  assert.equal(listing.invalidProjects.length, 1);
  assert.equal(listing.invalidProjects[0]?.errors[0], 'Project validation failed safely.');
});
