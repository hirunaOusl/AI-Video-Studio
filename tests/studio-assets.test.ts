import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {
  importStudioProjectAsset,
  listStudioProjectAssets,
  listStudioProjectAudioAssets,
  readStudioProjectMediaAsset,
} from '../studio/server/assets';
import {startStudioServer, type StudioServer} from '../studio/server/server';
import {
  getSafeStudioImageAssets,
  isStudioImageSrcProperty,
} from '../studio/client/studio-image-assets';
import type {StudioProjectAssetsResponse} from '../studio/shared/api';
import {
  isStudioImageAssetDirectoryName,
  isStudioImageAssetFileName,
  isValidStudioImageAssetPath,
  STUDIO_IMAGE_ASSET_EXTENSIONS,
} from '../studio/shared/assets';

const FIXTURE_SLUG = 'asset-fixture';
const OTHER_SLUG = 'other-fixture';
const SECRET_VALUE = 'asset-super-secret-value-3187';
const TEST_ENV_VAR = 'STUDIO_ASSET_TEST_API_KEY';

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-assets-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  return tempRoot;
};

const writeText = (filePath: string, content: string): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
};

const writeProject = (tempRoot: string, slug: string): void => {
  writeText(
    path.join(tempRoot, 'projects', slug, 'project.json'),
    `${JSON.stringify({slug}, null, 2)}\n`,
  );
};

const writeAsset = (
  tempRoot: string,
  slug: string,
  relativePath: string,
  content = 'image',
): void => {
  writeText(
    path.join(tempRoot, 'public', 'projects', slug, relativePath),
    content,
  );
};

const writeAssetBytes = (
  tempRoot: string,
  slug: string,
  relativePath: string,
  content: Buffer,
): void => {
  const filePath = path.join(
    tempRoot,
    'public',
    'projects',
    slug,
    relativePath,
  );
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content);
};

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01,
]);
const MP3_BYTES = Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000', 'latin1');

const tryCreateSymlink = (
  t: {skip: (message?: string) => void},
  target: string,
  linkPath: string,
  type: 'file' | 'dir' | 'junction',
): boolean => {
  try {
    symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') {
      t.skip(`Symbolic links are unavailable in this environment (${code}).`);
      return false;
    }
    throw error;
  }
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
    readonly body?: string;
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
  assert.match(
    String(response.headers['content-type']),
    /^application\/json/,
    'response must be JSON',
  );
  return JSON.parse(response.body) as T;
};

const startFixtureServer = async (
  t: {after: (callback: () => void) => void},
  tempRoot: string,
): Promise<{readonly instance: StudioServer; readonly errors: string[]}> => {
  const errors: string[] = [];
  const instance = await startStudioServer({
    rootDir: tempRoot,
    env: {[TEST_ENV_VAR]: SECRET_VALUE},
    port: 0,
    clientBundle: {js: '', css: ''},
    onError: (message) => {
      errors.push(message);
    },
  });
  t.after(async () => {
    await instance.close();
  });
  return {instance, errors};
};

test('shared image asset path helpers enforce the approved project-scoped contract', () => {
  assert.deepEqual([...STUDIO_IMAGE_ASSET_EXTENSIONS], [
    'png',
    'jpg',
    'jpeg',
    'webp',
  ]);
  assert.equal(isStudioImageAssetDirectoryName('nested-v1.2'), true);
  assert.equal(isStudioImageAssetDirectoryName('.hidden'), false);
  assert.equal(isStudioImageAssetDirectoryName('bad name'), false);
  assert.equal(isStudioImageAssetFileName('hero.png'), true);
  assert.equal(isStudioImageAssetFileName('hero.jpeg'), true);
  assert.equal(isStudioImageAssetFileName('hero.webp'), true);
  assert.equal(isStudioImageAssetFileName('hero.JPG'), false);
  assert.equal(isStudioImageAssetFileName('hero.svg'), false);
  assert.equal(isStudioImageAssetFileName('.hidden.png'), false);

  const validPaths = [
    'projects/demo-explainer/hero.png',
    'projects/demo-explainer/nested/photo.jpg',
    'projects/demo-explainer/nested/deeper/scan.jpeg',
    'projects/demo-explainer/banner.webp',
  ];
  for (const assetPath of validPaths) {
    assert.equal(
      isValidStudioImageAssetPath(assetPath, 'demo-explainer'),
      true,
      assetPath,
    );
  }

  for (const invalidPath of [
    '',
    'hero.png',
    'public/projects/demo-explainer/hero.png',
    '/projects/demo-explainer/hero.png',
    'projects/demo-explainer/../secret.png',
    'projects/demo-explainer/nested\\hero.png',
    'projects/demo-explainer/hero.PNG',
    'projects/demo-explainer/hero.svg',
    'projects/demo-explainer/hero.png?download=1',
    'https://example.com/hero.png',
    'data:image/png;base64,AAAA',
    'projects/other-project/hero.png',
  ]) {
    assert.equal(
      isValidStudioImageAssetPath(invalidPath, 'demo-explainer'),
      false,
      invalidPath,
    );
  }
  assert.equal(
    isValidStudioImageAssetPath(
      'projects/demo-explainer/hero.png',
      'Bad_Slug',
    ),
    false,
  );
});

