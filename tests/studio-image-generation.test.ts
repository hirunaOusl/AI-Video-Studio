import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import Ajv from 'ajv';
import type {
  StudioImageProviderStatus,
  StudioImageGenerateResponse,
} from '../studio/shared/api';
import type {
  StudioDocument,
  StudioDocumentContent,
  StudioImageFormat,
  StudioScene,
} from '../studio/shared/studio-document';
import {
  validateStudioDocumentContent,
} from '../studio/shared/studio-timeline';
import {
  detectStudioImageFormat,
  parseStudioImageDimensions,
  validateStudioImageBytes,
} from '../studio/shared/image-validation';
import {
  addStudioImageAlternative,
  assignStudioImageAlternativeToScene,
  buildStudioImagePrompt,
  buildStudioImagePromptVariants,
  createStudioImagePlanDraft,
  markStudioImageGenerationFailed,
  removeStudioImagePlan,
  removeStudioSceneImage,
  reuseStudioProjectImageOnScene,
  setStudioImageAlternativeDecision,
  setStudioImagePromptVariants,
  updateStudioImagePlan,
} from '../studio/shared/studio-image-plan';
import {resolveStudioPreview} from '../studio/shared/studio-preview';
import {calculateStudioRenderMetadata} from '../studio/shared/studio-render';
import {
  applyStudioEditorDocumentContent,
  createStudioEditorState,
  studioDocumentContentFromDocument,
} from '../studio/client/studio-editor';
import {
  getStudioAutosaveEligibility,
  getStudioDocumentSaveFingerprint,
} from '../studio/client/studio-autosave';
import {
  EMPTY_STUDIO_EDITOR_HISTORY,
  recordStudioHistoryEdit,
  redoStudioHistory,
  undoStudioHistory,
} from '../studio/client/studio-history';
import {
  createStudioRecoveryRecord,
  isStudioRecoveryRecord,
} from '../studio/client/studio-recovery';
import {
  IMAGE_PROVIDER_OPENAI_COMPATIBLE,
  detectImageProviders,
  type DetectedImageProvider,
  type ImageFetchLike,
  type ImageGenerationRequest,
  type ImageGenerationResult,
} from '../studio/server/image-providers';
import {generateStudioImage} from '../studio/server/images';
import {
  listStudioProjectAssets,
  readStudioProjectMediaAsset,
  removeStudioProjectAsset,
  storeStudioGeneratedImageAsset,
} from '../studio/server/assets';
import {startStudioServer, type StudioServer} from '../studio/server/server';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const SLUG = 'demo-explainer';
const NOW = '2027-01-02T12:00:00.000Z';
const LATER = '2027-01-02T12:05:00.000Z';
const SECRET = 'image-super-secret-value-5529';

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-image-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const writeJson = (filePath: string, value: unknown): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const writeValidProject = (tempRoot: string, slug = SLUG): void => {
  const projectDir = path.join(tempRoot, 'projects', slug);
  const title = 'Image Fixture Project';
  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'ImageFixture',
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

const createPng = (width: number, height: number): Buffer => {
  const parts: Buffer[] = [];
  parts.push(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const chunk = (type: string, data: Buffer): Buffer => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length, 0);
    header.write(type, 4, 'ascii');
    return Buffer.concat([header, data, Buffer.alloc(4)]);
  };
  parts.push(chunk('IHDR', ihdrData));
  parts.push(chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01])));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
};

const createJpeg = (width: number, height: number): Buffer => {
  const sof = Buffer.alloc(19);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  sof[10] = 1;
  sof[11] = 0x11;
  sof[12] = 0;
  sof[13] = 2;
  sof[14] = 0x11;
  sof[15] = 1;
  sof[16] = 3;
  sof[17] = 0x11;
  sof[18] = 0;
  const sos = Buffer.alloc(14);
  sos[0] = 0xff;
  sos[1] = 0xda;
  sos.writeUInt16BE(12, 2);
  sos[4] = 3;
  sos[5] = 1;
  sos[6] = 0;
  sos[7] = 2;
  sos[8] = 0x11;
  sos[9] = 3;
  sos[10] = 0x11;
  sos[11] = 0;
  sos[12] = 0x3f;
  sos[13] = 0;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    sof,
    sos,
    Buffer.from([0x01, 0x02, 0x03, 0xff, 0xd9]),
  ]);
};

const createWebp = (width: number, height: number): Buffer => {
  const buffer = Buffer.alloc(30);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(22, 4);
  buffer.write('WEBP', 8, 'ascii');
  buffer.write('VP8X', 12, 'ascii');
  buffer.writeUInt32LE(10, 16);
  buffer[20] = 0;
  buffer.writeUIntLE(width - 1, 24, 3);
  buffer.writeUIntLE(height - 1, 27, 3);
  return buffer;
};

const createImageBytes = (
  format: StudioImageFormat,
  width: number,
  height: number,
): Buffer => {
  if (format === 'png') {
    return createPng(width, height);
  }
  if (format === 'jpg') {
    return createJpeg(width, height);
  }
  return createWebp(width, height);
};

const createDocument = (): StudioDocumentContent => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: SLUG,
  durationInFrames: 300,
  scenes: [
    {
      id: 'scene-hook',
      component: 'hook',
      slot: 'hook',
      title: 'Opening hook',
      notes: 'A confident opening about reusable video production.',
      durationInFrames: 120,
      props: {
        eyebrow: 'AI Video Studio',
        headline: 'Build once and reuse everywhere.',
        support: 'Reusable templates keep every video consistent.',
      },
    },
    {
      id: 'scene-image',
      component: 'image',
      slot: 'proof',
      title: 'Product proof image',
      durationInFrames: 180,
      props: {
        src: `projects/${SLUG}/assets/old.png`,
        alt: 'Existing proof image',
        eyebrow: 'Proof',
        title: 'Production-ready visuals',
        caption: 'Reuse local project assets safely.',
        fit: 'contain',
        positionX: 35,
        positionY: 60,
        scale: 1.25,
        cropTop: 5,
        cropRight: 10,
        cropBottom: 15,
        cropLeft: 20,
        backgroundColor: '#112233',
      },
    },
  ],
  tracks: [
    {
      id: 'track-video',
      kind: 'video',
      name: 'Video',
      order: 0,
      locked: false,
      hidden: false,
      muted: false,
    },
    {
      id: 'track-audio',
      kind: 'audio',
      name: 'Audio',
      order: 1,
      locked: false,
      hidden: false,
      muted: false,
    },
  ],
  clips: [
    {
      id: 'clip-hook',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-hook',
      startFrame: 0,
      durationInFrames: 120,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-image',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-image',
      startFrame: 120,
      durationInFrames: 180,
      sourceStartFrame: 0,
    },
  ],
  overlays: [],
  transitions: [],
  audio: [],
});

const mockStatus = (
  overrides: Partial<StudioImageProviderStatus> = {},
): StudioImageProviderStatus => ({
  id: 'mock',
  label: 'Mock Image Provider',
  kind: 'mock',
  status: 'ready',
  available: true,
  message: 'Mock image provider ready.',
  apiKeyEnvVar: null,
  apiKeyPresent: false,
  model: 'mock-image-model',
  capabilities: {
    sizes: [
      {width: 320, height: 180},
      {width: 1024, height: 1024},
    ],
    formats: ['png', 'jpg', 'webp'],
    maxPromptLength: 2000,
  },
  ...overrides,
});

const createMockProvider = (
  generate: (request: ImageGenerationRequest) => Promise<ImageGenerationResult>,
  status: StudioImageProviderStatus = mockStatus(),
): DetectedImageProvider => ({
  status,
  generate: status.available ? generate : null,
});

const createReadyMockProvider = (
  bytes: Buffer = createPng(320, 180),
  format: StudioImageFormat = 'png',
): DetectedImageProvider => {
  return createMockProvider(async () => ({ok: true, bytes, format}));
};

const validGenerateInput = (overrides: Record<string, unknown> = {}) => ({
  sceneId: 'scene-image',
  prompt: 'A cinematic hero shot of a video production workspace.',
  provider: 'mock',
  width: 320,
  height: 180,
  format: 'png',
  ...overrides,
});

