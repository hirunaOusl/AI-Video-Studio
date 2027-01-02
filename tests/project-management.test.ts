import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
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
  createStudioProject,
  deleteStudioProject,
  duplicateStudioProject,
  renameStudioProject,
  synchronizeProjectRegistry,
  type StudioProjectOperationResult,
} from '../studio/server/project-management';
import {
  getStudioProjectDetail,
  listStudioProjects,
} from '../studio/server/projects';
import {
  startStudioServer,
  type StudioServer,
} from '../studio/server/server';
import type {
  StudioProjectDeleteResponse,
  StudioProjectDetailResponse,
  StudioProjectMutationResponse,
  StudioProjectRegistrySyncResponse,
  StudioProjectsResponse,
} from '../studio/shared/api';
import {getStudioExportDimensions} from '../studio/shared/studio-render';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const writeText = (filePath: string, content: string | Buffer): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content);
};

const writeJson = (filePath: string, value: unknown): void => {
  writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

const readJson = <T = Record<string, unknown>>(filePath: string): T => {
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
};

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-project-management-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const compositionIdFor = (slug: string): string => {
  const base = slug
    .split('-')
    .filter((part) => part.length > 0)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join('');
  return /^[A-Z][A-Za-z0-9]*$/.test(base) ? base : 'Project';
};

type CanonicalProjectFixture = {
  readonly projectDir: string;
  readonly publicDir: string;
  readonly title: string;
  readonly assetBytes: Buffer;
};

const ASSET_BYTES = Buffer.from('fixture-image-bytes-hero', 'utf8');

const writeCanonicalProject = (
  tempRoot: string,
  slug: string,
  title: string,
  options: {readonly studio?: boolean; readonly asset?: boolean} = {},
): CanonicalProjectFixture => {
  const projectDir = path.join(tempRoot, 'projects', slug);
  const publicDir = path.join(tempRoot, 'public', 'projects', slug);
  const compositionId = compositionIdFor(slug);
  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title,
    description: `${title} description`,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId,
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
        id: 'problem-image',
        component: 'image',
        slot: 'problem',
        title: 'Image',
        durationInFrames: 180,
        props: {
          src: `projects/${slug}/assets/hero.png`,
          alt: 'Hero image',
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
  if (options.studio === true) {
    writeJson(path.join(projectDir, 'studio.json'), {
      revision: 1,
      schemaVersion: 1,
      kind: 'studio-document',
      projectSlug: slug,
      durationInFrames: 180,
      scenes: [
        {
          id: 'scene-image',
          component: 'image',
          slot: 'problem',
          title: 'Image',
          durationInFrames: 180,
          props: {
            src: `projects/${slug}/assets/hero.png`,
            alt: 'Hero image',
          },
        },
      ],
      tracks: [
        {
          id: 'track-video',
          kind: 'video',
          name: 'Main Video',
          order: 0,
          locked: false,
          hidden: false,
          muted: false,
        },
        {
          id: 'track-overlay',
          kind: 'overlay',
          name: 'Overlays',
          order: 1,
          locked: false,
          hidden: false,
          muted: false,
        },
        {
          id: 'track-audio',
          kind: 'audio',
          name: 'Audio',
          order: 2,
          locked: false,
          hidden: false,
          muted: false,
        },
      ],
      clips: [
        {
          id: 'clip-image',
          trackId: 'track-video',
          kind: 'scene',
          refId: 'scene-image',
          startFrame: 0,
          durationInFrames: 180,
          sourceStartFrame: 0,
        },
      ],
      overlays: [],
      transitions: [],
      audio: [],
    });
  }
  if (options.asset === true) {
    writeText(
      path.join(publicDir, 'assets', 'hero.png'),
      ASSET_BYTES,
    );
  }
  return {projectDir, publicDir, title, assetBytes: ASSET_BYTES};
};

const writeLegacyProject = (
  tempRoot: string,
  slug: string,
  title: string,
): {readonly projectDir: string; readonly title: string} => {
  const projectDir = path.join(tempRoot, 'projects', slug);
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
    compositionId: `${compositionIdFor(slug)}Legacy`,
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
  return {projectDir, title};
};

const writeGeneratedRegistry = async (tempRoot: string): Promise<string> => {
  const discovery = await discoverProjects(tempRoot);
  const source = generateProjectsRegistrySource(discovery);
  writeText(path.join(tempRoot, GENERATED_PROJECTS_RELATIVE_PATH), source);
  return source;
};

const registryPath = (tempRoot: string): string => {
  return path.join(tempRoot, GENERATED_PROJECTS_RELATIVE_PATH);
};

const breakRegistryWithDirectory = (tempRoot: string): void => {
  const target = registryPath(tempRoot);
  rmSync(target, {recursive: true, force: true});
  mkdirSync(target, {recursive: true});
};

const stagingEntries = (tempRoot: string): string[] => {
  const projectsDir = path.join(tempRoot, 'projects');
  if (!existsSync(projectsDir)) {
    return [];
  }
  return readdirSync(projectsDir).filter((name) =>
    name.startsWith('.studio-project-op-'),
  );
};

const expectSuccess = <T>(
  result: StudioProjectOperationResult<T>,
): T => {
  assert.equal(
    result.ok,
    true,
    result.ok ? '' : `${result.code}: ${result.message}`,
  );
  if (!result.ok) {
    throw new Error('Expected project operation to succeed.');
  }
  return result.value;
};

const expectFailure = <T>(
  result: StudioProjectOperationResult<T>,
  code: string,
  status: number,
): void => {
  assert.equal(
    result.ok,
    false,
    `Expected ${code} failure but operation succeeded.`,
  );
  if (result.ok) {
    return;
  }
  assert.equal(result.code, code);
  assert.equal(result.status, status);
};

const tryCreateJunction = (
  t: {skip: (message?: string) => void},
  target: string,
  linkPath: string,
): boolean => {
  try {
    mkdirSync(path.dirname(linkPath), {recursive: true});
    symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') {
      t.skip(`Directory links are unavailable in this environment (${code}).`);
      return false;
    }
    throw error;
  }
};

const projectBackupDirectories = (tempRoot: string): string[] => {
  const dir = path.join(tempRoot, 'out', 'studio-backups', 'projects');
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir).sort();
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
    readonly body?: string | Buffer;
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
    if (options.body !== undefined) {
      req.end(options.body);
    } else {
      req.end();
    }
  });
};