test('listStudioProjectAssets discovers only safe local images and handles empty folders', (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  writeProject(tempRoot, OTHER_SLUG);

  assert.deepEqual(
    listStudioProjectAssets(tempRoot, FIXTURE_SLUG),
    {
      ok: true,
      response: {slug: FIXTURE_SLUG, assets: []},
    },
  );

  mkdirSync(path.join(tempRoot, 'public', 'projects'), {recursive: true});
  assert.deepEqual(
    listStudioProjectAssets(tempRoot, FIXTURE_SLUG),
    {
      ok: true,
      response: {slug: FIXTURE_SLUG, assets: []},
    },
  );

  for (const relativePath of [
    'hero.png',
    'photo.jpg',
    'scan.jpeg',
    'banner.webp',
    'nested/chart.png',
    'nested/deep/art.jpeg',
    'nested/valid.dir/logo.png',
    'folder.png/inside.png',
    'ignore.svg',
    'ignore.txt',
    'UPPER.PNG',
    '.hidden.png',
    'bad name.png',
    '-bad.png',
    'nested/bad space/asset.png',
    'nested/-bad/asset.png',
    'nested/valid.dir/readme.md',
  ]) {
    writeAsset(tempRoot, FIXTURE_SLUG, relativePath);
  }
  writeAsset(tempRoot, OTHER_SLUG, 'secret.png');

  const result = listStudioProjectAssets(tempRoot, FIXTURE_SLUG);
  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  assert.equal(result.response.slug, FIXTURE_SLUG);
  assert.deepEqual(result.response.assets, [
    {
      path: `projects/${FIXTURE_SLUG}/banner.webp`,
      relativePath: 'banner.webp',
      name: 'banner.webp',
    },
    {
      path: `projects/${FIXTURE_SLUG}/folder.png/inside.png`,
      relativePath: 'folder.png/inside.png',
      name: 'inside.png',
    },
    {
      path: `projects/${FIXTURE_SLUG}/hero.png`,
      relativePath: 'hero.png',
      name: 'hero.png',
    },
    {
      path: `projects/${FIXTURE_SLUG}/nested/chart.png`,
      relativePath: 'nested/chart.png',
      name: 'chart.png',
    },
    {
      path: `projects/${FIXTURE_SLUG}/nested/deep/art.jpeg`,
      relativePath: 'nested/deep/art.jpeg',
      name: 'art.jpeg',
    },
    {
      path: `projects/${FIXTURE_SLUG}/nested/valid.dir/logo.png`,
      relativePath: 'nested/valid.dir/logo.png',
      name: 'logo.png',
    },
    {
      path: `projects/${FIXTURE_SLUG}/photo.jpg`,
      relativePath: 'photo.jpg',
      name: 'photo.jpg',
    },
    {
      path: `projects/${FIXTURE_SLUG}/scan.jpeg`,
      relativePath: 'scan.jpeg',
      name: 'scan.jpeg',
    },
  ]);
  for (const asset of result.response.assets) {
    assert.equal(
      isValidStudioImageAssetPath(asset.path, FIXTURE_SLUG),
      true,
      asset.path,
    );
  }
  const serialized = JSON.stringify(result.response);
  assert.equal(serialized.includes(tempRoot), false);
  assert.equal(serialized.includes('secret.png'), false);

  assert.deepEqual(listStudioProjectAssets(tempRoot, 'missing-project'), {
    ok: false,
    code: 'PROJECT_NOT_FOUND',
    message: 'Project was not found.',
  });
  assert.deepEqual(listStudioProjectAssets(tempRoot, 'Bad_Slug'), {
    ok: false,
    code: 'INVALID_SLUG',
    message: 'The project slug is not valid.',
  });
  assert.deepEqual(listStudioProjectAssets(tempRoot, '..'), {
    ok: false,
    code: 'INVALID_SLUG',
    message: 'The project slug is not valid.',
  });
});