const validateSchema = (document: unknown): boolean => {
  const schema = JSON.parse(
    readFileSync(path.join(repoRoot, 'contracts', 'studio.schema.json'), 'utf8'),
  ) as {$schema?: string; definitions?: Record<string, unknown>};
  const ajv = new Ajv({allErrors: true, strict: true});
  const validate = ajv.compile({
    $schema: schema.$schema,
    definitions: schema.definitions,
    $ref: '#/definitions/studioDocumentContent',
  });
  return validate(document) === true;
};

const createPlan = (
  document: StudioDocumentContent,
  sceneId = 'scene-image',
  prompt = 'Cinematic hero shot of a studio workspace.',
) => {
  const result = createStudioImagePlanDraft(document, {
    sceneId,
    prompt,
    style: 'cinematic',
    aspectRatio: '16:9',
    width: 320,
    height: 180,
    now: NOW,
  });
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result;
};

const createDocumentWithPlan = () => {
  const plan = createPlan(createDocument());
  const added = addStudioImageAlternative(plan.document, {
    planId: plan.plan.id,
    assetPath: `projects/${SLUG}/assets/images/hero.png`,
    width: 320,
    height: 180,
    format: 'png',
    provider: 'mock',
    now: NOW,
  });
  if (!added.ok) {
    throw new Error(added.message);
  }
  return {draftDocument: plan.document, document: added.document};
};

type TestResponse = {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Buffer;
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
        headers: {Connection: 'close', ...(options.headers ?? {})},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.setTimeout(20000, () => {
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

test('image byte validation parses PNG, JPEG, and WebP content and rejects malformed/oversized images', () => {
  for (const format of ['png', 'jpg', 'webp'] as const) {
    const bytes = createImageBytes(format, 320, 180);
    assert.equal(detectStudioImageFormat(bytes), format);
    const parsed = parseStudioImageDimensions(bytes);
    assert.deepEqual(parsed, {width: 320, height: 180, format});
    const validation = validateStudioImageBytes(bytes);
    assert.equal(validation.ok, true);
    if (validation.ok) {
      assert.equal(validation.format, format);
      assert.equal(validation.width, 320);
      assert.equal(validation.height, 180);
      assert.equal(validation.mimeType, format === 'png' ? 'image/png' : format === 'jpg' ? 'image/jpeg' : 'image/webp');
    }
  }
  // VP8 and VP8L WebP variants.
  const vp8l = Buffer.alloc(30);
  vp8l.write('RIFF', 0, 'ascii');
  vp8l.writeUInt32LE(22, 4);
  vp8l.write('WEBP', 8, 'ascii');
  vp8l.write('VP8L', 12, 'ascii');
  vp8l.writeUInt32LE(10, 16);
  vp8l[20] = 0x2f;
  vp8l.writeUInt32LE(((180 - 1) << 14) | (320 - 1), 21);
  assert.deepEqual(parseStudioImageDimensions(vp8l), {
    width: 320,
    height: 180,
    format: 'webp',
  });

  const truncatedPng = createPng(320, 180).subarray(0, 30);
  const truncated = validateStudioImageBytes(truncatedPng);
  assert.equal(truncated.ok, false);
  if (!truncated.ok) {
    assert.equal(truncated.code, 'IMAGE_INVALID');
  }
  const withoutData = Buffer.concat([
    createPng(320, 180).subarray(8, 33),
  ]);
  assert.equal(validateStudioImageBytes(withoutData).ok, false);

  const svg = validateStudioImageBytes(Buffer.from('<svg></svg>'));
  assert.equal(svg.ok, false);
  if (!svg.ok) {
    assert.equal(svg.code, 'IMAGE_UNSUPPORTED_FORMAT');
  }
  const empty = validateStudioImageBytes(Buffer.alloc(0));
  assert.equal(empty.ok, false);
  if (!empty.ok) {
    assert.equal(empty.code, 'IMAGE_INVALID');
  }
  const tooLarge = validateStudioImageBytes(createPng(320, 180), {
    maxBytes: 10,
  });
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) {
    assert.equal(tooLarge.code, 'IMAGE_TOO_LARGE');
  }
  const tooSmall = validateStudioImageBytes(createPng(320, 180), {
    minDimension: 500,
  });
  assert.equal(tooSmall.ok, false);
  if (!tooSmall.ok) {
    assert.equal(tooSmall.code, 'IMAGE_DIMENSIONS_INVALID');
  }
  const hugePixels = validateStudioImageBytes(createPng(5000, 5000), {
    maxDimension: 8192,
    maxPixels: 1_000_000,
  });
  assert.equal(hugePixels.ok, false);
  if (!hugePixels.ok) {
    assert.equal(hugePixels.code, 'IMAGE_DIMENSIONS_INVALID');
  }
  const badJpeg = validateStudioImageBytes(
    Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('not jpeg')]),
  );
  assert.equal(badJpeg.ok, false);
});

test('image-provider detection reports clear unavailable states and validates remote configuration', async () => {
  const none = await detectImageProviders({});
  const remote = none.find(
    (provider) => provider.status.id === IMAGE_PROVIDER_OPENAI_COMPATIBLE,
  );
  assert.equal(remote?.status.available, false);
  assert.equal(remote?.status.status, 'config-missing');
  assert.equal(remote?.status.apiKeyEnvVar, 'STUDIO_IMAGE_API_KEY');
  assert.equal(remote?.status.apiKeyPresent, false);
  assert.equal(remote?.generate, null);

  const missingKey = await detectImageProviders({
    STUDIO_IMAGE_BASE_URL: 'https://images.example.com/v1',
    STUDIO_IMAGE_MODEL: 'image-model',
  });
  const missingKeyStatus = missingKey[0]?.status;
  assert.equal(missingKeyStatus?.status, 'api-key-missing');
  assert.equal(missingKeyStatus?.available, false);

  const ready = await detectImageProviders({
    STUDIO_IMAGE_BASE_URL: 'https://images.example.com/v1',
    STUDIO_IMAGE_MODEL: 'image-model',
    STUDIO_IMAGE_API_KEY: SECRET,
    STUDIO_IMAGE_SIZES: '512x512, 768x512',
    STUDIO_IMAGE_FORMATS: 'png,jpeg,webp',
    TOKENROUTER_API_KEY: SECRET,
    DEEPSEEK_API_KEY: SECRET,
  });
  const readyStatus = ready[0]?.status;
  assert.equal(readyStatus?.available, true);
  assert.equal(readyStatus?.status, 'ready');
  assert.equal(readyStatus?.apiKeyPresent, true);
  assert.deepEqual(readyStatus?.capabilities.sizes, [
    {width: 512, height: 512},
    {width: 768, height: 512},
  ]);
  assert.deepEqual(readyStatus?.capabilities.formats, ['png', 'jpg', 'webp']);
  assert.equal(JSON.stringify(readyStatus).includes(SECRET), false);
  assert.equal(readyStatus?.id.includes('deepseek'), false);

  for (const badUrl of [
    'http://images.example.com/v1',
    'https://user:pass@images.example.com/v1',
    'https://images.example.com/v1?token=1',
    'https://images.example.com:8443/v1',
    'https://localhost/v1',
    'https://127.0.0.1/v1',
    'https://10.0.0.8/v1',
    'https://169.254.169.254/v1',
  ]) {
    const detected = await detectImageProviders({
      STUDIO_IMAGE_BASE_URL: badUrl,
      STUDIO_IMAGE_MODEL: 'image-model',
      STUDIO_IMAGE_API_KEY: SECRET,
    });
    assert.equal(detected[0]?.status.status, 'config-invalid', badUrl);
    assert.equal(detected[0]?.status.available, false, badUrl);
    assert.equal(JSON.stringify(detected[0]?.status).includes(SECRET), false);
  }

  for (const badConfig of [
    {STUDIO_IMAGE_SIZES: '10x10'},
    {STUDIO_IMAGE_SIZES: 'abc'},
    {STUDIO_IMAGE_FORMATS: 'gif'},
  ]) {
    const detected = await detectImageProviders({
      STUDIO_IMAGE_BASE_URL: 'https://images.example.com/v1',
      STUDIO_IMAGE_MODEL: 'image-model',
      STUDIO_IMAGE_API_KEY: SECRET,
      ...badConfig,
    });
    assert.equal(detected[0]?.status.status, 'config-invalid');
  }
});