const parseJson = <T>(response: TestResponse): T => {
  assert.match(String(response.headers['content-type']), /^application\/json/);
  return JSON.parse(response.body) as T;
};

const postJson = (
  server: StudioServer,
  requestPath: string,
  payload: unknown,
  headers: Record<string, string> = {},
): Promise<TestResponse> => {
  return request(server, requestPath, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
    body: JSON.stringify(payload),
  });
};

test('createStudioProject creates a validated starter project and synchronizes the registry', async (t) => {
  const tempRoot = createTempRoot(t);
  const created = expectSuccess(
    await createStudioProject(tempRoot, {}, {
      slug: 'new-video',
      title: 'New Video',
      description: 'Created from the dashboard.',
      aspectRatio: '16:9',
      resolution: '720p',
      fps: 24,
    }),
  );
  const expectedDimensions = getStudioExportDimensions('720p', '16:9');

  assert.equal(created.registrySynced, true);
  assert.equal(created.backupPath, undefined);
  assert.equal(created.project.slug, 'new-video');
  assert.equal(created.project.title, 'New Video');
  assert.equal(created.project.description, 'Created from the dashboard.');
  assert.equal(created.project.template, 'explainer');
  assert.equal(created.project.style, 'cinematic-dark');
  assert.equal(created.project.planKind, 'script');
  assert.equal(created.project.fps, 24);
  assert.equal(created.project.width, expectedDimensions.width);
  assert.equal(created.project.height, expectedDimensions.height);
  assert.equal(created.project.aspectRatio, '16:9');
  assert.equal(created.project.durationInFrames, 720);
  assert.equal(created.project.sceneCount, 4);
  assert.equal(created.project.previewAvailable, true);
  assert.equal(created.project.hasStudioDocument, false);
  assert.ok(Number.isFinite(Date.parse(created.project.createdAt)));
  assert.ok(Number.isFinite(Date.parse(created.project.updatedAt)));

  const projectDir = path.join(tempRoot, 'projects', 'new-video');
  assert.equal(existsSync(path.join(projectDir, 'project.json')), true);
  assert.equal(existsSync(path.join(projectDir, 'script.json')), true);
  assert.equal(existsSync(path.join(projectDir, 'studio.json')), false);

  const discovery = await discoverProjects(tempRoot);
  assert.equal(discovery.valid.length, 1);
  assert.equal(discovery.invalid.length, 0);
  assert.equal(
    readFileSync(registryPath(tempRoot), 'utf8'),
    generateProjectsRegistrySource(discovery),
  );

  const listing = await listStudioProjects(tempRoot, {});
  assert.equal(listing.projects.length, 1);
  assert.equal(listing.projects[0]?.slug, 'new-video');
  assert.equal(listing.registry.upToDate, true);
  const detail = await getStudioProjectDetail(tempRoot, 'new-video', {});
  assert.equal(detail?.valid, true);
  assert.equal(detail?.valid === true ? detail.project.slug : '', 'new-video');

  const longTitle = `Long title ${'x'.repeat(140)}`;
  const longProject = expectSuccess(
    await createStudioProject(tempRoot, {}, {
      slug: 'long-title-video',
      title: longTitle,
    }),
  );
  assert.equal(longProject.project.title, longTitle);
  assert.equal(longProject.project.fps, 30);
  assert.equal(longProject.project.hasStudioDocument, false);

  expectFailure(
    await createStudioProject(tempRoot, {}, {
      slug: 'title-conflict',
      title: 'new video',
    }),
    'PROJECT_TITLE_CONFLICT',
    409,
  );
  expectFailure(
    await createStudioProject(tempRoot, {}, {
      slug: 'new-video',
      title: 'A different title',
    }),
    'PROJECT_SLUG_CONFLICT',
    409,
  );
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'title-conflict')), false);

  for (const badSlug of ['../escape-attempt', 'UPPER', 'bad_slug', 'a--b', 'a/b', 'a b']) {
    expectFailure(
      await createStudioProject(tempRoot, {}, {
        slug: badSlug,
        title: 'Bad slug project',
      }),
      'INVALID_SLUG',
      400,
    );
  }
  assert.equal(existsSync(path.join(tempRoot, 'escape-attempt')), false);
  expectFailure(
    await createStudioProject(tempRoot, {}, {
      slug: 'extra-field',
      title: 'Extra field',
      unexpected: true,
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  expectFailure(
    await createStudioProject(tempRoot, {}, {
      slug: 'blank-title',
      title: '   ',
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  expectFailure(
    await createStudioProject(tempRoot, {}, {
      slug: 'bad-fps',
      title: 'Bad FPS',
      fps: 0,
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  expectFailure(
    await createStudioProject(tempRoot, {}, {
      slug: 'bad-aspect',
      title: 'Bad Aspect',
      aspectRatio: '9:16',
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  assert.deepEqual(stagingEntries(tempRoot), []);
});

test('renameStudioProject updates title, slug, Studio document paths, assets, and legacy projects safely', async (t) => {
  const tempRoot = createTempRoot(t);
  const alpha = writeCanonicalProject(tempRoot, 'alpha', 'Alpha Project', {
    studio: true,
    asset: true,
  });
  writeLegacyProject(tempRoot, 'legacy-one', 'Legacy One');
  await writeGeneratedRegistry(tempRoot);
  await new Promise((resolve) => setTimeout(resolve, 25));
  const beforeRename = await getStudioProjectDetail(tempRoot, 'alpha', {});
  assert.equal(beforeRename?.valid, true);
  const originalCreatedAt =
    beforeRename !== null && beforeRename.valid
      ? beforeRename.project.createdAt
      : '';
  const originalUpdatedAt =
    beforeRename !== null && beforeRename.valid
      ? beforeRename.project.updatedAt
      : '';

  await new Promise((resolve) => setTimeout(resolve, 25));
  const renamedTitle = expectSuccess(
    await renameStudioProject(tempRoot, {}, 'alpha', {
      title: 'Alpha Renamed',
    }),
  );
  assert.equal(renamedTitle.project.createdAt, originalCreatedAt);
  assert.notEqual(renamedTitle.project.updatedAt, originalUpdatedAt);
  assert.equal(
    Date.parse(renamedTitle.project.updatedAt) >
      Date.parse(originalUpdatedAt),
    true,
  );
  assert.equal(renamedTitle.project.slug, 'alpha');
  assert.equal(renamedTitle.project.title, 'Alpha Renamed');
  assert.equal(renamedTitle.project.hasStudioDocument, true);
  assert.equal(renamedTitle.registrySynced, true);
  assert.notEqual(renamedTitle.backupPath, undefined);
  assert.equal(
    readJson<{title: string}>(path.join(alpha.projectDir, 'project.json')).title,
    'Alpha Renamed',
  );
  assert.equal(
    readJson<{title: string}>(path.join(alpha.projectDir, 'script.json')).title,
    'Alpha Renamed',
  );
  assert.equal(
    readJson<{projectSlug: string}>(path.join(alpha.projectDir, 'studio.json'))
      .projectSlug,
    'alpha',
  );
  const titleBackupDir = path.join(
    tempRoot,
    ...(renamedTitle.backupPath ?? '').split('/'),
  );
  assert.equal(
    existsSync(path.join(titleBackupDir, 'project', 'project.json')),
    true,
  );
  assert.equal(
    existsSync(path.join(titleBackupDir, 'public', 'assets', 'hero.png')),
    true,
  );

  await new Promise((resolve) => setTimeout(resolve, 25));
  const renamedSlug = expectSuccess(
    await renameStudioProject(tempRoot, {}, 'alpha', {
      newSlug: 'alpha-renamed',
    }),
  );
  assert.equal(renamedSlug.project.createdAt, originalCreatedAt);
  assert.equal(
    Date.parse(renamedSlug.project.updatedAt) >
      Date.parse(renamedTitle.project.updatedAt),
    true,
  );
  assert.equal(renamedSlug.project.slug, 'alpha-renamed');
  assert.equal(renamedSlug.project.title, 'Alpha Renamed');
  assert.equal(renamedSlug.project.hasStudioDocument, true);
  assert.equal(renamedSlug.project.previewAvailable, true);
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'alpha')), false);
  assert.equal(existsSync(path.join(tempRoot, 'public', 'projects', 'alpha')), false);

  const renamedDir = path.join(tempRoot, 'projects', 'alpha-renamed');
  const renamedPublicDir = path.join(tempRoot, 'public', 'projects', 'alpha-renamed');
  const renamedManifest = readJson<{slug: string; title: string}>(path.join(renamedDir, 'project.json'));
  assert.equal(renamedManifest.slug, 'alpha-renamed');
  assert.equal(renamedManifest.title, 'Alpha Renamed');
  const renamedScript = readJson<{
    projectSlug: string;
    scenes: Array<{props?: {src?: string}}>;
  }>(path.join(renamedDir, 'script.json'));
  assert.equal(renamedScript.projectSlug, 'alpha-renamed');
  assert.equal(
    renamedScript.scenes[1]?.props?.src,
    'projects/alpha-renamed/assets/hero.png',
  );
  const renamedStudio = readJson<{
    projectSlug: string;
    revision: number;
    scenes: Array<{props?: {src?: string}}>;
  }>(path.join(renamedDir, 'studio.json'));
  assert.equal(renamedStudio.projectSlug, 'alpha-renamed');
  assert.equal(renamedStudio.revision, 1);
  assert.equal(
    renamedStudio.scenes[0]?.props?.src,
    'projects/alpha-renamed/assets/hero.png',
  );
  assert.deepEqual(
    readFileSync(path.join(renamedPublicDir, 'assets', 'hero.png')),
    alpha.assetBytes,
  );
  const slugBackupDirs = projectBackupDirectories(tempRoot).filter((name) =>
    name.startsWith('rename-alpha-'),
  );
  assert.ok(slugBackupDirs.length >= 2);
  assert.match(renamedSlug.backupPath ?? '', /^out\/studio-backups\/projects\/rename-alpha-/);

  const renamedLegacy = expectSuccess(
    await renameStudioProject(tempRoot, {}, 'legacy-one', {
      newSlug: 'legacy-renamed',
      title: 'Legacy Renamed',
    }),
  );
  assert.equal(renamedLegacy.project.slug, 'legacy-renamed');
  assert.equal(renamedLegacy.project.title, 'Legacy Renamed');
  assert.equal(renamedLegacy.project.planKind, 'scenePlan');
  assert.equal(renamedLegacy.project.sceneCount, 4);
  const legacyDir = path.join(tempRoot, 'projects', 'legacy-renamed');
  assert.equal(existsSync(path.join(legacyDir, 'scene-plan.json')), true);
  assert.equal(existsSync(path.join(legacyDir, 'scenes', 'index.ts')), true);
  assert.equal(
    readJson<{projectSlug: string}>(path.join(legacyDir, 'scene-plan.json'))
      .projectSlug,
    'legacy-renamed',
  );
  assert.equal(
    readJson<{title: string}>(path.join(legacyDir, 'project.json')).title,
    'Legacy Renamed',
  );
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'legacy-one')), false);

  const discovery = await discoverProjects(tempRoot);
  assert.equal(discovery.valid.length, 2);
  assert.equal(discovery.invalid.length, 0);
  assert.equal(
    readFileSync(registryPath(tempRoot), 'utf8'),
    generateProjectsRegistrySource(discovery),
  );

  const alphaBeforeConflict = readFileSync(
    path.join(renamedDir, 'project.json'),
    'utf8',
  );
  expectFailure(
    await renameStudioProject(tempRoot, {}, 'alpha-renamed', {
      newSlug: 'legacy-renamed',
    }),
    'PROJECT_SLUG_CONFLICT',
    409,
  );
  expectFailure(
    await renameStudioProject(tempRoot, {}, 'alpha-renamed', {
      title: 'legacy renamed',
    }),
    'PROJECT_TITLE_CONFLICT',
    409,
  );
  expectFailure(
    await renameStudioProject(tempRoot, {}, 'alpha-renamed', {
      newSlug: 'alpha-renamed',
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  expectFailure(
    await renameStudioProject(tempRoot, {}, 'missing-project', {
      title: 'Missing',
    }),
    'PROJECT_NOT_FOUND',
    404,
  );
  expectFailure(
    await renameStudioProject(tempRoot, {}, 'alpha-renamed', {
      newSlug: '../escape',
    }),
    'INVALID_SLUG',
    400,
  );
  expectFailure(
    await renameStudioProject(tempRoot, {}, 'alpha-renamed', {
      title: 'Alpha Renamed',
      unexpected: true,
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  expectFailure(
    await renameStudioProject(tempRoot, {}, 'alpha-renamed', {
      title: '   ',
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  assert.equal(
    readFileSync(path.join(renamedDir, 'project.json'), 'utf8'),
    alphaBeforeConflict,
  );
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'legacy-renamed')), true);
  assert.deepEqual(stagingEntries(tempRoot), []);
});

test('duplicateStudioProject copies Studio documents and local assets independently and preserves legacy projects', async (t) => {
  const tempRoot = createTempRoot(t);
  const source = writeCanonicalProject(tempRoot, 'source', 'Source Project', {
    studio: true,
    asset: true,
  });
  const legacy = writeLegacyProject(tempRoot, 'legacy-src', 'Legacy Source');
  await writeGeneratedRegistry(tempRoot);

  const sourceSnapshot = {
    project: readFileSync(path.join(source.projectDir, 'project.json')),
    script: readFileSync(path.join(source.projectDir, 'script.json')),
    studio: readFileSync(path.join(source.projectDir, 'studio.json')),
    asset: readFileSync(path.join(source.publicDir, 'assets', 'hero.png')),
  };
  const legacyScenePlanSnapshot = readFileSync(
    path.join(legacy.projectDir, 'scene-plan.json'),
  );

  const duplicated = expectSuccess(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: 'source-copy',
      newTitle: 'Source Copy',
    }),
  );
  assert.equal(duplicated.project.slug, 'source-copy');
  assert.equal(duplicated.project.title, 'Source Copy');
  assert.equal(duplicated.project.hasStudioDocument, true);
  assert.equal(duplicated.project.previewAvailable, true);
  assert.equal(duplicated.project.planKind, 'script');
  assert.equal(duplicated.registrySynced, true);
  assert.equal(duplicated.backupPath, undefined);
  assert.notEqual(
    duplicated.project.compositionId,
    readJson<{compositionId: string}>(path.join(source.projectDir, 'project.json'))
      .compositionId,
  );

  const copyDir = path.join(tempRoot, 'projects', 'source-copy');
  const copyPublicDir = path.join(tempRoot, 'public', 'projects', 'source-copy');
  const copyManifest = readJson<{
    slug: string;
    title: string;
    compositionId: string;
  }>(path.join(copyDir, 'project.json'));
  assert.equal(copyManifest.slug, 'source-copy');
  assert.equal(copyManifest.title, 'Source Copy');
  assert.equal(copyManifest.compositionId, duplicated.project.compositionId);
  const copyScript = readJson<{
    projectSlug: string;
    title: string;
    scenes: Array<{props?: {src?: string}}>;
  }>(path.join(copyDir, 'script.json'));
  assert.equal(copyScript.projectSlug, 'source-copy');
  assert.equal(copyScript.title, 'Source Copy');
  assert.equal(
    copyScript.scenes[1]?.props?.src,
    'projects/source-copy/assets/hero.png',
  );
  const copyStudio = readJson<{
    projectSlug: string;
    revision: number;
    scenes: Array<{props?: {src?: string}}>;
  }>(path.join(copyDir, 'studio.json'));
  assert.equal(copyStudio.projectSlug, 'source-copy');
  assert.equal(copyStudio.revision, 1);
  assert.equal(
    copyStudio.scenes[0]?.props?.src,
    'projects/source-copy/assets/hero.png',
  );
  assert.deepEqual(
    readFileSync(path.join(copyPublicDir, 'assets', 'hero.png')),
    source.assetBytes,
  );

  assert.deepEqual(
    readFileSync(path.join(source.projectDir, 'project.json')),
    sourceSnapshot.project,
  );
  assert.deepEqual(
    readFileSync(path.join(source.projectDir, 'script.json')),
    sourceSnapshot.script,
  );
  assert.deepEqual(
    readFileSync(path.join(source.projectDir, 'studio.json')),
    sourceSnapshot.studio,
  );
  assert.deepEqual(
    readFileSync(path.join(source.publicDir, 'assets', 'hero.png')),
    sourceSnapshot.asset,
  );

  // The duplicate owns independent files; editing it must not touch the source.
  writeJson(path.join(copyDir, 'studio.json'), {
    ...copyStudio,
    revision: 2,
  });
  assert.deepEqual(
    readFileSync(path.join(source.projectDir, 'studio.json')),
    sourceSnapshot.studio,
  );

  const legacyCopy = expectSuccess(
    await duplicateStudioProject(tempRoot, {}, 'legacy-src', {
      newSlug: 'legacy-copy',
      newTitle: 'Legacy Copy',
    }),
  );
  assert.equal(legacyCopy.project.slug, 'legacy-copy');
  assert.equal(legacyCopy.project.title, 'Legacy Copy');
  assert.equal(legacyCopy.project.planKind, 'scenePlan');
  assert.equal(legacyCopy.project.hasStudioDocument, false);
  const legacyCopyDir = path.join(tempRoot, 'projects', 'legacy-copy');
  assert.equal(existsSync(path.join(legacyCopyDir, 'scene-plan.json')), true);
  assert.equal(existsSync(path.join(legacyCopyDir, 'scenes', 'index.ts')), true);
  assert.equal(
    readJson<{projectSlug: string}>(path.join(legacyCopyDir, 'scene-plan.json'))
      .projectSlug,
    'legacy-copy',
  );
  assert.notEqual(
    readJson<{compositionId: string}>(path.join(legacyCopyDir, 'project.json'))
      .compositionId,
    readJson<{compositionId: string}>(path.join(legacy.projectDir, 'project.json'))
      .compositionId,
  );
  assert.deepEqual(
    readFileSync(path.join(legacy.projectDir, 'scene-plan.json')),
    legacyScenePlanSnapshot,
  );

  const discovery = await discoverProjects(tempRoot);
  assert.equal(discovery.valid.length, 4);
  assert.equal(discovery.invalid.length, 0);
  assert.equal(
    readFileSync(registryPath(tempRoot), 'utf8'),
    generateProjectsRegistrySource(discovery),
  );

  const copyBeforeConflict = readFileSync(
    path.join(copyDir, 'project.json'),
    'utf8',
  );
  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: 'source-copy',
      newTitle: 'Another Copy',
    }),
    'PROJECT_SLUG_CONFLICT',
    409,
  );
  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: 'source',
      newTitle: 'Different Title',
    }),
    'PROJECT_SLUG_CONFLICT',
    409,
  );
  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: 'source-copy-2',
      newTitle: 'source project',
    }),
    'PROJECT_TITLE_CONFLICT',
    409,
  );
  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: 'source-copy-2',
      newTitle: 'Source Copy',
    }),
    'PROJECT_TITLE_CONFLICT',
    409,
  );
  assert.equal(
    readFileSync(path.join(copyDir, 'project.json'), 'utf8'),
    copyBeforeConflict,
  );
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'source-copy-2')), false);

  const assetOnlyPublic = path.join(
    tempRoot,
    'public',
    'projects',
    'asset-only',
    'assets',
  );
  writeText(path.join(assetOnlyPublic, 'keep.txt'), 'keep');
  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: 'asset-only',
      newTitle: 'Asset Only',
    }),
    'PROJECT_ASSET_PATH_CONFLICT',
    409,
  );
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'asset-only')), false);
  assert.equal(readFileSync(path.join(assetOnlyPublic, 'keep.txt'), 'utf8'), 'keep');

  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'missing-source', {
      newSlug: 'copy-missing',
      newTitle: 'Copy Missing',
    }),
    'PROJECT_NOT_FOUND',
    404,
  );
  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: '../escape',
      newTitle: 'Escape Copy',
    }),
    'INVALID_SLUG',
    400,
  );
  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: 'missing-title',
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'source', {
      newSlug: 'extra-field',
      newTitle: 'Extra Field',
      extra: true,
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  assert.deepEqual(stagingEntries(tempRoot), []);
});