test('listStudioProjectAssets rejects unsafe directory entries where directories are required', (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  writeText(path.join(tempRoot, 'public'), 'not a directory');
  const publicFileResult = listStudioProjectAssets(tempRoot, FIXTURE_SLUG);
  assert.equal(publicFileResult.ok, false);
  if (!publicFileResult.ok) {
    assert.equal(publicFileResult.code, 'ASSET_DIRECTORY_UNSAFE');
    assert.equal(publicFileResult.message.includes(tempRoot), false);
  }
});

test('listStudioProjectAssets skips symlinked files inside the asset root', (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  const assetRoot = path.join(
    tempRoot,
    'public',
    'projects',
    FIXTURE_SLUG,
  );
  writeText(path.join(assetRoot, 'safe.png'), 'safe');
  const outsideDir = path.join(tempRoot, 'outside-assets');
  writeText(path.join(outsideDir, 'secret.png'), 'secret');
  if (
    !tryCreateSymlink(
      t,
      path.join(outsideDir, 'secret.png'),
      path.join(assetRoot, 'linked.png'),
      'file',
    )
  ) {
    return;
  }

  const result = listStudioProjectAssets(tempRoot, FIXTURE_SLUG);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.response.assets, [
      {
        path: `projects/${FIXTURE_SLUG}/safe.png`,
        relativePath: 'safe.png',
        name: 'safe.png',
      },
    ]);
  }
});

test('listStudioProjectAssets skips symlinked directories inside the asset root', (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  const assetRoot = path.join(tempRoot, 'public', 'projects', FIXTURE_SLUG);
  writeText(path.join(assetRoot, 'safe.png'), 'safe');
  const outsideDir = path.join(tempRoot, 'outside-assets');
  writeText(path.join(outsideDir, 'secret.png'), 'secret');
  if (
    !tryCreateSymlink(
      t,
      outsideDir,
      path.join(assetRoot, 'linked-dir'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  ) {
    return;
  }

  const result = listStudioProjectAssets(tempRoot, FIXTURE_SLUG);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.response.assets, [
      {
        path: `projects/${FIXTURE_SLUG}/safe.png`,
        relativePath: 'safe.png',
        name: 'safe.png',
      },
    ]);
  }
});

test('listStudioProjectAssets rejects symlinked asset root directories', (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  writeProject(tempRoot, OTHER_SLUG);
  writeAsset(tempRoot, OTHER_SLUG, 'secret.png');
  const publicRoot = path.join(tempRoot, 'public');
  mkdirSync(path.join(publicRoot, 'projects'), {recursive: true});
  if (
    !tryCreateSymlink(
      t,
      path.join(tempRoot, 'public', 'projects', OTHER_SLUG),
      path.join(publicRoot, 'projects', FIXTURE_SLUG),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  ) {
    return;
  }

  const result = listStudioProjectAssets(tempRoot, FIXTURE_SLUG);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'ASSET_DIRECTORY_UNSAFE');
    assert.equal(result.message.includes(tempRoot), false);
  }
});

test('listStudioProjectAssets rejects symlinked public directory roots', (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  const outsidePublic = path.join(tempRoot, 'outside-public');
  writeText(
    path.join(outsidePublic, 'projects', FIXTURE_SLUG, 'secret.png'),
    'secret',
  );
  if (
    !tryCreateSymlink(
      t,
      outsidePublic,
      path.join(tempRoot, 'public'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  ) {
    return;
  }

  const result = listStudioProjectAssets(tempRoot, FIXTURE_SLUG);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'ASSET_DIRECTORY_UNSAFE');
    assert.equal(result.message.includes(tempRoot), false);
  }
});