test('remote image provider enforces SSRF, redirects, timeouts, cancellation, limits, validation, and redaction', async () => {
  const env = {
    STUDIO_IMAGE_BASE_URL: 'https://images.example.com/v1',
    STUDIO_IMAGE_MODEL: 'image-model',
    STUDIO_IMAGE_API_KEY: SECRET,
    STUDIO_IMAGE_SIZES: '320x180,1024x1024',
    STUDIO_IMAGE_FORMATS: 'png,jpg',
  };
  const png = createPng(1024, 1024);
  const publicLookup = async () => [{address: '93.184.216.34', family: 4}];
  const createRemote = async (
    fetchImpl: ImageFetchLike,
    extra: {
      readonly lookup?: () => Promise<readonly {readonly address: string}[]>;
      readonly timeoutMs?: number;
      readonly maxBytes?: number;
    } = {},
  ) => {
    const providers = await detectImageProviders(env, {
      remoteFetch: fetchImpl,
      remoteLookup: extra.lookup ?? publicLookup,
      ...(extra.timeoutMs !== undefined
        ? {remoteTimeoutMs: extra.timeoutMs}
        : {}),
      ...(extra.maxBytes !== undefined
        ? {remoteMaxResponseBytes: extra.maxBytes}
        : {}),
    });
    const provider = providers[0];
    assert.ok(provider?.generate !== null && provider?.generate !== undefined);
    return provider as DetectedImageProvider & {
      generate: NonNullable<DetectedImageProvider['generate']>;
    };
  };
  const requestShape: ImageGenerationRequest = {
    prompt: 'A cinematic workspace.',
    width: 1024,
    height: 1024,
    format: 'png',
    timeoutMs: 5000,
    maxResponseBytes: 1024 * 1024,
  };

  // Happy path request shape, base64 response, and server-side auth header.
  const captured: {url: string; init: RequestInit | null} = {url: '', init: null};
  const okProvider = await createRemote(async (url, init) => {
    captured.url = url;
    captured.init = init;
    return new Response(
      JSON.stringify({data: [{b64_json: png.toString('base64')}]}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    );
  });
  const okResult = await okProvider.generate(requestShape);
  assert.equal(okResult.ok, true);
  if (okResult.ok) {
    assert.equal(okResult.bytes.equals(png), true);
    assert.equal(okResult.format, 'png');
  }
  assert.equal(captured.url, 'https://images.example.com/v1/images/generations');
  const headers = captured.init?.headers as Record<string, string> | undefined;
  assert.equal(headers?.Authorization, `Bearer ${SECRET}`);
  assert.equal(captured.init?.redirect, 'manual');
  const sentBody = JSON.parse(String(captured.init?.body)) as Record<
    string,
    unknown
  >;
  assert.equal(sentBody.model, 'image-model');
  assert.equal(sentBody.size, '1024x1024');
  assert.equal(sentBody.n, 1);
  assert.equal(sentBody.response_format, 'png');
  assert.equal(JSON.stringify(okProvider.status).includes(SECRET), false);

  // Unsupported size/format/prompt length are rejected before any fetch.
  for (const [patch, expectedCode] of [
    [{width: 999, height: 999}, 'IMAGE_UNSUPPORTED_SIZE'],
    [{format: 'webp'}, 'IMAGE_UNSUPPORTED_FORMAT'],
    [{prompt: 'x'.repeat(2001)}, 'IMAGE_PROMPT_TOO_LONG'],
  ] as const) {
    let called = false;
    const provider = await createRemote(async () => {
      called = true;
      return new Response('{}', {status: 200});
    });
    const result = await provider.generate({...requestShape, ...patch});
    assert.equal(result.ok, false, expectedCode);
    if (!result.ok) {
      assert.equal(result.code, expectedCode);
    }
    assert.equal(called, false);
  }

  // SSRF: DNS resolving to private/loopback/metadata addresses is blocked.
  let fetched = false;
  const ssrfProvider = await createRemote(
    async () => {
      fetched = true;
      return new Response('{}', {status: 200});
    },
    {lookup: async () => [{address: '127.0.0.1'}]},
  );
  const ssrf = await ssrfProvider.generate(requestShape);
  assert.equal(ssrf.ok, false);
  if (!ssrf.ok) {
    assert.equal(ssrf.code, 'IMAGE_URL_BLOCKED');
  }
  assert.equal(fetched, false);
  const metadataProvider = await createRemote(
    async () => new Response('{}', {status: 200}),
    {lookup: async () => [{address: '169.254.169.254'}]},
  );
  const metadata = await metadataProvider.generate(requestShape);
  assert.equal(metadata.ok, false);
  if (!metadata.ok) {
    assert.equal(metadata.code, 'IMAGE_URL_BLOCKED');
  }

  // Redirects are rejected.
  const redirectProvider = await createRemote(async () =>
    new Response(null, {status: 302, headers: {Location: 'https://evil.example/'}}),
  );
  const redirect = await redirectProvider.generate(requestShape);
  assert.equal(redirect.ok, false);
  if (!redirect.ok) {
    assert.equal(redirect.code, 'IMAGE_URL_BLOCKED');
  }

  // Timeout and external cancellation.
  const hangingProvider = await createRemote(
    async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    {timeoutMs: 25},
  );
  const timedOut = await hangingProvider.generate({
    ...requestShape,
    timeoutMs: 25,
  });
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) {
    assert.equal(timedOut.code, 'IMAGE_PROVIDER_TIMEOUT');
  }
  const cancelProvider = await createRemote(async (_url, init) => {
    const controller = new AbortController();
    init.signal?.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      controller.abort(error);
    });
    return await new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
  });
  const abortController = new AbortController();
  const cancellationPromise = cancelProvider.generate({
    ...requestShape,
    timeoutMs: 5000,
    signal: abortController.signal,
  });
  abortController.abort();
  const cancelled = await cancellationPromise;
  assert.equal(cancelled.ok, false);
  if (!cancelled.ok) {
    assert.equal(cancelled.code, 'IMAGE_CANCELLED');
  }

  // Rate limits, oversized responses, invalid response types, and error secret redaction.
  const rateProvider = await createRemote(async () =>
    new Response('rate limited', {status: 429}),
  );
  const rate = await rateProvider.generate(requestShape);
  assert.equal(rate.ok, false);
  if (!rate.ok) {
    assert.equal(rate.code, 'IMAGE_RATE_LIMITED');
  }
  const errorBodyProvider = await createRemote(async () =>
    new Response(`Failure with ${SECRET}`, {status: 500}),
  );
  const errorBody = await errorBodyProvider.generate(requestShape);
  assert.equal(errorBody.ok, false);
  if (!errorBody.ok) {
    assert.equal(errorBody.code, 'IMAGE_PROVIDER_ERROR');
    assert.equal(errorBody.message.includes(SECRET), false);
  }
  const hugeProvider = await createRemote(async () =>
    new Response('{}', {
      status: 200,
      headers: {'Content-Type': 'application/json', 'Content-Length': '999999999'},
    }),
  );
  const huge = await hugeProvider.generate(requestShape);
  assert.equal(huge.ok, false);
  if (!huge.ok) {
    assert.equal(huge.code, 'IMAGE_TOO_LARGE');
  }
  const htmlProvider = await createRemote(async () =>
    new Response('<html></html>', {status: 200, headers: {'Content-Type': 'text/html'}}),
  );
  const html = await htmlProvider.generate(requestShape);
  assert.equal(html.ok, false);
  if (!html.ok) {
    assert.equal(html.code, 'IMAGE_INVALID_RESPONSE');
  }
  const urlOnlyProvider = await createRemote(async () =>
    new Response(JSON.stringify({data: [{url: 'https://cdn.example.com/image.png'}]}), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    }),
  );
  const urlOnly = await urlOnlyProvider.generate(requestShape);
  assert.equal(urlOnly.ok, false);
  if (!urlOnly.ok) {
    assert.equal(urlOnly.code, 'IMAGE_INVALID_RESPONSE');
    assert.match(urlOnly.message, /URLs are not accepted/i);
  }
  const invalidBase64Provider = await createRemote(async () =>
    new Response(JSON.stringify({data: [{b64_json: 'not base64!!!'}]}), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    }),
  );
  const invalidBase64 = await invalidBase64Provider.generate(requestShape);
  assert.equal(invalidBase64.ok, false);
  if (!invalidBase64.ok) {
    assert.equal(invalidBase64.code, 'IMAGE_INVALID_RESPONSE');
  }
  const invalidImageProvider = await createRemote(async () =>
    new Response(
      JSON.stringify({data: [{b64_json: Buffer.from('not an image').toString('base64')}]}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ),
  );
  const invalidImage = await invalidImageProvider.generate(requestShape);
  assert.equal(invalidImage.ok, false);
  if (!invalidImage.ok) {
    assert.equal(invalidImage.code, 'IMAGE_INVALID_RESPONSE');
  }
  const wrongFormatPngProvider = await createRemote(async () =>
    new Response(
      JSON.stringify({
        data: [{b64_json: createJpeg(1024, 1024).toString('base64')}],
      }),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ),
  );
  const wrongFormat = await wrongFormatPngProvider.generate(requestShape);
  assert.equal(wrongFormat.ok, false);
  if (!wrongFormat.ok) {
    assert.equal(wrongFormat.code, 'IMAGE_INVALID_RESPONSE');
  }
  const throwingProvider = await createRemote(async () => {
    throw new Error(`network failure ${SECRET}`);
  });
  const thrown = await throwingProvider.generate(requestShape);
  assert.equal(thrown.ok, false);
  if (!thrown.ok) {
    assert.equal(thrown.code, 'IMAGE_NETWORK_ERROR');
    assert.equal(thrown.message.includes(SECRET), false);
  }
});