test('deleteStudioProject requires confirmation, creates backups, and removes project assets', async (t) => {
  const tempRoot = createTempRoot(t);
  const doomed = writeCanonicalProject(tempRoot, 'doomed', 'Doomed Project', {
    studio: true,
    asset: true,
  });
  await writeGeneratedRegistry(tempRoot);

  expectFailure(
    await deleteStudioProject(tempRoot, {}, 'doomed', {
      confirmSlug: 'wrong-slug',
    }),
    'PROJECT_DELETE_CONFIRMATION_REQUIRED',
    400,
  );
  expectFailure(
    await deleteStudioProject(tempRoot, {}, 'doomed', {}),
    'PROJECT_DELETE_CONFIRMATION_REQUIRED',
    400,
  );
  expectFailure(
    await deleteStudioProject(tempRoot, {}, 'doomed', {
      confirmSlug: 'doomed',
      extra: true,
    }),
    'INVALID_PROJECT_INPUT',
    400,
  );
  expectFailure(
    await deleteStudioProject(tempRoot, {}, '../escape', {
      confirmSlug: '../escape',
    }),
    'INVALID_SLUG',
    400,
  );
  assert.equal(existsSync(doomed.projectDir), true);
  assert.equal(existsSync(doomed.publicDir), true);
  assert.deepEqual(projectBackupDirectories(tempRoot), []);

  const deleted = expectSuccess(
    await deleteStudioProject(tempRoot, {}, 'doomed', {
      confirmSlug: 'doomed',
    }),
  );
  assert.equal(deleted.deletedSlug, 'doomed');
  assert.equal(deleted.registrySynced, true);
  assert.match(deleted.backupPath, /^out\/studio-backups\/projects\/delete-doomed-/);
  const backupDir = path.join(tempRoot, ...deleted.backupPath.split('/'));
  assert.equal(existsSync(path.join(backupDir, 'project', 'project.json')), true);
  assert.equal(existsSync(path.join(backupDir, 'project', 'studio.json')), true);
  assert.deepEqual(
    readFileSync(path.join(backupDir, 'public', 'assets', 'hero.png')),
    doomed.assetBytes,
  );
  assert.equal(existsSync(doomed.projectDir), false);
  assert.equal(existsSync(doomed.publicDir), false);

  const discovery = await discoverProjects(tempRoot);
  assert.equal(discovery.valid.length, 0);
  assert.equal(
    readFileSync(registryPath(tempRoot), 'utf8'),
    generateProjectsRegistrySource(discovery),
  );
  const listing = await listStudioProjects(tempRoot, {});
  assert.equal(listing.projects.length, 0);
  assert.equal(listing.registry.upToDate, true);

  expectFailure(
    await deleteStudioProject(tempRoot, {}, 'doomed', {
      confirmSlug: 'doomed',
    }),
    'PROJECT_NOT_FOUND',
    404,
  );
  assert.deepEqual(stagingEntries(tempRoot), []);
});