test('asset listing API is read-only, project-scoped, and applies local security checks', async (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  writeProject(tempRoot, OTHER_SLUG);
  writeProject(tempRoot, 'empty-fixture');
  writeAsset(tempRoot, FIXTURE_SLUG, 'hero.png');
  writeAsset(tempRoot, FIXTURE_SLUG, 'nested/chart.jpeg');
  writeAsset(tempRoot, FIXTURE_SLUG, 'ignored.svg');
  writeAsset(tempRoot, OTHER_SLUG, 'secret.png');
  const {instance, errors} = await startFixtureServer(t, tempRoot);

  const assetsResponse = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/assets`,
  );
  assert.equal(assetsResponse.status, 200);
  assert.deepEqual(parseJson<StudioProjectAssetsResponse>(assetsResponse), {
    slug: FIXTURE_SLUG,
    assets: [
      {
        path: `projects/${FIXTURE_SLUG}/hero.png`,
        relativePath: 'hero.png',
        name: 'hero.png',
      },
      {
        path: `projects/${FIXTURE_SLUG}/nested/chart.jpeg`,
        relativePath: 'nested/chart.jpeg',
        name: 'chart.jpeg',
      },
    ],
  });
  assert.equal(assetsResponse.headers['cache-control'], 'no-store');
  assert.equal(assetsResponse.headers['x-content-type-options'], 'nosniff');
  assert.equal(assetsResponse.headers['access-control-allow-origin'], undefined);
  assert.match(
    String(assetsResponse.headers['content-security-policy']),
    /default-src 'self'/,
  );
  assert.equal(assetsResponse.body.includes(tempRoot), false);
  assert.equal(assetsResponse.body.includes(SECRET_VALUE), false);
  assert.equal(assetsResponse.body.includes('secret.png'), false);

  const headResponse = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/assets`,
    {method: 'HEAD'},
  );
  assert.equal(headResponse.status, 200);
  assert.equal(headResponse.body, '');
  assert.match(String(headResponse.headers['content-type']), /^application\/json/);

  const emptyResponse = await request(
    instance,
    '/api/projects/empty-fixture/assets',
  );
  assert.equal(emptyResponse.status, 200);
  assert.deepEqual(parseJson<StudioProjectAssetsResponse>(emptyResponse), {
    slug: 'empty-fixture',
    assets: [],
  });

  const otherResponse = await request(
    instance,
    `/api/projects/${OTHER_SLUG}/assets`,
  );
  assert.equal(otherResponse.status, 200);
  assert.deepEqual(parseJson<StudioProjectAssetsResponse>(otherResponse), {
    slug: OTHER_SLUG,
    assets: [
      {
        path: `projects/${OTHER_SLUG}/secret.png`,
        relativePath: 'secret.png',
        name: 'secret.png',
      },
    ],
  });

  for (const testCase of [
    {
      path: '/api/projects/Bad_Slug/assets',
      status: 400,
      code: 'INVALID_SLUG',
    },
    {
      path: '/api/projects/%2e%2e%2fopencode.json/assets',
      status: 400,
      code: 'INVALID_PATH',
    },
    {
      path: `/api/projects/${FIXTURE_SLUG}%00/assets`,
      status: 400,
      code: 'INVALID_PATH',
    },
    {
      path: `/api/projects/${FIXTURE_SLUG}/assets/extra`,
      status: 404,
      code: 'NOT_FOUND',
    },
    {
      path: '/api/projects/missing-project/assets',
      status: 404,
      code: 'PROJECT_NOT_FOUND',
    },
  ]) {
    const response = await request(instance, testCase.path);
    assert.equal(response.status, testCase.status, testCase.path);
    assert.equal(
      parseJson<{readonly error: string}>(response).error,
      testCase.code,
      testCase.path,
    );
    assert.equal(response.body.includes(tempRoot), false);
    assert.equal(response.body.includes(SECRET_VALUE), false);
  }

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const response = await request(
      instance,
      `/api/projects/${FIXTURE_SLUG}/assets`,
      {method},
    );
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.allow, 'GET, HEAD');
    assert.equal(
      parseJson<{readonly error: string}>(response).error,
      'METHOD_NOT_ALLOWED',
    );
  }

  const forbiddenHeaders: Array<Record<string, string>> = [
    {Host: 'evil.example'},
    {Origin: 'http://evil.example'},
    {Origin: 'null'},
    {Referer: 'http://evil.example/page'},
    {'Sec-Fetch-Site': 'cross-site'},
  ];
  for (const headers of forbiddenHeaders) {
    const response = await request(
      instance,
      `/api/projects/${FIXTURE_SLUG}/assets`,
      {headers},
    );
    assert.equal(response.status, 403, JSON.stringify(headers));
    assert.equal(
      parseJson<{readonly error: string}>(response).error,
      'FORBIDDEN_REQUEST',
    );
    assert.equal(response.body.includes(SECRET_VALUE), false);
    assert.equal(response.body.includes(tempRoot), false);
  }

  assert.deepEqual(errors, []);
});