test('generateStudioImage validates content, stores unique safe assets, prevents duplicates, and supports cancellation', async (t) => {
  const tempRoot = createTempRoot(t);
  writeValidProject(tempRoot);
  const png = createPng(320, 180);
  const mock = createReadyMockProvider(png, 'png');

  // Invalid image content and malformed bytes are rejected before storage.
  const invalidAudioLike = await generateStudioImage(
    tempRoot,
    {STUDIO_IMAGE_API_KEY: SECRET},
    SLUG,
    validGenerateInput(),
    {
      providers: [
        createMockProvider(async () => ({
          ok: true,
          bytes: Buffer.from('not an image'),
          format: 'png',
        })),
      ],
    },
  );
  assert.equal(invalidAudioLike.ok, false);
  if (!invalidAudioLike.ok) {
    assert.equal(invalidAudioLike.code, 'IMAGE_INVALID_RESPONSE');
  }
  const malformedPng = await generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput(),
    {
      providers: [
        createMockProvider(async () => ({
          ok: true,
          bytes: createPng(320, 180).subarray(0, 30),
          format: 'png',
        })),
      ],
    },
  );
  assert.equal(malformedPng.ok, false);
  if (!malformedPng.ok) {
    assert.equal(malformedPng.code, 'IMAGE_INVALID_RESPONSE');
  }
  assert.equal(
    existsSync(path.join(tempRoot, 'public', 'projects', SLUG, 'assets', 'images')),
    false,
  );

  // Provider dimensions/format must match the request.
  const wrongDimensions = await generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput(),
    {
      providers: [
        createMockProvider(async () => ({
          ok: true,
          bytes: createPng(1024, 1024),
          format: 'png',
        })),
      ],
    },
  );
  assert.equal(wrongDimensions.ok, false);
  if (!wrongDimensions.ok) {
    assert.equal(wrongDimensions.code, 'IMAGE_DIMENSIONS_MISMATCH');
  }
  const wrongFormat = await generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput(),
    {
      providers: [
        createMockProvider(async () => ({
          ok: true,
          bytes: createJpeg(320, 180),
          format: 'jpg',
        })),
      ],
    },
  );
  assert.equal(wrongFormat.ok, false);
  if (!wrongFormat.ok) {
    assert.equal(wrongFormat.code, 'IMAGE_INVALID_RESPONSE');
  }

  // Unavailable provider, redaction, unknown provider, unsupported settings, invalid input.
  const unavailable = await generateStudioImage(
    tempRoot,
    {STUDIO_IMAGE_API_KEY: SECRET},
    SLUG,
    validGenerateInput(),
    {
      providers: [
        createMockProvider(async () => ({ok: true, bytes: png, format: 'png'}), mockStatus({
          available: false,
          status: 'api-key-missing',
          message: `Missing key ${SECRET}`,
        })),
      ],
    },
  );
  assert.equal(unavailable.ok, false);
  if (!unavailable.ok) {
    assert.equal(unavailable.code, 'IMAGE_PROVIDER_API_KEY_MISSING');
    assert.equal(unavailable.message.includes(SECRET), false);
  }
  for (const [input, expectedCode] of [
    [{...validGenerateInput(), extra: true}, 'IMAGE_INVALID_REQUEST'],
    [validGenerateInput({prompt: '   '}), 'IMAGE_INVALID_REQUEST'],
    [validGenerateInput({provider: 'unknown'}), 'IMAGE_PROVIDER_UNKNOWN'],
    [validGenerateInput({width: 999, height: 999}), 'IMAGE_UNSUPPORTED_SIZE'],
    [validGenerateInput({format: 'webp', provider: 'p'}), 'IMAGE_PROVIDER_UNKNOWN'],
  ] as const) {
    const result = await generateStudioImage(
      tempRoot,
      {},
      SLUG,
      input,
      {providers: [mock]},
    );
    assert.equal(result.ok, false, String(expectedCode));
    if (!result.ok) {
      assert.equal(result.code, expectedCode);
    }
  }
  const formatUnsupportedProvider = createMockProvider(
    async () => ({ok: true, bytes: png, format: 'png'}),
    mockStatus({
      capabilities: {
        sizes: [{width: 320, height: 180}],
        formats: ['png'],
        maxPromptLength: 2000,
      },
    }),
  );
  const unsupportedFormat = await generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput({format: 'webp'}),
    {providers: [formatUnsupportedProvider]},
  );
  assert.equal(unsupportedFormat.ok, false);
  if (!unsupportedFormat.ok) {
    assert.equal(unsupportedFormat.code, 'IMAGE_UNSUPPORTED_FORMAT');
  }
  const missingProject = await generateStudioImage(
    tempRoot,
    {},
    'missing-project',
    validGenerateInput(),
    {providers: [mock]},
  );
  assert.equal(missingProject.ok, false);
  if (!missingProject.ok) {
    assert.equal(missingProject.code, 'PROJECT_NOT_FOUND');
  }

  // Successful generation returns a unique local project asset.
  const first = await generateStudioImage(
    tempRoot,
    {STUDIO_IMAGE_API_KEY: SECRET},
    SLUG,
    validGenerateInput(),
    {providers: [mock]},
  );
  assert.equal(first.ok, true);
  if (!first.ok) {
    return;
  }
  assert.equal(first.sceneId, 'scene-image');
  assert.equal(first.width, 320);
  assert.equal(first.height, 180);
  assert.equal(first.format, 'png');
  assert.equal(first.mimeType, 'image/png');
  assert.match(
    first.asset.path,
    /^projects\/demo-explainer\/assets\/images\/[A-Za-z0-9][A-Za-z0-9._-]*\.png$/,
  );
  const firstPath = path.join(tempRoot, 'public', first.asset.path);
  assert.equal(existsSync(firstPath), true);
  assert.equal(readFileSync(firstPath).equals(png), true);

  const second = await generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput({format: 'jpg'}),
    {
      providers: [
        createMockProvider(async () => ({
          ok: true,
          bytes: createJpeg(320, 180),
          format: 'jpg',
        })),
      ],
    },
  );
  assert.equal(second.ok, true);
  if (!second.ok) {
    return;
  }
  assert.notEqual(second.asset.path, first.asset.path);
  assert.match(second.asset.path, /\.jpg$/);
  assert.equal(readFileSync(firstPath).equals(png), true);
  const listed = listStudioProjectAssets(tempRoot, SLUG);
  assert.equal(listed.ok, true);
  if (listed.ok) {
    assert.equal(listed.response.assets.some((a) => a.path === first.asset.path), true);
    assert.equal(listed.response.assets.some((a) => a.path === second.asset.path), true);
  }
  const read = readStudioProjectMediaAsset(
    tempRoot,
    SLUG,
    first.asset.relativePath.split('/'),
  );
  assert.equal(read.ok, true);
  if (read.ok) {
    assert.equal(read.contentType, 'image/png');
    assert.equal(read.bytes.equals(png), true);
  }

  // Duplicate in-flight generation for the same scene is prevented.
  let release: (() => void) | undefined;
  let startedResolve: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve;
  });
  const deferred = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const slowMock = createMockProvider(async () => {
    calls += 1;
    startedResolve?.();
    await deferred;
    return {ok: true, bytes: png, format: 'png'};
  });
  const pending = generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput({sceneId: 'scene-slow'}),
    {providers: [slowMock]},
  );
  await started;
  const duplicate = await generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput({sceneId: 'scene-slow'}),
    {providers: [slowMock]},
  );
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) {
    assert.equal(duplicate.code, 'IMAGE_GENERATION_IN_PROGRESS');
  }
  assert.equal(calls, 1);
  release?.();
  const settled = await pending;
  assert.equal(settled.ok, true);

  // Cancellation aborts before storing an asset.
  const imageDir = path.join(tempRoot, 'public', 'projects', SLUG, 'assets', 'images');
  const beforeFiles = existsSync(imageDir) ? readdirSync(imageDir).length : 0;
  let abortStarted: (() => void) | undefined;
  const cancelStarted = new Promise<void>((resolve) => {
    abortStarted = resolve;
  });
  const cancellableMock = createMockProvider(async (request) => {
    abortStarted?.();
    return await new Promise<ImageGenerationResult>((resolve) => {
      request.signal?.addEventListener('abort', () => {
        resolve({
          ok: false,
          code: 'IMAGE_CANCELLED',
          message: 'Image generation was cancelled.',
        });
      });
    });
  });
  const controller = new AbortController();
  const cancelPromise = generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput({sceneId: 'scene-cancel'}),
    {providers: [cancellableMock], signal: controller.signal},
  );
  await cancelStarted;
  controller.abort();
  const cancelled = await cancelPromise;
  assert.equal(cancelled.ok, false);
  if (!cancelled.ok) {
    assert.equal(cancelled.code, 'IMAGE_CANCELLED');
  }
  const afterFiles = existsSync(imageDir) ? readdirSync(imageDir).length : 0;
  assert.equal(afterFiles, beforeFiles);

  // Timeout and thrown secret errors are handled safely.
  const hangingMock = createMockProvider(
    async () => new Promise<ImageGenerationResult>(() => undefined),
  );
  const timedOut = await generateStudioImage(
    tempRoot,
    {},
    SLUG,
    validGenerateInput({sceneId: 'scene-timeout'}),
    {providers: [hangingMock], timeoutMs: 25},
  );
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) {
    assert.equal(timedOut.code, 'IMAGE_PROVIDER_TIMEOUT');
  }
  const throwingMock = createMockProvider(async () => {
    throw new Error(`provider exploded with ${SECRET}`);
  });
  const thrown = await generateStudioImage(
    tempRoot,
    {STUDIO_IMAGE_API_KEY: SECRET},
    SLUG,
    validGenerateInput({sceneId: 'scene-throw'}),
    {providers: [throwingMock]},
  );
  assert.equal(thrown.ok, false);
  if (!thrown.ok) {
    assert.equal(thrown.code, 'IMAGE_GENERATION_FAILED');
    assert.equal(thrown.message.includes(SECRET), false);
  }

  // Asset store rejects unsafe locations/content and junctions are blocked.
  const badExtension = storeStudioGeneratedImageAsset(tempRoot, SLUG, {
    baseName: 'image',
    extension: 'svg',
    bytes: png,
  });
  assert.equal(badExtension.ok, false);
  const traversal = storeStudioGeneratedImageAsset(tempRoot, '../escape', {
    baseName: 'image',
    extension: 'png',
    bytes: png,
  });
  assert.equal(traversal.ok, false);
  const badBytes = storeStudioGeneratedImageAsset(tempRoot, SLUG, {
    baseName: 'image',
    extension: 'png',
    bytes: Buffer.from('not png'),
  });
  assert.equal(badBytes.ok, false);
  const outsideDir = mkdtempSync(path.join(os.tmpdir(), 'ai-video-studio-image-outside-'));
  t.after(() => rmSync(outsideDir, {recursive: true, force: true}));
  const linkDir = path.join(tempRoot, 'public', 'projects', SLUG, 'assets', 'images');
  rmSync(linkDir, {recursive: true, force: true});
  mkdirSync(path.dirname(linkDir), {recursive: true});
  try {
    symlinkSync(outsideDir, linkDir, 'junction');
    const unsafe = storeStudioGeneratedImageAsset(tempRoot, SLUG, {
      baseName: 'image',
      extension: 'png',
      bytes: png,
    });
    assert.equal(unsafe.ok, false);
    if (!unsafe.ok) {
      assert.equal(unsafe.code, 'ASSET_DIRECTORY_UNSAFE');
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTSUP') {
      throw error;
    }
  }
});