test('synchronizeProjectRegistry writes stale registries and reports counts', async (t) => {
  const tempRoot = createTempRoot(t);
  writeCanonicalProject(tempRoot, 'sync-one', 'Sync One');
  const initialSource = await writeGeneratedRegistry(tempRoot);

  const upToDate = await synchronizeProjectRegistry(tempRoot);
  assert.deepEqual(upToDate, {
    synchronized: true,
    wrote: false,
    validProjectCount: 1,
    invalidProjectCount: 0,
  });

  writeCanonicalProject(tempRoot, 'sync-two', 'Sync Two');
  const updated = await synchronizeProjectRegistry(tempRoot);
  assert.equal(updated.synchronized, true);
  assert.equal(updated.wrote, true);
  assert.equal(updated.validProjectCount, 2);
  assert.equal(updated.invalidProjectCount, 0);
  const updatedSource = readFileSync(registryPath(tempRoot), 'utf8');
  assert.notEqual(updatedSource, initialSource);
  assert.match(updatedSource, /sync-two/);

  const secondPass = await synchronizeProjectRegistry(tempRoot);
  assert.equal(secondPass.wrote, false);

  writeText(registryPath(tempRoot), '// stale registry\n');
  const repaired = await synchronizeProjectRegistry(tempRoot);
  assert.equal(repaired.wrote, true);
  assert.equal(
    readFileSync(registryPath(tempRoot), 'utf8'),
    generateProjectsRegistrySource(await discoverProjects(tempRoot)),
  );
});