test('asset listing API rejects unsafe asset directories safely', async (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  writeProject(tempRoot, OTHER_SLUG);
  writeAsset(tempRoot, OTHER_SLUG, 'secret.png');
  mkdirSync(path.join(tempRoot, 'public', 'projects'), {recursive: true});
  if (
    !tryCreateSymlink(
      t,
      path.join(tempRoot, 'public', 'projects', OTHER_SLUG),
      path.join(tempRoot, 'public', 'projects', FIXTURE_SLUG),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  ) {
    return;
  }
  const {instance, errors} = await startFixtureServer(t, tempRoot);
  const response = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/assets`,
  );
  assert.equal(response.status, 409);
  assert.equal(
    parseJson<{readonly error: string}>(response).error,
    'ASSET_DIRECTORY_UNSAFE',
  );
  assert.equal(response.body.includes(tempRoot), false);
  assert.equal(response.body.includes(SECRET_VALUE), false);
  assert.equal(response.body.includes('secret.png'), false);
  assert.deepEqual(errors, []);
});

test('local media assets are listed and served read-only with safe content types', async (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  writeAssetBytes(tempRoot, FIXTURE_SLUG, 'hero.png', PNG_BYTES);
  writeAssetBytes(tempRoot, FIXTURE_SLUG, 'assets/theme.mp3', MP3_BYTES);
  writeAssetBytes(tempRoot, FIXTURE_SLUG, 'assets/broken.wav', Buffer.from('bad'));
  writeAsset(tempRoot, FIXTURE_SLUG, 'assets/ignore.js', 'not media');

  const audioListing = listStudioProjectAudioAssets(tempRoot, FIXTURE_SLUG);
  assert.deepEqual(audioListing, {
    slug: FIXTURE_SLUG,
    assets: [
      {
        path: `projects/${FIXTURE_SLUG}/assets/broken.wav`,
        relativePath: 'assets/broken.wav',
        name: 'broken.wav',
      },
      {
        path: `projects/${FIXTURE_SLUG}/assets/theme.mp3`,
        relativePath: 'assets/theme.mp3',
        name: 'theme.mp3',
      },
    ],
  });
  assert.equal(listStudioProjectAudioAssets(tempRoot, 'missing-project'), null);

  const imageFile = readStudioProjectMediaAsset(tempRoot, FIXTURE_SLUG, [
    'hero.png',
  ]);
  assert.equal(imageFile.ok, true);
  if (imageFile.ok) {
    assert.equal(imageFile.contentType, 'image/png');
    assert.deepEqual(imageFile.bytes, PNG_BYTES);
  }
  const audioFile = readStudioProjectMediaAsset(tempRoot, FIXTURE_SLUG, [
    'assets',
    'theme.mp3',
  ]);
  assert.equal(audioFile.ok, true);
  if (audioFile.ok) {
    assert.equal(audioFile.contentType, 'audio/mpeg');
  }
  const unsupported = readStudioProjectMediaAsset(tempRoot, FIXTURE_SLUG, [
    'assets',
    'ignore.js',
  ]);
  assert.equal(unsupported.ok, false);
  if (!unsupported.ok) {
    assert.equal(unsupported.code, 'ASSET_NOT_FOUND');
  }

  const {instance, errors} = await startFixtureServer(t, tempRoot);
  const servedImage = await request(instance, `/projects/${FIXTURE_SLUG}/hero.png`);
  assert.equal(servedImage.status, 200);
  assert.equal(servedImage.headers['content-type'], 'image/png');
  assert.equal(servedImage.headers['x-content-type-options'], 'nosniff');
  assert.equal(servedImage.body, PNG_BYTES.toString('utf8'));

  const servedPublic = await request(
    instance,
    `/public/projects/${FIXTURE_SLUG}/hero.png`,
  );
  assert.equal(servedPublic.status, 200);
  assert.equal(servedPublic.headers['content-type'], 'image/png');

  const servedAudio = await request(
    instance,
    `/projects/${FIXTURE_SLUG}/assets/theme.mp3`,
  );
  assert.equal(servedAudio.status, 200);
  assert.equal(servedAudio.headers['content-type'], 'audio/mpeg');

  const headAudio = await request(
    instance,
    `/projects/${FIXTURE_SLUG}/assets/theme.mp3`,
    {method: 'HEAD'},
  );
  assert.equal(headAudio.status, 200);
  assert.equal(headAudio.body, '');

  const audioList = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/audio-assets`,
  );
  assert.equal(audioList.status, 200);
  assert.equal(
    parseJson<{readonly assets: readonly unknown[]}>(audioList).assets.length,
    2,
  );

  const unknownMedia = await request(
    instance,
    `/projects/${FIXTURE_SLUG}/assets/ignore.js`,
  );
  assert.equal(unknownMedia.status, 404);
  const traversal = await request(
    instance,
    `/projects/${FIXTURE_SLUG}/%2e%2e%2fsecret.png`,
  );
  assert.equal(traversal.status, 400);
  assert.equal(parseJson<{readonly error: string}>(traversal).error, 'INVALID_PATH');

  const postMedia = await request(
    instance,
    `/projects/${FIXTURE_SLUG}/hero.png`,
    {method: 'POST'},
  );
  assert.equal(postMedia.status, 405);
  assert.deepEqual(errors, []);
});