test('image plans support prompts, variants, alternatives, approval, assignment, removal, and validation', () => {
  const legacy = createDocument();
  assert.equal(validateStudioDocumentContent(legacy).ok, true);
  assert.equal(validateSchema(legacy), true);

  const scene = legacy.scenes[0] as StudioScene;
  const prompt = buildStudioImagePrompt({
    scene,
    style: 'cinematic',
    aspectRatio: '16:9',
  });
  assert.match(prompt, /Opening hook/);
  assert.match(prompt, /Visual style:/);
  assert.match(prompt, /Composition:/);
  assert.match(prompt, /Lighting:/);
  assert.match(prompt, /Color palette:/);
  assert.match(prompt, /Aspect ratio 16:9/);
  const variants = buildStudioImagePromptVariants({
    scene,
    style: 'minimal',
    aspectRatio: '1:1',
  });
  assert.ok(variants.length >= 2);
  assert.equal(new Set(variants).size, variants.length);
  for (const style of [
    'cinematic',
    'documentary',
    'educational',
    'explainer',
    'promotional',
    'minimal',
  ] as const) {
    assert.match(
      buildStudioImagePrompt({scene, style, aspectRatio: '9:16'}),
      /Visual style:/,
    );
  }

  const plan = createPlan(legacy);
  assert.equal(plan.plan.status, 'draft');
  assert.equal(plan.plan.alternatives.length, 0);
  assert.equal(validateStudioDocumentContent(plan.document).ok, true);
  assert.equal(validateSchema(plan.document), true);

  const withVariants = setStudioImagePromptVariants(
    plan.document,
    plan.plan.id,
    variants,
    LATER,
  );
  assert.equal(withVariants.ok, true);
  if (!withVariants.ok) {
    return;
  }
  assert.equal(withVariants.plan.promptVariants.length, variants.length);
  assert.equal(validateStudioDocumentContent(withVariants.document).ok, true);

  const updated = updateStudioImagePlan(withVariants.document, plan.plan.id, {
    prompt: 'Updated documentary prompt.',
    style: 'documentary',
    aspectRatio: '4:3',
    width: 320,
    height: 180,
    now: LATER,
  });
  assert.equal(updated.ok, true);
  if (!updated.ok) {
    return;
  }
  assert.equal(updated.plan.style, 'documentary');
  assert.equal(updated.plan.aspectRatio, '4:3');

  const assetA = `projects/${SLUG}/assets/images/hero-a.png`;
  const assetB = `projects/${SLUG}/assets/images/hero-b.png`;
  const addedA = addStudioImageAlternative(updated.document, {
    planId: plan.plan.id,
    assetPath: assetA,
    width: 320,
    height: 180,
    format: 'png',
    provider: 'mock',
    now: LATER,
  });
  assert.equal(addedA.ok, true);
  if (!addedA.ok) {
    return;
  }
  assert.equal(addedA.plan.status, 'ready');
  assert.equal(addedA.plan.alternatives.length, 1);
  assert.equal(addedA.plan.alternatives[0]?.status, 'pending');
  assert.equal(validateStudioDocumentContent(addedA.document).ok, true);
  assert.equal(validateSchema(addedA.document), true);

  const addedB = addStudioImageAlternative(addedA.document, {
    planId: plan.plan.id,
    assetPath: assetB,
    width: 320,
    height: 180,
    format: 'jpg',
    provider: 'mock',
    prompt: 'Updated documentary prompt.',
    now: LATER,
  });
  assert.equal(addedB.ok, true);
  if (!addedB.ok) {
    return;
  }
  const altA = addedB.plan.alternatives[0];
  const altB = addedB.plan.alternatives[1];
  assert.ok(altA !== undefined && altB !== undefined);
  if (altA === undefined || altB === undefined) {
    return;
  }

  // Approval requires an explicit decision and only one alternative can be approved.
  const approveBefore = assignStudioImageAlternativeToScene(addedB.document, {
    planId: plan.plan.id,
    alternativeId: altA.id,
    now: LATER,
  });
  assert.equal(approveBefore.ok, false);
  if (!approveBefore.ok) {
    assert.equal(approveBefore.code, 'IMAGE_NOT_APPROVED');
  }
  const rejectA = setStudioImageAlternativeDecision(addedB.document, {
    planId: plan.plan.id,
    alternativeId: altA.id,
    decision: 'rejected',
    now: LATER,
  });
  assert.equal(rejectA.ok, true);
  if (rejectA.ok) {
    assert.equal(rejectA.plan.alternatives[0]?.status, 'rejected');
    assert.equal(rejectA.plan.approvedAlternativeId, undefined);
    assert.equal(validateStudioDocumentContent(rejectA.document).ok, true);
  }
  const approveA = setStudioImageAlternativeDecision(addedB.document, {
    planId: plan.plan.id,
    alternativeId: altA.id,
    decision: 'approved',
    now: LATER,
  });
  assert.equal(approveA.ok, true);
  if (!approveA.ok) {
    return;
  }
  assert.equal(approveA.plan.approvedAlternativeId, altA.id);
  assert.equal(approveA.plan.alternatives[0]?.status, 'approved');
  assert.equal(validateStudioDocumentContent(approveA.document).ok, true);
  const approveB = setStudioImageAlternativeDecision(approveA.document, {
    planId: plan.plan.id,
    alternativeId: altB.id,
    decision: 'approved',
    now: LATER,
  });
  assert.equal(approveB.ok, true);
  if (!approveB.ok) {
    return;
  }
  assert.equal(approveB.plan.approvedAlternativeId, altB.id);
  assert.equal(approveB.plan.alternatives[0]?.status, 'rejected');
  assert.equal(approveB.plan.alternatives[1]?.status, 'approved');
  assert.equal(validateStudioDocumentContent(approveB.document).ok, true);
  const resetB = setStudioImageAlternativeDecision(approveB.document, {
    planId: plan.plan.id,
    alternativeId: altB.id,
    decision: 'pending',
    now: LATER,
  });
  assert.equal(resetB.ok, true);
  if (resetB.ok) {
    assert.equal(resetB.plan.approvedAlternativeId, undefined);
    assert.equal(validateStudioDocumentContent(resetB.document).ok, true);
  }

  // Assignment requires approval and only applies to Image scenes.
  const assignB = assignStudioImageAlternativeToScene(approveB.document, {
    planId: plan.plan.id,
    alternativeId: altB.id,
    now: LATER,
  });
  assert.equal(assignB.ok, true);
  if (!assignB.ok) {
    return;
  }
  assert.equal(validateStudioDocumentContent(assignB.document).ok, true);
  assert.equal(validateSchema(assignB.document), true);
  const assignedScene = assignB.document.scenes.find(
    (candidate) => candidate.id === 'scene-image',
  );
  assert.equal(assignedScene?.props.src, assetB);
  assert.equal(assignedScene?.props.alt, 'Existing proof image');
  assert.equal(assignedScene?.props.fit, 'contain');
  assert.equal(assignedScene?.props.positionX, 35);
  assert.equal(assignedScene?.props.positionY, 60);
  assert.equal(assignedScene?.props.scale, 1.25);
  assert.equal(assignedScene?.props.cropTop, 5);
  assert.equal(assignedScene?.props.cropRight, 10);
  assert.equal(assignedScene?.props.cropBottom, 15);
  assert.equal(assignedScene?.props.cropLeft, 20);
  assert.equal(assignedScene?.props.backgroundColor, '#112233');
  assert.equal(assignedScene?.props.title, 'Production-ready visuals');
  assert.equal(assignedScene?.title, 'Product proof image');
  assert.deepEqual(
    assignB.document.scenes.map((candidate) => candidate.id),
    ['scene-hook', 'scene-image'],
  );

  const hookPlan = createPlan(assignB.document, 'scene-hook', 'Hook prompt.');
  assert.equal(hookPlan.ok, true);
  if (hookPlan.ok) {
    const hookAlt = addStudioImageAlternative(hookPlan.document, {
      planId: hookPlan.plan.id,
      assetPath: assetA,
      width: 320,
      height: 180,
      format: 'png',
      provider: 'mock',
      now: LATER,
    });
    assert.equal(hookAlt.ok, true);
    if (hookAlt.ok) {
      const hookAltId = hookAlt.plan.alternatives[0]?.id ?? '';
      const approvedHook = setStudioImageAlternativeDecision(hookAlt.document, {
        planId: hookPlan.plan.id,
        alternativeId: hookAltId,
        decision: 'approved',
        now: LATER,
      });
      assert.equal(approvedHook.ok, true);
      if (approvedHook.ok) {
        const nonImageAssign = assignStudioImageAlternativeToScene(
          approvedHook.document,
          {
            planId: hookPlan.plan.id,
            alternativeId: hookAltId,
            now: LATER,
          },
        );
        assert.equal(nonImageAssign.ok, false);
        if (!nonImageAssign.ok) {
          assert.equal(nonImageAssign.code, 'SCENE_NOT_IMAGE');
        }
      }
    }
  }

  // Reuse existing project image preserves all other scene props.
  const reused = reuseStudioProjectImageOnScene(assignB.document, {
    sceneId: 'scene-image',
    assetPath: assetA,
    now: LATER,
  });
  assert.equal(reused.ok, true);
  if (reused.ok) {
    const reusedScene = reused.document.scenes.find((s) => s.id === 'scene-image');
    assert.equal(reusedScene?.props.src, assetA);
    assert.equal(reusedScene?.props.backgroundColor, '#112233');
    assert.equal(reusedScene?.props.fit, 'contain');
    assert.equal(validateStudioDocumentContent(reused.document).ok, true);
  }
  const badReuse = reuseStudioProjectImageOnScene(assignB.document, {
    sceneId: 'scene-image',
    assetPath: 'https://example.com/image.png',
    now: LATER,
  });
  assert.equal(badReuse.ok, false);

  // Invalid plan data is rejected by semantic validation and schema validation.
  const validDoc = approveB.document;
  const validPlan = validDoc.imagePlans?.[0];
  assert.ok(validPlan !== undefined);
  if (validPlan !== undefined) {
    const withPlan = (patch: Record<string, unknown>, base = validDoc): unknown => ({
      ...base,
      imagePlans: [{...validPlan, ...patch}],
    });
    const invalidCases: readonly unknown[] = [
      withPlan({sceneId: 'missing-scene'}),
      withPlan({prompt: '   '}),
      withPlan({style: 'watercolor'}),
      withPlan({aspectRatio: '21:9'}),
      withPlan({width: 32}),
      withPlan({height: 5000}),
      withPlan({status: 'draft'}),
      withPlan({status: 'ready', alternatives: []}),
      withPlan({status: 'failed', error: ''}),
      withPlan({approvedAlternativeId: 'imgalt_999'}),
      withPlan({status: 'failed', error: 'Failure.'}),
      withPlan({
        alternatives: [
          {...validPlan.alternatives[0], assetPath: 'https://example.com/x.png'},
        ],
        approvedAlternativeId: undefined,
      }),
      withPlan({
        alternatives: [
          {...validPlan.alternatives[0], assetPath: 'projects/other-fixture/x.png'},
        ],
        approvedAlternativeId: undefined,
      }),
      withPlan({
        alternatives: [
          {...validPlan.alternatives[0], assetPath: `projects/${SLUG}/../x.png`},
        ],
        approvedAlternativeId: undefined,
      }),
      withPlan({
        alternatives: [
          {...validPlan.alternatives[0], format: 'gif'},
        ],
        approvedAlternativeId: undefined,
      }),
      withPlan({
        alternatives: [
          {...validPlan.alternatives[0], status: 'approved'},
        ],
      }),
      withPlan({extraField: true}),
      withPlan({createdAt: 'bad'}),
      withPlan({updatedAt: '2027-01-01T00:00:00.000Z'}),
    ];
    for (const candidate of invalidCases) {
      const schemaOk = validateSchema(candidate);
      const semanticOk = validateStudioDocumentContent(
        candidate as StudioDocumentContent,
      ).ok;
      assert.equal(
        schemaOk && semanticOk,
        false,
        `invalid image plan should be rejected: ${JSON.stringify(candidate).slice(0, 140)}`,
      );
    }
  }

  // Failure metadata is safe and ready plans keep existing alternatives.
  const failedPlan = markStudioImageGenerationFailed(
    plan.document,
    plan.plan.id,
    `Provider error ${SECRET}\nline two`,
    LATER,
  );
  assert.equal(failedPlan.ok, true);
  if (failedPlan.ok) {
    assert.equal(failedPlan.plan.status, 'failed');
    assert.equal((failedPlan.plan.error ?? '').includes('\n'), false);
    assert.equal(validateStudioDocumentContent(failedPlan.document).ok, true);
  }
  const keptReady = markStudioImageGenerationFailed(
    approveB.document,
    plan.plan.id,
    'Regeneration failed.',
    LATER,
  );
  assert.equal(keptReady.ok, true);
  if (keptReady.ok) {
    assert.equal(keptReady.plan.status, 'ready');
    assert.equal(keptReady.document, approveB.document);
  }

  // Removal helpers: plan metadata, image scene with locked-track and last-scene guards.
  const removedPlan = removeStudioImagePlan(approveB.document, plan.plan.id);
  assert.equal(removedPlan.ok, true);
  if (removedPlan.ok) {
    assert.equal(removedPlan.document.imagePlans?.length, 0);
    assert.equal(validateStudioDocumentContent(removedPlan.document).ok, true);
  }
  const removedScene = removeStudioSceneImage(approveB.document, {
    sceneId: 'scene-image',
    now: LATER,
  });
  assert.equal(removedScene.ok, true);
  if (removedScene.ok) {
    assert.equal(removedScene.document.scenes.some((s) => s.id === 'scene-image'), false);
    assert.equal(removedScene.document.clips.some((clip) => clip.refId === 'scene-image'), false);
    assert.equal(removedScene.document.imagePlans?.length, 0);
    assert.equal(removedScene.document.scenes.length, 1);
    assert.equal(validateStudioDocumentContent(removedScene.document).ok, true);
  }
  const lastSceneDocument: StudioDocumentContent = {
    ...(removedScene.ok ? removedScene.document : createDocument()),
    scenes: [
      {
        ...createDocument().scenes[1]!,
      },
    ],
    clips: [
      {
        ...createDocument().clips[1]!,
      },
    ],
  };
  const lastRemoved = removeStudioSceneImage(lastSceneDocument, {
    sceneId: 'scene-image',
    now: LATER,
  });
  assert.equal(lastRemoved.ok, false);
  if (!lastRemoved.ok) {
    assert.equal(lastRemoved.code, 'CANNOT_REMOVE_LAST_SCENE');
  }
  const lockedDocument: StudioDocumentContent = {
    ...approveB.document,
    tracks: approveB.document.tracks.map((track) =>
      track.id === 'track-video' ? {...track, locked: true} : track,
    ),
  };
  const lockedRemove = removeStudioSceneImage(lockedDocument, {
    sceneId: 'scene-image',
    now: LATER,
  });
  assert.equal(lockedRemove.ok, false);
  if (!lockedRemove.ok) {
    assert.equal(lockedRemove.code, 'TRACK_LOCKED');
  }
});