test('failed operations roll back and clean staging directories', async (t) => {
  // Create failure: missing schema fails validation before commit.
  const createRoot = createTempRoot(t);
  rmSync(path.join(createRoot, 'contracts', 'script.schema.json'));
  expectFailure(
    await createStudioProject(createRoot, {}, {
      slug: 'validation-failure',
      title: 'Validation Failure',
    }),
    'PROJECT_VALIDATION_FAILED',
    422,
  );
  assert.equal(
    existsSync(path.join(createRoot, 'projects', 'validation-failure')),
    false,
  );
  assert.deepEqual(stagingEntries(createRoot), []);

  // Create failure after commit: broken registry rolls back the new project.
  const createRoot2 = createTempRoot(t);
  breakRegistryWithDirectory(createRoot2);
  expectFailure(
    await createStudioProject(createRoot2, {}, {
      slug: 'rollback-create',
      title: 'Rollback Create',
    }),
    'REGISTRY_SYNC_FAILED',
    500,
  );
  assert.equal(
    existsSync(path.join(createRoot2, 'projects', 'rollback-create')),
    false,
  );
  assert.deepEqual(stagingEntries(createRoot2), []);
  assert.equal(
    statSync(registryPath(createRoot2)).isDirectory(),
    true,
  );

  // Duplicate failure: new project and copied public assets are removed.
  const duplicateRoot = createTempRoot(t);
  const duplicateSource = writeCanonicalProject(
    duplicateRoot,
    'source',
    'Source Project',
    {studio: true, asset: true},
  );
  await writeGeneratedRegistry(duplicateRoot);
  const sourceProjectBefore = readFileSync(
    path.join(duplicateSource.projectDir, 'project.json'),
    'utf8',
  );
  const sourceStudioBefore = readFileSync(
    path.join(duplicateSource.projectDir, 'studio.json'),
    'utf8',
  );
  const sourceAssetBefore = readFileSync(
    path.join(duplicateSource.publicDir, 'assets', 'hero.png'),
  );
  breakRegistryWithDirectory(duplicateRoot);
  expectFailure(
    await duplicateStudioProject(duplicateRoot, {}, 'source', {
      newSlug: 'copy-fail',
      newTitle: 'Copy Fail',
    }),
    'REGISTRY_SYNC_FAILED',
    500,
  );
  assert.equal(existsSync(path.join(duplicateRoot, 'projects', 'copy-fail')), false);
  assert.equal(
    existsSync(path.join(duplicateRoot, 'public', 'projects', 'copy-fail')),
    false,
  );
  assert.equal(
    readFileSync(path.join(duplicateSource.projectDir, 'project.json'), 'utf8'),
    sourceProjectBefore,
  );
  assert.equal(
    readFileSync(path.join(duplicateSource.projectDir, 'studio.json'), 'utf8'),
    sourceStudioBefore,
  );
  assert.deepEqual(
    readFileSync(path.join(duplicateSource.publicDir, 'assets', 'hero.png')),
    sourceAssetBefore,
  );
  assert.deepEqual(stagingEntries(duplicateRoot), []);

  // Rename failure: old project and public assets are restored from backup.
  const renameRoot = createTempRoot(t);
  const renameSource = writeCanonicalProject(renameRoot, 'source', 'Source Project', {
    studio: true,
    asset: true,
  });
  await writeGeneratedRegistry(renameRoot);
  const renameProjectBefore = readFileSync(
    path.join(renameSource.projectDir, 'project.json'),
    'utf8',
  );
  const renameStudioBefore = readFileSync(
    path.join(renameSource.projectDir, 'studio.json'),
    'utf8',
  );
  const renameAssetBefore = readFileSync(
    path.join(renameSource.publicDir, 'assets', 'hero.png'),
  );
  breakRegistryWithDirectory(renameRoot);
  expectFailure(
    await renameStudioProject(renameRoot, {}, 'source', {
      newSlug: 'renamed-fail',
      title: 'Renamed Fail',
    }),
    'REGISTRY_SYNC_FAILED',
    500,
  );
  assert.equal(existsSync(path.join(renameRoot, 'projects', 'renamed-fail')), false);
  assert.equal(existsSync(path.join(renameRoot, 'public', 'projects', 'renamed-fail')), false);
  assert.equal(
    readFileSync(path.join(renameSource.projectDir, 'project.json'), 'utf8'),
    renameProjectBefore,
  );
  assert.equal(
    readFileSync(path.join(renameSource.projectDir, 'studio.json'), 'utf8'),
    renameStudioBefore,
  );
  assert.deepEqual(
    readFileSync(path.join(renameSource.publicDir, 'assets', 'hero.png')),
    renameAssetBefore,
  );
  assert.ok(
    projectBackupDirectories(renameRoot).some((name) =>
      name.startsWith('rename-source-'),
    ),
  );
  assert.deepEqual(stagingEntries(renameRoot), []);

  // Delete failure: project and public assets are restored from backup.
  const deleteRoot = createTempRoot(t);
  const deleteSource = writeCanonicalProject(deleteRoot, 'source', 'Source Project', {
    studio: true,
    asset: true,
  });
  await writeGeneratedRegistry(deleteRoot);
  const deleteProjectBefore = readFileSync(
    path.join(deleteSource.projectDir, 'project.json'),
    'utf8',
  );
  const deleteStudioBefore = readFileSync(
    path.join(deleteSource.projectDir, 'studio.json'),
    'utf8',
  );
  const deleteAssetBefore = readFileSync(
    path.join(deleteSource.publicDir, 'assets', 'hero.png'),
  );
  breakRegistryWithDirectory(deleteRoot);
  expectFailure(
    await deleteStudioProject(deleteRoot, {}, 'source', {
      confirmSlug: 'source',
    }),
    'REGISTRY_SYNC_FAILED',
    500,
  );
  assert.equal(
    readFileSync(path.join(deleteSource.projectDir, 'project.json'), 'utf8'),
    deleteProjectBefore,
  );
  assert.equal(
    readFileSync(path.join(deleteSource.projectDir, 'studio.json'), 'utf8'),
    deleteStudioBefore,
  );
  assert.deepEqual(
    readFileSync(path.join(deleteSource.publicDir, 'assets', 'hero.png')),
    deleteAssetBefore,
  );
  assert.ok(
    projectBackupDirectories(deleteRoot).some((name) =>
      name.startsWith('delete-source-'),
    ),
  );
  assert.deepEqual(stagingEntries(deleteRoot), []);
});