test('importStudioProjectAsset writes validated media and supports explicit replacement', async (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  writeProject(tempRoot, OTHER_SLUG);

  const importedImage = importStudioProjectAsset(tempRoot, FIXTURE_SLUG, {
    kind: 'image',
    fileName: 'hero.png',
    dataBase64: PNG_BYTES.toString('base64'),
  });
  assert.equal(importedImage.ok, true);
  if (!importedImage.ok) {
    return;
  }
  assert.equal(importedImage.response.replaced, false);
  assert.equal(
    importedImage.response.asset.path,
    `projects/${FIXTURE_SLUG}/assets/hero.png`,
  );
  assert.equal(importedImage.response.asset.sizeBytes, PNG_BYTES.length);
  assert.deepEqual(
    readFileSync(
      path.join(
        tempRoot,
        'public',
        'projects',
        FIXTURE_SLUG,
        'assets',
        'hero.png',
      ),
    ),
    PNG_BYTES,
  );

  const duplicateImport = importStudioProjectAsset(tempRoot, FIXTURE_SLUG, {
    kind: 'image',
    fileName: 'hero.png',
    dataBase64: PNG_BYTES.toString('base64'),
  });
  assert.equal(duplicateImport.ok, true);
  if (duplicateImport.ok) {
    assert.equal(
      duplicateImport.response.asset.path,
      `projects/${FIXTURE_SLUG}/assets/hero_1.png`,
    );
  }

  const importedAudio = importStudioProjectAsset(tempRoot, FIXTURE_SLUG, {
    kind: 'audio',
    fileName: 'theme.mp3',
    dataBase64: MP3_BYTES.toString('base64'),
  });
  assert.equal(importedAudio.ok, true);
  if (importedAudio.ok) {
    assert.equal(
      importedAudio.response.asset.path,
      `projects/${FIXTURE_SLUG}/assets/theme.mp3`,
    );
  }

  writeAssetBytes(tempRoot, FIXTURE_SLUG, 'custom.png', Buffer.from('old'));
  const replaced = importStudioProjectAsset(tempRoot, FIXTURE_SLUG, {
    kind: 'image',
    fileName: 'replacement.png',
    dataBase64: PNG_BYTES.toString('base64'),
    targetPath: `projects/${FIXTURE_SLUG}/custom.png`,
  });
  assert.equal(replaced.ok, true);
  if (replaced.ok) {
    assert.equal(replaced.response.replaced, true);
    assert.equal(
      replaced.response.asset.path,
      `projects/${FIXTURE_SLUG}/custom.png`,
    );
  }
  assert.deepEqual(
    readFileSync(
      path.join(tempRoot, 'public', 'projects', FIXTURE_SLUG, 'custom.png'),
    ),
    PNG_BYTES,
  );

  for (const invalidInput of [
    {
      kind: 'image',
      fileName: 'bad.svg',
      dataBase64: PNG_BYTES.toString('base64'),
    },
    {
      kind: 'image',
      fileName: 'bad.png',
      dataBase64: Buffer.from('not a png').toString('base64'),
    },
    {
      kind: 'image',
      fileName: 'hero.png',
      dataBase64: '***',
    },
    {
      kind: 'image',
      fileName: 'hero.png',
      dataBase64: PNG_BYTES.toString('base64'),
      targetPath: `projects/${OTHER_SLUG}/secret.png`,
    },
    {
      kind: 'image',
      fileName: 'hero.png',
      dataBase64: PNG_BYTES.toString('base64'),
      targetPath: `projects/${FIXTURE_SLUG}/../secret.png`,
    },
    {
      kind: 'image',
      fileName: 'hero.png',
      dataBase64: PNG_BYTES.toString('base64'),
      unexpected: true,
    },
  ]) {
    const result = importStudioProjectAsset(
      tempRoot,
      FIXTURE_SLUG,
      invalidInput,
    );
    assert.equal(result.ok, false, JSON.stringify(invalidInput));
  }
});