test('image plans integrate with undo/redo, autosave, recovery, editor conversions, preview, and render metadata', () => {
  const {draftDocument, document} = createDocumentWithPlan();
  const plan = document.imagePlans?.[0];
  assert.ok(plan !== undefined);
  if (plan === undefined) {
    return;
  }
  const approved = setStudioImageAlternativeDecision(document, {
    planId: plan.id,
    alternativeId: plan.alternatives[0]?.id ?? '',
    decision: 'approved',
    now: LATER,
  });
  assert.equal(approved.ok, true);
  if (!approved.ok) {
    return;
  }
  const assigned = assignStudioImageAlternativeToScene(approved.document, {
    planId: plan.id,
    alternativeId: plan.alternatives[0]?.id ?? '',
    now: LATER,
  });
  assert.equal(assigned.ok, true);
  if (!assigned.ok) {
    return;
  }
  const finalDocument = assigned.document;

  // Preview and render metadata resolve the image scene with the local asset.
  const preview = resolveStudioPreview(finalDocument);
  const imagePlacement = preview.scenes.find(
    (placement) => placement.scene.id === 'scene-image',
  );
  assert.equal(imagePlacement?.startFrame, 120);
  assert.equal(imagePlacement?.scene.props.src, `projects/${SLUG}/assets/images/hero.png`);
  assert.equal(
    calculateStudioRenderMetadata({
      projectSlug: SLUG,
      studioDocument: finalDocument,
    }).durationInFrames,
    300,
  );

  // Undo/redo snapshots preserve plans and assignments.
  let history = recordStudioHistoryEdit(EMPTY_STUDIO_EDITOR_HISTORY, {
    previousContent: draftDocument,
    nextContent: finalDocument,
    now: 1,
  });
  const undo = undoStudioHistory(history, finalDocument);
  assert.ok(undo !== null);
  if (undo !== null) {
    assert.equal(undo.content.imagePlans?.[0]?.alternatives.length, 0);
    assert.equal(
      undo.content.scenes.find((s) => s.id === 'scene-image')?.props.src,
      `projects/${SLUG}/assets/old.png`,
    );
    history = undo.history;
    const redo = redoStudioHistory(history, undo.content);
    assert.ok(redo !== null);
    if (redo !== null) {
      assert.equal(redo.content.imagePlans?.[0]?.alternatives.length, 1);
      assert.equal(
        redo.content.scenes.find((s) => s.id === 'scene-image')?.props.src,
        `projects/${SLUG}/assets/images/hero.png`,
      );
    }
  }

  // Autosave fingerprint and eligibility include imagePlans.
  assert.notEqual(
    getStudioDocumentSaveFingerprint(draftDocument),
    getStudioDocumentSaveFingerprint(finalDocument),
  );
  const stateInput = {
    document: {...draftDocument, revision: 1},
    savedRevision: 1,
    savedHash: 'a'.repeat(64),
    selectedSceneId: 'scene-image',
    dirty: true,
  };
  const eligibility = getStudioAutosaveEligibility({
    state: stateInput,
    hasDraftFieldEdits: false,
    hasInvalidJson: false,
    hasInvalidDurationDraft: false,
    saveInFlight: false,
    conflict: false,
    autosavePaused: false,
    reloadConfirmationOpen: false,
    lastSavedContentFingerprint: null,
  });
  assert.equal(eligibility.eligible, true);

  // Editor conversions and recovery records retain image plans.
  const persisted: StudioDocument = {...finalDocument, revision: 3};
  const content = studioDocumentContentFromDocument(persisted);
  assert.equal(content.imagePlans?.length, 1);
  const editorState = createStudioEditorState({
    document: persisted,
    revision: 3,
    hash: 'b'.repeat(64),
  });
  const applied = applyStudioEditorDocumentContent(editorState, content, true);
  assert.equal(applied.document.imagePlans?.[0]?.id, plan.id);
  assert.equal(
    applied.document.scenes.find((s) => s.id === 'scene-image')?.props.src,
    `projects/${SLUG}/assets/images/hero.png`,
  );
  const record = createStudioRecoveryRecord(applied, {}, null, 100);
  assert.equal(isStudioRecoveryRecord(record), true);
  assert.equal(record.documentContent.imagePlans?.[0]?.id, plan.id);
});