test('project operations reject project, public, and backup junction attacks', async (t) => {
  const tempRoot = createTempRoot(t);
  const outsideDir = path.join(tempRoot, 'outside-target');
  writeText(path.join(outsideDir, 'marker.txt'), 'outside-marker');

  // A project slug path that is a junction must never be followed or deleted.
  const projectsDir = path.join(tempRoot, 'projects');
  mkdirSync(projectsDir, {recursive: true});
  if (!tryCreateJunction(t, outsideDir, path.join(projectsDir, 'evil-link'))) {
    return;
  }
  expectFailure(
    await deleteStudioProject(tempRoot, {}, 'evil-link', {
      confirmSlug: 'evil-link',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  expectFailure(
    await renameStudioProject(tempRoot, {}, 'evil-link', {
      title: 'Evil Rename',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  expectFailure(
    await createStudioProject(tempRoot, {}, {
      slug: 'evil-link',
      title: 'Evil Create',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  assert.equal(
    readFileSync(path.join(outsideDir, 'marker.txt'), 'utf8'),
    'outside-marker',
  );

  // A public asset directory junction must be rejected without touching project.
  const tempRoot2 = createTempRoot(t);
  const safeProject = writeCanonicalProject(tempRoot2, 'safe-project', 'Safe Project');
  const outsideAssets = path.join(tempRoot2, 'outside-assets');
  writeText(path.join(outsideAssets, 'marker.txt'), 'outside-assets');
  if (
    !tryCreateJunction(
      t,
      outsideAssets,
      path.join(tempRoot2, 'public', 'projects', 'safe-project'),
    )
  ) {
    return;
  }
  await writeGeneratedRegistry(tempRoot2);
  expectFailure(
    await deleteStudioProject(tempRoot2, {}, 'safe-project', {
      confirmSlug: 'safe-project',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  expectFailure(
    await renameStudioProject(tempRoot2, {}, 'safe-project', {
      title: 'Safe Project Renamed',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  expectFailure(
    await duplicateStudioProject(tempRoot2, {}, 'safe-project', {
      newSlug: 'safe-copy',
      newTitle: 'Safe Copy',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  assert.equal(existsSync(safeProject.projectDir), true);
  assert.equal(
    readFileSync(path.join(outsideAssets, 'marker.txt'), 'utf8'),
    'outside-assets',
  );
  assert.equal(existsSync(path.join(tempRoot2, 'projects', 'safe-copy')), false);

  // A backup directory junction must not redirect writes outside the root.
  const tempRoot3 = createTempRoot(t);
  const backupProject = writeCanonicalProject(tempRoot3, 'backup-project', 'Backup Project');
  await writeGeneratedRegistry(tempRoot3);
  const outsideBackup = path.join(tempRoot3, 'outside-backup');
  mkdirSync(outsideBackup, {recursive: true});
  mkdirSync(path.join(tempRoot3, 'out'), {recursive: true});
  if (
    !tryCreateJunction(
      t,
      outsideBackup,
      path.join(tempRoot3, 'out', 'studio-backups'),
    )
  ) {
    return;
  }
  expectFailure(
    await deleteStudioProject(tempRoot3, {}, 'backup-project', {
      confirmSlug: 'backup-project',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  assert.equal(existsSync(backupProject.projectDir), true);
  assert.deepEqual(readdirSync(outsideBackup), []);

  // A projects directory junction must reject creation without writing outside.
  const tempRoot4 = createTempRoot(t);
  const outsideProjects = path.join(tempRoot4, 'outside-projects');
  mkdirSync(outsideProjects, {recursive: true});
  if (
    !tryCreateJunction(
      t,
      outsideProjects,
      path.join(tempRoot4, 'projects'),
    )
  ) {
    return;
  }
  expectFailure(
    await createStudioProject(tempRoot4, {}, {
      slug: 'blocked-project',
      title: 'Blocked Project',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  assert.deepEqual(readdirSync(outsideProjects), []);
});

test('duplicate and delete reject nested junctions and clean up partial copies', async (t) => {
  const tempRoot = createTempRoot(t);
  const nested = writeCanonicalProject(tempRoot, 'nested', 'Nested Junction', {
    asset: false,
  });
  const outsideDir = path.join(tempRoot, 'outside-nested');
  writeText(path.join(outsideDir, 'marker.txt'), 'outside-nested');
  if (!tryCreateJunction(t, outsideDir, path.join(nested.projectDir, 'linked'))) {
    return;
  }
  await writeGeneratedRegistry(tempRoot);

  expectFailure(
    await duplicateStudioProject(tempRoot, {}, 'nested', {
      newSlug: 'nested-copy',
      newTitle: 'Nested Copy',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'nested-copy')), false);
  assert.equal(existsSync(path.join(tempRoot, 'public', 'projects', 'nested-copy')), false);
  assert.equal(existsSync(path.join(nested.projectDir, 'project.json')), true);
  assert.equal(existsSync(path.join(nested.projectDir, 'linked')), true);
  assert.deepEqual(stagingEntries(tempRoot), []);

  expectFailure(
    await renameStudioProject(tempRoot, {}, 'nested', {
      title: 'Nested Renamed',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  assert.equal(
    readJson<{title: string}>(path.join(nested.projectDir, 'project.json')).title,
    'Nested Junction',
  );

  expectFailure(
    await deleteStudioProject(tempRoot, {}, 'nested', {
      confirmSlug: 'nested',
    }),
    'UNSAFE_PROJECT_PATH',
    409,
  );
  assert.equal(existsSync(path.join(nested.projectDir, 'project.json')), true);
  assert.equal(existsSync(path.join(nested.projectDir, 'linked')), true);
  assert.equal(
    readFileSync(path.join(outsideDir, 'marker.txt'), 'utf8'),
    'outside-nested',
  );
  assert.deepEqual(projectBackupDirectories(tempRoot), []);
  assert.deepEqual(stagingEntries(tempRoot), []);
});

test('project management API routes support create, duplicate, rename, delete, and registry sync safely', async (t) => {
  const tempRoot = createTempRoot(t);
  writeCanonicalProject(tempRoot, 'source', 'Source Project', {
    studio: true,
    asset: true,
  });
  await writeGeneratedRegistry(tempRoot);
  const errors: string[] = [];
  const server = await startStudioServer({
    rootDir: tempRoot,
    env: {},
    port: 0,
    clientBundle: {js: '// test-bundle\n', css: ''},
    onError: (message) => errors.push(message),
  });
  t.after(async () => {
    await server.close();
  });

  const createResponse = await postJson(server, '/api/projects', {
    slug: 'api-created',
    title: 'API Created',
    description: 'Created via API',
    aspectRatio: '16:9',
    resolution: '720p',
    fps: 30,
  });
  assert.equal(createResponse.status, 200);
  const created = parseJson<StudioProjectMutationResponse>(createResponse);
  assert.equal(created.project.slug, 'api-created');
  assert.equal(created.project.title, 'API Created');
  assert.equal(created.project.hasStudioDocument, false);
  assert.equal(created.registrySynced, true);

  const listAfterCreate = parseJson<StudioProjectsResponse>(
    await request(server, '/api/projects'),
  );
  assert.deepEqual(
    listAfterCreate.projects.map((project) => project.slug).sort(),
    ['api-created', 'source'],
  );
  assert.equal(listAfterCreate.registry.upToDate, true);
  assert.match(readFileSync(registryPath(tempRoot), 'utf8'), /api-created/);

  const detailAfterCreate = parseJson<StudioProjectDetailResponse>(
    await request(server, '/api/projects/api-created'),
  );
  assert.equal(detailAfterCreate.valid, true);
  assert.equal(
    detailAfterCreate.valid ? detailAfterCreate.project.slug : '',
    'api-created',
  );

  const duplicateResponse = await postJson(
    server,
    '/api/projects/source/duplicate',
    {newSlug: 'api-copy', newTitle: 'API Copy'},
  );
  assert.equal(duplicateResponse.status, 200);
  const duplicated = parseJson<StudioProjectMutationResponse>(duplicateResponse);
  assert.equal(duplicated.project.slug, 'api-copy');
  assert.equal(duplicated.project.hasStudioDocument, true);
  assert.equal(duplicated.registrySynced, true);

  const renameResponse = await postJson(
    server,
    '/api/projects/api-copy/rename',
    {newSlug: 'api-renamed', title: 'API Renamed'},
  );
  assert.equal(renameResponse.status, 200);
  const renamed = parseJson<StudioProjectMutationResponse>(renameResponse);
  assert.equal(renamed.project.slug, 'api-renamed');
  assert.equal(renamed.project.title, 'API Renamed');
  assert.match(renamed.backupPath ?? '', /^out\/studio-backups\/projects\/rename-api-copy-/);
  assert.equal((await request(server, '/api/projects/api-copy')).status, 404);
  assert.equal((await request(server, '/api/projects/api-renamed')).status, 200);

  const badDeleteResponse = await postJson(
    server,
    '/api/projects/api-renamed/delete',
    {confirmSlug: 'wrong'},
  );
  assert.equal(badDeleteResponse.status, 400);
  assert.equal(
    parseJson<{error: string}>(badDeleteResponse).error,
    'PROJECT_DELETE_CONFIRMATION_REQUIRED',
  );
  assert.equal((await request(server, '/api/projects/api-renamed')).status, 200);

  const deleteResponse = await postJson(
    server,
    '/api/projects/api-renamed/delete',
    {confirmSlug: 'api-renamed'},
  );
  assert.equal(deleteResponse.status, 200);
  const deleted = parseJson<StudioProjectDeleteResponse>(deleteResponse);
  assert.equal(deleted.deletedSlug, 'api-renamed');
  assert.equal(deleted.registrySynced, true);
  assert.match(deleted.backupPath, /^out\/studio-backups\/projects\/delete-api-renamed-/);
  assert.equal((await request(server, '/api/projects/api-renamed')).status, 404);
  assert.match(
    readFileSync(path.join(tempRoot, ...deleted.backupPath.split('/'), 'project', 'project.json'), 'utf8'),
    /API Renamed/,
  );

  // Registry sync endpoint repairs stale registries.
  writeText(registryPath(tempRoot), '// stale from test\n');
  const syncResponse = await postJson(server, '/api/registry/sync', {});
  assert.equal(syncResponse.status, 200);
  const synced = parseJson<StudioProjectRegistrySyncResponse>(syncResponse);
  assert.equal(synced.synchronized, true);
  assert.equal(synced.wrote, true);
  assert.equal(synced.validProjectCount, 2);
  assert.equal(synced.invalidProjectCount, 0);
  const syncAgain = parseJson<StudioProjectRegistrySyncResponse>(
    await postJson(server, '/api/registry/sync', {}),
  );
  assert.equal(syncAgain.wrote, false);

  // Security and validation checks on mutation routes.
  const crossOrigin = await postJson(
    server,
    '/api/projects',
    {slug: 'cross-origin', title: 'Cross Origin'},
    {Origin: 'http://evil.example'},
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'cross-origin')), false);

  const nonJson = await request(server, '/api/projects', {
    method: 'POST',
    body: JSON.stringify({slug: 'non-json', title: 'Non JSON'}),
  });
  assert.equal(nonJson.status, 415);
  assert.equal(existsSync(path.join(tempRoot, 'projects', 'non-json')), false);

  const malformed = await request(server, '/api/projects', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: '{not-json',
  });
  assert.equal(malformed.status, 400);
  assert.equal(parseJson<{error: string}>(malformed).error, 'INVALID_JSON');

  const invalidSlug = await postJson(server, '/api/projects/Bad/rename', {
    title: 'Bad',
  });
  assert.equal(invalidSlug.status, 400);
  assert.equal(parseJson<{error: string}>(invalidSlug).error, 'INVALID_SLUG');

  const wrongMethod = await request(server, '/api/projects/source/delete');
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, 'POST');
  assert.equal(parseJson<{error: string}>(wrongMethod).error, 'METHOD_NOT_ALLOWED');

  const extraField = await postJson(server, '/api/projects', {
    slug: 'extra-field',
    title: 'Extra Field',
    extra: true,
  });
  assert.equal(extraField.status, 400);
  assert.equal(
    parseJson<{error: string}>(extraField).error,
    'INVALID_PROJECT_INPUT',
  );

  const slugConflict = await postJson(server, '/api/projects', {
    slug: 'source',
    title: 'Another Source',
  });
  assert.equal(slugConflict.status, 409);
  assert.equal(
    parseJson<{error: string}>(slugConflict).error,
    'PROJECT_SLUG_CONFLICT',
  );
  assert.equal(
    createResponse.body.includes(tempRoot),
    false,
  );
  assert.equal(slugConflict.body.includes(tempRoot), false);
  assert.deepEqual(errors, []);
});