test('asset import API validates JSON requests and writes only approved paths', async (t) => {
  const tempRoot = createTempRoot(t);
  writeProject(tempRoot, FIXTURE_SLUG);
  const {instance, errors} = await startFixtureServer(t, tempRoot);
  const importResponse = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/assets/import`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: JSON.stringify({
        kind: 'image',
        fileName: 'hero.png',
        dataBase64: PNG_BYTES.toString('base64'),
      }),
    },
  );
  assert.equal(importResponse.status, 200);
  const payload = parseJson<{
    readonly asset: {readonly path: string};
  }>(importResponse);
  assert.equal(payload.asset.path, `projects/${FIXTURE_SLUG}/assets/hero.png`);

  const wrongType = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/assets/import`,
    {method: 'POST', body: '{}'},
  );
  assert.equal(wrongType.status, 415);
  const invalidJson = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/assets/import`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: '{broken',
    },
  );
  assert.equal(invalidJson.status, 400);
  const invalidMethod = await request(
    instance,
    `/api/projects/${FIXTURE_SLUG}/assets/import`,
  );
  assert.equal(invalidMethod.status, 405);
  assert.equal(invalidMethod.headers.allow, 'POST');
  assert.deepEqual(errors, []);
});

test('client image asset helpers validate picker responses and target only ImageScene src', () => {
  assert.equal(isStudioImageSrcProperty('image', 'src'), true);
  assert.equal(isStudioImageSrcProperty('image', 'alt'), false);
  assert.equal(isStudioImageSrcProperty('title', 'src'), false);

  const valid = getSafeStudioImageAssets(FIXTURE_SLUG, {
    slug: FIXTURE_SLUG,
    assets: [
      {
        path: `projects/${FIXTURE_SLUG}/nested/hero.webp`,
        relativePath: 'nested/hero.webp',
        name: 'hero.webp',
        extra: 'must be stripped',
      },
      {
        path: `projects/${FIXTURE_SLUG}/hero.png`,
        relativePath: 'hero.png',
        name: 'hero.png',
      },
      {
        path: `projects/${OTHER_SLUG}/secret.png`,
        relativePath: 'secret.png',
        name: 'secret.png',
      },
      {
        path: 'https://example.com/remote.png',
        relativePath: 'remote.png',
        name: 'remote.png',
      },
      {
        path: `projects/${FIXTURE_SLUG}/bad.svg`,
        relativePath: 'bad.svg',
        name: 'bad.svg',
      },
      {
        path: `projects/${FIXTURE_SLUG}/hero.png`,
        relativePath: 'hero.png',
        name: 'hero.png',
      },
      {
        path: `projects/${FIXTURE_SLUG}/wrong-name.png`,
        relativePath: 'wrong-name.png',
        name: 'other.png',
      },
      null,
    ],
  });
  assert.deepEqual(valid, [
    {
      path: `projects/${FIXTURE_SLUG}/nested/hero.webp`,
      relativePath: 'nested/hero.webp',
      name: 'hero.webp',
    },
    {
      path: `projects/${FIXTURE_SLUG}/hero.png`,
      relativePath: 'hero.png',
      name: 'hero.png',
    },
  ]);

  for (const malformed of [
    null,
    'not-an-object',
    [],
    {},
    {slug: OTHER_SLUG, assets: []},
    {slug: FIXTURE_SLUG, assets: 'not-an-array'},
  ]) {
    assert.equal(
      getSafeStudioImageAssets(FIXTURE_SLUG, malformed),
      null,
      JSON.stringify(malformed),
    );
  }
});