test('image generation panel is wired into the Studio editor and client API', () => {
  const editorSource = readFileSync(
    path.join(repoRoot, 'studio', 'client', 'components', 'StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /StudioImageGenerationPanel/);
  assert.match(editorSource, /editor-image-generation-panel/);
  const panelSource = readFileSync(
    path.join(repoRoot, 'studio', 'client', 'components', 'StudioImageGenerationPanel.tsx'),
    'utf8',
  );
  assert.match(panelSource, /fetchImageStatus/);
  assert.match(panelSource, /generateStudioImageAsset/);
  assert.match(panelSource, /Cancel generation/);
  assert.match(panelSource, /Approve/);
  assert.match(panelSource, /Reject/);
  assert.match(panelSource, /Assign to scene/);
  assert.match(panelSource, /Remove image scene/);
  const apiSource = readFileSync(
    path.join(repoRoot, 'studio', 'client', 'api.ts'),
    'utf8',
  );
  assert.match(apiSource, /\/api\/image\/status/);
  assert.match(apiSource, /\/images\/generate/);
});

test('generated image assets can be removed safely and referenced assets are protected', async (t) => {
  const tempRoot = createTempRoot(t);
  writeValidProject(tempRoot);
  const png = createPng(320, 180);
  const stored = storeStudioGeneratedImageAsset(tempRoot, SLUG, {
    baseName: 'image_scene-image',
    extension: 'png',
    bytes: png,
  });
  assert.equal(stored.ok, true);
  if (!stored.ok) {
    return;
  }
  const storedPath = stored.response.asset.path;

  // Traversal, wrong-project, and missing paths are rejected.
  for (const badInput of [
    {kind: 'image', path: `projects/other-fixture/${stored.response.asset.relativePath}`},
    {kind: 'image', path: `projects/${SLUG}/../escape.png`},
    {kind: 'image', path: storedPath, extra: true},
    {kind: 'audio', path: storedPath},
  ]) {
    const rejected = removeStudioProjectAsset(tempRoot, SLUG, badInput);
    assert.equal(rejected.ok, false);
    assert.equal(existsSync(path.join(tempRoot, 'public', storedPath)), true);
  }
  const missing = removeStudioProjectAsset(tempRoot, SLUG, {
    kind: 'image',
    path: `projects/${SLUG}/assets/images/missing.png`,
  });
  assert.equal(missing.ok, false);

  const server = await startStudioServer({
    rootDir: tempRoot,
    env: {},
    port: 0,
    onError: () => undefined,
  });
  t.after(async () => {
    await server.close();
  });
  const doc = createDocument();
  const referencedDocument = {
    ...doc,
    scenes: doc.scenes.map((scene) =>
      scene.id === 'scene-image'
        ? {...scene, props: {...scene.props, src: storedPath}}
        : scene,
    ),
  };
  const put = await request(server, `/api/projects/${SLUG}/studio-document`, {
    method: 'PUT',
    headers: {'Content-Type': 'application/json; charset=utf-8'},
    body: JSON.stringify({content: referencedDocument, expectedRevision: null}),
  });
  assert.equal(put.status, 200, put.body.toString('utf8'));
  const blocked = await request(server, `/api/projects/${SLUG}/assets/remove`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json; charset=utf-8'},
    body: JSON.stringify({kind: 'image', path: storedPath}),
  });
  assert.equal(blocked.status, 409);
  const blockedBody = JSON.parse(blocked.body.toString('utf8')) as {error: string};
  assert.equal(blockedBody.error, 'ASSET_IN_USE');
  assert.equal(existsSync(path.join(tempRoot, 'public', storedPath)), true);

  // After removing the scene reference, removal succeeds through the API.
  const updatedDoc = {
    ...doc,
  };
  const put2 = await request(server, `/api/projects/${SLUG}/studio-document`, {
    method: 'PUT',
    headers: {'Content-Type': 'application/json; charset=utf-8'},
    body: JSON.stringify({content: updatedDoc, expectedRevision: 1}),
  });
  assert.equal(put2.status, 200, put2.body.toString('utf8'));
  const removed = await request(server, `/api/projects/${SLUG}/assets/remove`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json; charset=utf-8'},
    body: JSON.stringify({kind: 'image', path: storedPath}),
  });
  assert.equal(removed.status, 200, removed.body.toString('utf8'));
  const removedBody = JSON.parse(removed.body.toString('utf8')) as {
    removedPath: string;
  };
  assert.equal(removedBody.removedPath, storedPath);
  assert.equal(existsSync(path.join(tempRoot, 'public', storedPath)), false);
});

test('Studio server exposes image status and generation routes with mock providers', async (t) => {
  const tempRoot = createTempRoot(t);
  writeValidProject(tempRoot);
  const png = createPng(320, 180);
  const mock = createReadyMockProvider(png, 'png');
  const server = await startStudioServer({
    rootDir: tempRoot,
    env: {STUDIO_IMAGE_API_KEY: SECRET},
    port: 0,
    imageProviders: async () => [mock],
    onError: () => undefined,
  });
  t.after(async () => {
    await server.close();
  });

  const statusResponse = await request(server, '/api/image/status');
  assert.equal(statusResponse.status, 200);
  const statusBody = JSON.parse(statusResponse.body.toString('utf8')) as {
    availableProviderIds: string[];
  };
  assert.deepEqual(statusBody.availableProviderIds, ['mock']);
  assert.equal(statusResponse.body.toString('utf8').includes(SECRET), false);

  const payload = JSON.stringify(validGenerateInput());
  const generatedResponse = await request(
    server,
    `/api/projects/${SLUG}/images/generate`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: payload,
    },
  );
  assert.equal(generatedResponse.status, 200);
  const generated = JSON.parse(
    generatedResponse.body.toString('utf8'),
  ) as StudioImageGenerateResponse;
  assert.equal(generated.ok, true);
  if (!generated.ok) {
    return;
  }
  assert.match(generated.asset.path, /^projects\/demo-explainer\/assets\/images\//);
  const assetsResponse = await request(server, `/api/projects/${SLUG}/assets`);
  assert.equal(assetsResponse.status, 200);
  const assetsBody = JSON.parse(assetsResponse.body.toString('utf8')) as {
    assets: Array<{path: string}>;
  };
  assert.equal(
    assetsBody.assets.some((asset) => asset.path === generated.asset.path),
    true,
  );
  const mediaResponse = await request(server, `/${generated.asset.path}`);
  assert.equal(mediaResponse.status, 200);
  assert.match(String(mediaResponse.headers['content-type']), /^image\/png/);
  assert.equal(mediaResponse.body.equals(png), true);

  const invalidJson = await request(
    server,
    `/api/projects/${SLUG}/images/generate`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: '{bad json',
    },
  );
  assert.equal(invalidJson.status, 400);
  const nonJson = await request(server, `/api/projects/${SLUG}/images/generate`, {
    method: 'POST',
    headers: {'Content-Type': 'text/plain'},
    body: payload,
  });
  assert.equal(nonJson.status, 415);
  const unexpectedField = await request(
    server,
    `/api/projects/${SLUG}/images/generate`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: JSON.stringify({...validGenerateInput(), extra: true}),
    },
  );
  assert.equal(unexpectedField.status, 200);
  const unexpectedBody = JSON.parse(
    unexpectedField.body.toString('utf8'),
  ) as StudioImageGenerateResponse;
  assert.equal(unexpectedBody.ok, false);
  if (!unexpectedBody.ok) {
    assert.equal(unexpectedBody.code, 'IMAGE_INVALID_REQUEST');
  }
});
