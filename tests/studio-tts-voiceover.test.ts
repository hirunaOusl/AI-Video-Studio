import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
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
import {fileURLToPath} from 'node:url';
import Ajv from 'ajv';
import type {
  StudioTtsProviderStatus,
  StudioVoiceoverGenerateResponse,
} from '../studio/shared/api';
import type {
  StudioDocumentContent,
  StudioDocument,
  StudioVoiceover,
} from '../studio/shared/studio-document';
import {
  moveClip,
  splitClip,
  trimClip,
  updateTrackState,
  validateStudioDocumentContent,
} from '../studio/shared/studio-timeline';
import {resolveStudioPreview} from '../studio/shared/studio-preview';
import {calculateStudioRenderMetadata} from '../studio/shared/studio-render';
import {
  applyStudioVoiceoverGeneration,
  createStudioVoiceoverDraft,
  deleteStudioVoiceover,
  findPrimaryVoiceoverForScene,
  isStudioVoiceoverLocked,
  markStudioVoiceoverGenerationFailed,
  updateStudioVoiceoverDraft,
} from '../studio/shared/studio-voiceover';
import {
  applyStudioEditorDocumentContent,
  createStudioEditorState,
  studioDocumentContentFromDocument,
} from '../studio/client/studio-editor';
import {getStudioDocumentSaveFingerprint, getStudioAutosaveEligibility} from '../studio/client/studio-autosave';
import {
  recordStudioHistoryEdit,
  redoStudioHistory,
  undoStudioHistory,
  EMPTY_STUDIO_EDITOR_HISTORY,
} from '../studio/client/studio-history';
import {
  createStudioRecoveryRecord,
  isStudioRecoveryRecord,
} from '../studio/client/studio-recovery';
import {
  detectTtsProviders,
  getStudioTtsStatus,
  isUnsafeTtsAddress,
  TTS_PROVIDER_OPENAI_COMPATIBLE,
  TTS_PROVIDER_WINDOWS_SAPI,
  type DetectedTtsProvider,
  type TtsFetchLike,
  type TtsSynthesisRequest,
  type TtsSynthesisResult,
} from '../studio/server/tts-providers';
import {
  generateStudioVoiceover,
  probeStudioAudioFile,
} from '../studio/server/voiceovers';
import {
  listStudioProjectAudioAssets,
  readStudioProjectMediaAsset,
  storeStudioGeneratedAudioAsset,
} from '../studio/server/assets';
import {startStudioServer, type StudioServer} from '../studio/server/server';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const SLUG = 'voiceover-fixture';
const DEMO_SLUG = 'demo-explainer';
const NOW = '2027-01-02T10:00:00.000Z';
const LATER = '2027-01-02T10:05:00.000Z';
const SECRET = 'tts-super-secret-value-8841';

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-voiceover-'),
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

const writeValidProject = (tempRoot: string, slug = DEMO_SLUG): void => {
  const projectDir = path.join(tempRoot, 'projects', slug);
  const title = 'Voiceover Fixture Project';
  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'VoiceoverFixture',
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

const createWavBuffer = (durationSeconds: number): Buffer => {
  const sampleRate = 8000;
  const channels = 1;
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const dataSize = Math.round(durationSeconds * sampleRate) * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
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
      title: 'Hook',
      durationInFrames: 120,
      props: {
        eyebrow: 'Hook',
        headline: 'Hook',
        support: 'Hook support.',
      },
    },
    {
      id: 'scene-cta',
      component: 'cta',
      slot: 'cta',
      title: 'Call to Action',
      durationInFrames: 180,
      props: {
        eyebrow: 'CTA',
        headline: 'CTA',
        support: 'CTA support.',
        action: 'Act now',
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
      id: 'track-music',
      kind: 'audio',
      name: 'Music',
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
      id: 'clip-cta',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-cta',
      startFrame: 150,
      durationInFrames: 150,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-music',
      trackId: 'track-music',
      kind: 'audio',
      refId: 'audio-music',
      startFrame: 0,
      durationInFrames: 300,
      sourceStartFrame: 0,
    },
  ],
  overlays: [],
  transitions: [],
  audio: [
    {
      id: 'audio-music',
      src: `projects/${SLUG}/assets/music.mp3`,
      durationInFrames: 300,
      title: 'Background music',
      volume: 0.4,
      fadeInFrames: 10,
      fadeOutFrames: 20,
      loop: false,
    },
  ],
});

const mockSettings = {
  provider: 'mock',
  voiceId: 'mock-voice',
  language: 'en-US',
  speed: 1,
  pitch: 0,
};

const createDraft = (
  document: StudioDocumentContent,
  sceneIds: readonly string[] = ['scene-hook'],
  text = 'Welcome to the fixture narration.',
) => {
  const result = createStudioVoiceoverDraft(document, {
    ...mockSettings,
    sceneIds,
    text,
    now: NOW,
  });
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result;
};

const createGeneratedDocument = () => {
  const draft = createDraft(createDocument());
  const generated = applyStudioVoiceoverGeneration(draft.document, {
    voiceoverId: draft.voiceover.id,
    asset: {
      path: `projects/${SLUG}/assets/voiceover/vo.wav`,
      relativePath: 'assets/voiceover/vo.wav',
      name: 'vo.wav',
      sizeBytes: 128,
    },
    durationInFrames: 60,
    provider: 'mock',
    voiceId: 'mock-voice',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    generatedAt: NOW,
    now: NOW,
  });
  if (!generated.ok) {
    throw new Error(generated.message);
  }
  return {draftDocument: draft.document, document: generated.document};
};

const mockStatus = (
  overrides: Partial<StudioTtsProviderStatus> = {},
): StudioTtsProviderStatus => ({
  id: 'mock',
  label: 'Mock TTS',
  kind: 'mock',
  status: 'ready',
  available: true,
  message: 'Mock provider ready.',
  apiKeyEnvVar: null,
  apiKeyPresent: false,
  languages: ['en-US'],
  voices: [{id: 'mock-voice', name: 'Mock Voice', language: 'en-US'}],
  capabilities: {
    speed: {min: 0.5, max: 2, default: 1},
    pitch: {supported: true, min: -12, max: 12, default: 0},
    formats: ['wav'],
    maxTextLength: 5000,
  },
  ...overrides,
});

const createMockProvider = (
  synthesize: (request: TtsSynthesisRequest) => Promise<TtsSynthesisResult>,
  status: StudioTtsProviderStatus = mockStatus(),
): DetectedTtsProvider => ({
  status,
  synthesize: status.available ? synthesize : null,
});

const createReadyMockProvider = (
  bytes: Buffer = createWavBuffer(1),
): DetectedTtsProvider => {
  return createMockProvider(async () => ({ok: true, bytes, format: 'wav'}));
};

const validGenerateInput = (overrides: Record<string, unknown> = {}) => ({
  voiceoverId: 'vo_1',
  text: 'Hello from the mock provider.',
  provider: 'mock',
  voiceId: 'mock-voice',
  language: 'en-US',
  speed: 1,
  pitch: 0,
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
        headers: {Connection: 'close', ...options.headers},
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

test('voiceover schema and semantic validation accept drafts, generated audio, and legacy documents', () => {
  const legacy = createDocument();
  assert.equal(validateStudioDocumentContent(legacy).ok, true);
  assert.equal(validateSchema(legacy), true);
  assert.equal(validateSchema(legacy) && legacy.voiceovers === undefined, true);

  const draft = createDraft(legacy);
  assert.equal(draft.ok, true);
  if (!draft.ok) {
    return;
  }
  assert.equal(validateStudioDocumentContent(draft.document).ok, true);
  assert.equal(validateSchema(draft.document), true);
  assert.equal(draft.voiceover.status, 'draft');
  assert.equal(draft.voiceover.sceneIds[0], 'scene-hook');

  const generated = createGeneratedDocument();
  assert.equal(validateStudioDocumentContent(generated.document).ok, true);
  assert.equal(validateSchema(generated.document), true);
  const generatedVoiceover = generated.document.voiceovers?.[0];
  assert.equal(generatedVoiceover?.status, 'ready');
  assert.equal(generatedVoiceover?.audioId, 'voaudio_1');
  const generatedAudio = generated.document.audio.find(
    (audio) => audio.id === 'voaudio_1',
  );
  assert.equal(generatedAudio?.src, generatedVoiceover?.audioAssetPath);
  assert.equal(generatedVoiceover?.durationInFrames, 60);
  const generatedClip = generated.document.clips.find(
    (clip) => clip.kind === 'audio' && clip.refId === 'voaudio_1',
  );
  assert.equal(generatedClip?.startFrame, 0);
  assert.equal(generatedClip?.durationInFrames, 60);
  // Existing music track and clip remain untouched.
  assert.equal(
    generated.document.audio.some((audio) => audio.id === 'audio-music'),
    true,
  );
  assert.equal(
    generated.document.clips.some((clip) => clip.id === 'clip-music'),
    true,
  );
});

test('voiceover validation rejects invalid text, scenes, assets, timestamps, and status invariants', () => {
  const {document} = createGeneratedDocument();
  const voiceover = document.voiceovers?.[0];
  assert.ok(voiceover !== undefined);
  if (voiceover === undefined) {
    return;
  }
  const withVoiceover = (
    patch: Record<string, unknown>,
    base: StudioDocumentContent = document,
  ): unknown => ({
    ...base,
    voiceovers: [{...voiceover, ...patch}],
  });

  const invalidCases: readonly unknown[] = [
    withVoiceover({text: '   '}),
    withVoiceover({text: 'bad\u0000text'}),
    withVoiceover({text: 'x'.repeat(5001)}),
    withVoiceover({provider: 'Bad Provider'}),
    withVoiceover({voiceId: 'bad/voice'}),
    withVoiceover({language: 'EN-us'}),
    withVoiceover({speed: 4}),
    withVoiceover({pitch: 30}),
    withVoiceover({sceneIds: ['missing-scene']}),
    withVoiceover({sceneIds: ['scene-hook', 'scene-hook']}),
    withVoiceover({status: 'ready', audioId: undefined}),
    withVoiceover({status: 'ready', audioId: 'audio-music'}),
    withVoiceover({status: 'ready', audioAssetPath: `projects/${SLUG}/assets/other.wav`}),
    withVoiceover({
      status: 'ready',
      audioAssetPath: 'projects/other-fixture/assets/voiceover/vo.wav',
    }),
    withVoiceover({
      status: 'ready',
      audioAssetPath: `projects/${SLUG}/../other.wav`,
    }),
    withVoiceover({status: 'ready', durationInFrames: 0}),
    withVoiceover({status: 'ready', generatedAt: 'not-a-timestamp'}),
    withVoiceover({status: 'ready', error: 'should not exist'}),
    withVoiceover({status: 'draft'}),
    withVoiceover({status: 'failed', error: ''}),
    withVoiceover({createdAt: 'bad'}),
    withVoiceover({updatedAt: '2027-01-01T00:00:00.000Z'}),
    withVoiceover({extraField: true}),
  ];
  for (const candidate of invalidCases) {
    const schemaOk = validateSchema(candidate);
    const semanticOk = validateStudioDocumentContent(
      candidate as StudioDocumentContent,
    ).ok;
    assert.equal(
      schemaOk && semanticOk,
      false,
      `invalid voiceover should be rejected: ${JSON.stringify(candidate).slice(0, 120)}`,
    );
  }

  // Duplicate voiceover ids are rejected.
  const duplicate = {
    ...document,
    voiceovers: [voiceover, {...voiceover}],
  };
  assert.equal(validateStudioDocumentContent(duplicate).ok, false);

  // Failed status with safe error is valid; editing it returns to draft.
  const failed = {
    ...document,
    audio: document.audio.filter((audio) => audio.id !== 'voaudio_1'),
    clips: document.clips.filter((clip) => clip.refId !== 'voaudio_1'),
    voiceovers: [
      {
        ...voiceover,
        status: 'failed',
        audioId: undefined,
        audioAssetPath: undefined,
        durationInFrames: undefined,
        generatedAt: undefined,
        error: 'Provider unavailable.',
      },
    ],
  };
  assert.equal(
    validateStudioDocumentContent(failed as StudioDocumentContent).ok,
    true,
  );
});

test('voiceovers support draft editing, scene association, regeneration, deletion, and locked tracks', () => {
  const draft = createDraft(createDocument(), ['scene-cta']);
  assert.equal(draft.ok, true);
  if (!draft.ok) {
    return;
  }
  assert.equal(findPrimaryVoiceoverForScene(draft.document, 'scene-cta')?.id, draft.voiceover.id);
  assert.equal(findPrimaryVoiceoverForScene(draft.document, 'scene-hook'), undefined);

  const edited = updateStudioVoiceoverDraft(draft.document, draft.voiceover.id, {
    text: 'Edited narration for the CTA.',
    now: LATER,
  });
  assert.equal(edited.ok, true);
  if (!edited.ok) {
    return;
  }
  assert.equal(edited.voiceover.text, 'Edited narration for the CTA.');
  assert.equal(edited.voiceover.updatedAt, LATER);

  const generated = applyStudioVoiceoverGeneration(edited.document, {
    voiceoverId: draft.voiceover.id,
    asset: {
      path: `projects/${SLUG}/assets/voiceover/cta-first.wav`,
      relativePath: 'assets/voiceover/cta-first.wav',
      name: 'cta-first.wav',
    },
    durationInFrames: 45,
    ...mockSettings,
    generatedAt: LATER,
    now: LATER,
  });
  assert.equal(generated.ok, true);
  if (!generated.ok) {
    return;
  }
  const clip = generated.document.clips.find(
    (candidate) => candidate.kind === 'audio' && candidate.refId === 'voaudio_1',
  );
  // Scene 2 starts at frame 150 in the scene clips.
  assert.equal(clip?.startFrame, 150);
  assert.equal(clip?.durationInFrames, 45);
  const audio = generated.document.audio.find((entry) => entry.id === 'voaudio_1');
  assert.equal(audio?.durationInFrames, 45);

  // Multi-scene narration starts at the earliest associated scene in order.
  const multiDraft = createDraft(createDocument(), ['scene-hook', 'scene-cta']);
  assert.equal(multiDraft.ok, true);
  if (!multiDraft.ok) {
    return;
  }
  const multiGenerated = applyStudioVoiceoverGeneration(multiDraft.document, {
    voiceoverId: multiDraft.voiceover.id,
    asset: {
      path: `projects/${SLUG}/assets/voiceover/multi.wav`,
      relativePath: 'assets/voiceover/multi.wav',
      name: 'multi.wav',
    },
    durationInFrames: 400,
    ...mockSettings,
    generatedAt: NOW,
    now: NOW,
  });
  assert.equal(multiGenerated.ok, true);
  if (multiGenerated.ok) {
    const multiClip = multiGenerated.document.clips.find(
      (candidate) => candidate.kind === 'audio' && candidate.refId === 'voaudio_1',
    );
    assert.equal(multiClip?.startFrame, 0);
    // Clip stays inside the 300-frame document.
    assert.equal(multiClip?.durationInFrames, 300);
    assert.deepEqual(multiGenerated.voiceover.sceneIds, ['scene-hook', 'scene-cta']);
    assert.equal(validateStudioDocumentContent(multiGenerated.document).ok, true);
  }

  // Regeneration keeps the same audio/track/clip ids and updates source/duration.
  const regenerated = applyStudioVoiceoverGeneration(generated.document, {
    voiceoverId: draft.voiceover.id,
    asset: {
      path: `projects/${SLUG}/assets/voiceover/cta-second.wav`,
      relativePath: 'assets/voiceover/cta-second.wav',
      name: 'cta-second.wav',
    },
    durationInFrames: 30,
    ...mockSettings,
    generatedAt: LATER,
    now: LATER,
  });
  assert.equal(regenerated.ok, true);
  if (!regenerated.ok) {
    return;
  }
  assert.equal(regenerated.document.audio.filter((entry) => entry.id === 'voaudio_1').length, 1);
  const regeneratedAudio = regenerated.document.audio.find((entry) => entry.id === 'voaudio_1');
  assert.equal(
    regeneratedAudio?.src,
    `projects/${SLUG}/assets/voiceover/cta-second.wav`,
  );
  assert.equal(regeneratedAudio?.durationInFrames, 30);
  assert.equal(validateStudioDocumentContent(regenerated.document).ok, true);

  // Text edits on ready narration keep audio linked until regeneration.
  const readyEdited = updateStudioVoiceoverDraft(
    regenerated.document,
    draft.voiceover.id,
    {text: 'New script ready to regenerate.', now: LATER},
  );
  assert.equal(readyEdited.ok, true);
  if (readyEdited.ok) {
    assert.equal(readyEdited.voiceover.status, 'ready');
    assert.equal(readyEdited.voiceover.audioId, 'voaudio_1');
    assert.equal(validateStudioDocumentContent(readyEdited.document).ok, true);
  }

  // Locked track blocks regeneration and deletion.
  const locked = updateTrackState(regenerated.document, {
    trackId: 'track_vo_1',
    locked: true,
  });
  assert.equal(locked.ok, true);
  if (locked.ok) {
    const lockedRegenerate = applyStudioVoiceoverGeneration(locked.value, {
      voiceoverId: draft.voiceover.id,
      asset: {
        path: `projects/${SLUG}/assets/voiceover/cta-third.wav`,
        relativePath: 'assets/voiceover/cta-third.wav',
        name: 'cta-third.wav',
      },
      durationInFrames: 30,
      ...mockSettings,
      generatedAt: LATER,
      now: LATER,
    });
    assert.equal(lockedRegenerate.ok, false);
    if (!lockedRegenerate.ok) {
      assert.equal(lockedRegenerate.code, 'TRACK_LOCKED');
    }
    const lockedDelete = deleteStudioVoiceover(locked.value, draft.voiceover.id);
    assert.equal(lockedDelete.ok, false);
    if (!lockedDelete.ok) {
      assert.equal(lockedDelete.code, 'TRACK_LOCKED');
    }
    const track = locked.value.tracks.find((entry) => entry.id === 'track_vo_1');
    assert.equal(
      isStudioVoiceoverLocked(locked.value, regenerated.voiceover)?.id,
      track?.id,
    );
  }

  // Deleting narration removes its generated audio, track, clip, and record,
  // while preserving existing music.
  const deleted = deleteStudioVoiceover(regenerated.document, draft.voiceover.id);
  assert.equal(deleted.ok, true);
  if (deleted.ok) {
    assert.equal(deleted.document.voiceovers?.length, 0);
    assert.equal(deleted.document.audio.some((entry) => entry.id === 'voaudio_1'), false);
    assert.equal(deleted.document.tracks.some((track) => track.id === 'track_vo_1'), false);
    assert.equal(
      deleted.document.clips.some((candidate) => candidate.refId === 'voaudio_1'),
      false,
    );
    assert.equal(deleted.document.audio.some((entry) => entry.id === 'audio-music'), true);
    assert.equal(validateStudioDocumentContent(deleted.document).ok, true);
  }

  // Failure status is safe and short; ready narration keeps existing audio.
  const failed = markStudioVoiceoverGenerationFailed(
    draft.document,
    draft.voiceover.id,
    `Provider error ${SECRET}\nline two`,
    LATER,
  );
  assert.equal(failed.ok, true);
  if (failed.ok) {
    assert.equal(failed.voiceover.status, 'failed');
    assert.ok((failed.voiceover.error ?? '').length <= 500);
    assert.equal((failed.voiceover.error ?? '').includes('\n'), false);
    assert.equal(validateStudioDocumentContent(failed.document).ok, true);
  }
  const kept = markStudioVoiceoverGenerationFailed(
    regenerated.document,
    draft.voiceover.id,
    'Failed regeneration.',
    LATER,
  );
  assert.equal(kept.ok, true);
  if (kept.ok) {
    assert.equal(kept.voiceover.status, 'ready');
    assert.equal(kept.document, regenerated.document);
  }
});

test('voiceover timeline operations, undo/redo, autosave, recovery, preview, and editor conversions preserve narration', () => {
  const {draftDocument, document} = createGeneratedDocument();
  const voiceover = document.voiceovers?.[0];
  assert.ok(voiceover !== undefined);
  if (voiceover === undefined) {
    return;
  }
  const preview = resolveStudioPreview(document);
  const voPlacement = preview.audio.find(
    (placement) => placement.audio.id === 'voaudio_1',
  );
  assert.equal(voPlacement?.startFrame, 0);
  assert.equal(voPlacement?.durationInFrames, 60);
  assert.equal(
    preview.audio.some((placement) => placement.audio.id === 'audio-music'),
    true,
  );
  const metadata = calculateStudioRenderMetadata({
    projectSlug: SLUG,
    studioDocument: document,
  });
  assert.equal(metadata.durationInFrames, 300);

  // Timeline move/trim/split operate on generated narration clips.
  const moved = moveClip(document, {
    clipId: 'clip_vo_1',
    startFrame: 120,
  });
  assert.equal(moved.ok, true);
  if (moved.ok) {
    assert.equal(validateStudioDocumentContent(moved.value).ok, true);
    assert.equal(moved.value.voiceovers?.[0]?.id, voiceover.id);
    const movedPlacement = resolveStudioPreview(moved.value).audio.find(
      (placement) => placement.audio.id === 'voaudio_1',
    );
    assert.equal(movedPlacement?.startFrame, 120);
  }
  const trimmed = trimClip(document, {
    clipId: 'clip_vo_1',
    edge: 'end',
    frame: 40,
  });
  assert.equal(trimmed.ok, true);
  if (trimmed.ok) {
    const clip = trimmed.value.clips.find((candidate) => candidate.id === 'clip_vo_1');
    assert.equal(clip?.durationInFrames, 40);
    assert.equal(validateStudioDocumentContent(trimmed.value).ok, true);
  }
  const split = splitClip(document, {
    clipId: 'clip_vo_1',
    atFrame: 20,
    newClipId: 'clip_vo_split',
  });
  assert.equal(split.ok, true);
  if (split.ok) {
    assert.equal(validateStudioDocumentContent(split.value).ok, true);
    assert.equal(split.value.clips.filter((clip) => clip.refId === 'voaudio_1').length, 2);
  }

  // Locked narration track rejects timeline moves.
  const lockedTrack = updateTrackState(document, {
    trackId: 'track_vo_1',
    locked: true,
  });
  assert.equal(lockedTrack.ok, true);
  if (lockedTrack.ok) {
    const blockedMove = moveClip(lockedTrack.value, {
      clipId: 'clip_vo_1',
      startFrame: 30,
    });
    assert.equal(blockedMove.ok, false);
    if (!blockedMove.ok) {
      assert.equal(blockedMove.errors[0]?.code, 'TRACK_LOCKED');
    }
  }

  // Undo / redo snapshot editing and generation.
  let history = recordStudioHistoryEdit(EMPTY_STUDIO_EDITOR_HISTORY, {
    previousContent: draftDocument,
    nextContent: document,
    now: 1,
  });
  assert.equal(history.past.length, 1);
  const undo = undoStudioHistory(history, document);
  assert.ok(undo !== null);
  if (undo !== null) {
    assert.equal(undo.content.voiceovers?.[0]?.status, 'draft');
    assert.equal(undo.content.audio.some((audio) => audio.id === 'voaudio_1'), false);
    history = undo.history;
    const redo = redoStudioHistory(history, undo.content);
    assert.ok(redo !== null);
    if (redo !== null) {
      assert.equal(redo.content.voiceovers?.[0]?.status, 'ready');
      assert.equal(redo.content.voiceovers?.[0]?.audioId, 'voaudio_1');
    }
  }

  // Autosave fingerprint and eligibility are sensitive to voiceover edits.
  assert.notEqual(
    getStudioDocumentSaveFingerprint(draftDocument),
    getStudioDocumentSaveFingerprint(document),
  );
  const draftState = {
    document: {...draftDocument, revision: 1},
    savedRevision: 1,
    savedHash: 'a'.repeat(64),
    selectedSceneId: 'scene-hook',
    dirty: true,
  };
  const eligibility = getStudioAutosaveEligibility({
    state: draftState,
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

  // Editor conversions keep voiceovers intact.
  const persisted: StudioDocument = {...document, revision: 2};
  const content = studioDocumentContentFromDocument(persisted);
  assert.equal(content.voiceovers?.length, 1);
  const state = createStudioEditorState({
    document: persisted,
    revision: 2,
    hash: 'b'.repeat(64),
  });
  const applied = applyStudioEditorDocumentContent(state, content, true);
  assert.equal(applied.document.voiceovers?.[0]?.id, voiceover.id);
  assert.equal(applied.document.voiceovers?.[0]?.audioAssetPath, voiceover.audioAssetPath);

  // Recovery records accept and retain voiceover documents.
  const record = createStudioRecoveryRecord(applied, {}, null, 100);
  assert.equal(isStudioRecoveryRecord(record), true);
  assert.equal(record.documentContent.voiceovers?.[0]?.id, voiceover.id);
});

test('TTS provider detection reports local Windows speech, remote configuration, and clear unavailable states', async () => {
  const voiceProbe = async () => ({
    ok: true as const,
    voices: [
      {name: 'Microsoft Zira Desktop', language: 'en-US'},
      {name: 'Microsoft David Desktop', language: 'en-US'},
    ],
  });
  const available = await detectTtsProviders(
    {},
    {localProbe: voiceProbe},
  );
  const local = available.find((provider) => provider.status.id === TTS_PROVIDER_WINDOWS_SAPI);
  const remote = available.find((provider) => provider.status.id === TTS_PROVIDER_OPENAI_COMPATIBLE);
  assert.equal(local?.status.available, true);
  assert.equal(local?.status.voices.length, 2);
  assert.deepEqual(local?.status.languages, ['en-US']);
  assert.equal(local?.status.capabilities.pitch.supported, false);
  assert.equal(remote?.status.status, 'config-missing');
  assert.equal(remote?.status.available, false);
  assert.equal(remote?.status.apiKeyEnvVar, 'STUDIO_TTS_API_KEY');
  assert.equal(remote?.status.apiKeyPresent, false);

  const emptyProbe = await detectTtsProviders(
    {},
    {localProbe: async () => ({ok: true as const, voices: []})},
  );
  assert.equal(
    emptyProbe.find((provider) => provider.status.id === TTS_PROVIDER_WINDOWS_SAPI)
      ?.status.status,
    'unavailable',
  );

  const disabled = await detectTtsProviders(
    {STUDIO_TTS_DISABLE_LOCAL: '1'},
    {localProbe: voiceProbe},
  );
  assert.equal(
    disabled.find((provider) => provider.status.id === TTS_PROVIDER_WINDOWS_SAPI)
      ?.status.available,
    false,
  );
  const disabledStatus = await getStudioTtsStatus(
    {STUDIO_TTS_DISABLE_LOCAL: '1'},
    {localProbe: voiceProbe},
  );
  assert.deepEqual(disabledStatus.availableProviderIds, []);
  assert.equal(disabledStatus.defaultProviderId, null);
  assert.match(disabledStatus.message, /Narration text can still be edited/i);

  const missingKey = await detectTtsProviders(
    {
      STUDIO_TTS_BASE_URL: 'https://api.example.com/v1',
      STUDIO_TTS_MODEL: 'tts-model',
      STUDIO_TTS_VOICE: 'alloy',
    },
    {localProbe: voiceProbe},
  );
  const missingKeyRemote = missingKey.find(
    (provider) => provider.status.id === TTS_PROVIDER_OPENAI_COMPATIBLE,
  );
  assert.equal(missingKeyRemote?.status.status, 'api-key-missing');
  assert.equal(missingKeyRemote?.status.available, false);
  assert.equal(missingKeyRemote?.status.apiKeyPresent, false);
  assert.equal(missingKeyRemote?.status.message.includes(SECRET), false);

  const configuredRemote = await detectTtsProviders(
    {
      STUDIO_TTS_BASE_URL: 'https://api.example.com/v1',
      STUDIO_TTS_MODEL: 'tts-model',
      STUDIO_TTS_VOICES: 'alloy,nova',
      STUDIO_TTS_LANGUAGES: 'en-US,en-GB',
      STUDIO_TTS_API_KEY: SECRET,
      TOKENROUTER_API_KEY: SECRET,
    },
    {localProbe: voiceProbe},
  );
  const readyRemote = configuredRemote.find(
    (provider) => provider.status.id === TTS_PROVIDER_OPENAI_COMPATIBLE,
  );
  assert.equal(readyRemote?.status.available, true);
  assert.equal(readyRemote?.status.apiKeyPresent, true);
  assert.deepEqual(
    readyRemote?.status.voices.map((voice) => voice.id),
    ['alloy', 'nova'],
  );
  assert.equal(JSON.stringify(readyRemote?.status).includes(SECRET), false);

  // Unsafe remote URLs are rejected as config-invalid without any request.
  for (const badUrl of [
    'http://api.example.com/v1',
    'https://user:pass@api.example.com/v1',
    'https://api.example.com/v1?x=1',
    'https://api.example.com:8443/v1',
    'https://localhost/v1',
    'https://127.0.0.1/v1',
    'https://169.254.169.254/v1',
    'https://10.0.0.5/v1',
  ]) {
    const detected = await detectTtsProviders(
      {
        STUDIO_TTS_BASE_URL: badUrl,
        STUDIO_TTS_MODEL: 'tts-model',
        STUDIO_TTS_VOICE: 'alloy',
        STUDIO_TTS_API_KEY: SECRET,
      },
      {localProbe: voiceProbe},
    );
    const remoteStatus = detected.find(
      (provider) => provider.status.id === TTS_PROVIDER_OPENAI_COMPATIBLE,
    )?.status;
    assert.equal(remoteStatus?.status, 'config-invalid', badUrl);
    assert.equal(remoteStatus?.available, false, badUrl);
    assert.equal(JSON.stringify(remoteStatus).includes(SECRET), false);
  }

  // Text-only DeepSeek/OpenCode settings are never assumed to be TTS providers.
  const textOnlyEnv = await detectTtsProviders(
    {
      TOKENROUTER_API_KEY: SECRET,
      DEEPSEEK_API_KEY: SECRET,
    },
    {localProbe: voiceProbe},
  );
  assert.equal(
    textOnlyEnv.some((provider) => provider.status.id.includes('deepseek')),
    false,
  );
  assert.equal(
    textOnlyEnv.find(
      (provider) => provider.status.id === TTS_PROVIDER_OPENAI_COMPATIBLE,
    )?.status.available,
    false,
  );

  assert.equal(isUnsafeTtsAddress('127.0.0.1'), true);
  assert.equal(isUnsafeTtsAddress('10.1.2.3'), true);
  assert.equal(isUnsafeTtsAddress('172.16.0.1'), true);
  assert.equal(isUnsafeTtsAddress('192.168.1.10'), true);
  assert.equal(isUnsafeTtsAddress('169.254.169.254'), true);
  assert.equal(isUnsafeTtsAddress('::1'), true);
  assert.equal(isUnsafeTtsAddress('::ffff:127.0.0.1'), true);
  assert.equal(isUnsafeTtsAddress('fc00::1'), true);
  assert.equal(isUnsafeTtsAddress('fe80::1'), true);
  assert.equal(isUnsafeTtsAddress('8.8.8.8'), false);
  assert.equal(isUnsafeTtsAddress('2606:4700:4700::1111'), false);
});

test('remote TTS provider enforces SSRF checks, redirects, timeouts, size limits, and secret redaction', async () => {
  const remoteEnv = {
    STUDIO_TTS_BASE_URL: 'https://api.example.com/v1',
    STUDIO_TTS_MODEL: 'tts-model',
    STUDIO_TTS_VOICE: 'alloy',
    STUDIO_TTS_API_KEY: SECRET,
  };
  const wav = createWavBuffer(0.5);
  const publicLookup = async () => [{address: '93.184.216.34', family: 4}];

  const createRemote = async (
    fetchImpl: TtsFetchLike,
    extra: {
      readonly lookup?: () => Promise<readonly {readonly address: string}[]>;
      readonly timeoutMs?: number;
      readonly maxBytes?: number;
    } = {},
  ) => {
    const providers = await detectTtsProviders(remoteEnv, {
      disableLocal: true,
      remoteFetch: fetchImpl,
      remoteLookup: extra.lookup ?? publicLookup,
      ...(extra.timeoutMs !== undefined
        ? {remoteTimeoutMs: extra.timeoutMs}
        : {}),
      ...(extra.maxBytes !== undefined
        ? {remoteMaxResponseBytes: extra.maxBytes}
        : {}),
    });
    const provider = providers.find(
      (candidate) => candidate.status.id === TTS_PROVIDER_OPENAI_COMPATIBLE,
    );
    assert.ok(provider?.synthesize !== null && provider?.synthesize !== undefined);
    return provider as DetectedTtsProvider & {
      synthesize: NonNullable<DetectedTtsProvider['synthesize']>;
    };
  };

  // Happy path request shape and server-side Authorization header.
  const captured: {url: string; init: RequestInit | null} = {
    url: '',
    init: null,
  };
  const okProvider = await createRemote(async (url, init) => {
    captured.url = url;
    captured.init = init;
    return new Response(new Uint8Array(wav), {
      status: 200,
      headers: {'Content-Type': 'audio/wav'},
    });
  });
  const okResult = await okProvider.synthesize({
    text: 'Hello remote.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 5000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(okResult.ok, true);
  assert.equal(captured.url, 'https://api.example.com/v1/audio/speech');
  const capturedHeaders = captured.init?.headers as
    | Record<string, string>
    | undefined;
  assert.equal(capturedHeaders?.Authorization, `Bearer ${SECRET}`);
  assert.equal(captured.init?.redirect, 'manual');
  assert.equal(
    JSON.stringify(okProvider.status).includes(SECRET),
    false,
  );
  if (okResult.ok) {
    assert.equal(okResult.bytes.equals(wav), true);
  }

  // SSRF: DNS resolving to a private/loopback/metadata address is blocked.
  let ssrfFetched = false;
  const ssrfProvider = await createRemote(
    async () => {
      ssrfFetched = true;
      return new Response(new Uint8Array(wav), {status: 200});
    },
    {lookup: async () => [{address: '127.0.0.1'}]},
  );
  const ssrfResult = await ssrfProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(ssrfResult.ok, false);
  if (!ssrfResult.ok) {
    assert.equal(ssrfResult.code, 'TTS_URL_BLOCKED');
  }
  assert.equal(ssrfFetched, false);

  const metadataProvider = await createRemote(
    async () => new Response(new Uint8Array(wav), {status: 200}),
    {lookup: async () => [{address: '169.254.169.254'}]},
  );
  const metadataResult = await metadataProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(metadataResult.ok, false);
  if (!metadataResult.ok) {
    assert.equal(metadataResult.code, 'TTS_URL_BLOCKED');
  }

  // Redirects are rejected.
  const redirectProvider = await createRemote(async () =>
    new Response(null, {status: 302, headers: {Location: 'https://evil.example/'}}),
  );
  const redirectResult = await redirectProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(redirectResult.ok, false);
  if (!redirectResult.ok) {
    assert.equal(redirectResult.code, 'TTS_URL_BLOCKED');
  }

  // Timeouts abort and return a safe code/message.
  const timeoutProvider = await createRemote(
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
  const timeoutResult = await timeoutProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 25,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(timeoutResult.ok, false);
  if (!timeoutResult.ok) {
    assert.equal(timeoutResult.code, 'TTS_TIMEOUT');
  }

  // Oversized and non-audio responses are rejected.
  const hugeProvider = await createRemote(
    async () =>
      new Response(new Uint8Array(wav), {
        status: 200,
        headers: {'Content-Type': 'audio/wav', 'Content-Length': '999999999'},
      }),
  );
  const hugeResult = await hugeProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(hugeResult.ok, false);
  if (!hugeResult.ok) {
    assert.equal(hugeResult.code, 'TTS_RESPONSE_TOO_LARGE');
  }

  const htmlProvider = await createRemote(
    async () =>
      new Response('<html>nope</html>', {
        status: 200,
        headers: {'Content-Type': 'text/html'},
      }),
  );
  const htmlResult = await htmlProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(htmlResult.ok, false);
  if (!htmlResult.ok) {
    assert.equal(htmlResult.code, 'TTS_INVALID_AUDIO');
  }

  const invalidBytesProvider = await createRemote(
    async () =>
      new Response('not audio bytes', {
        status: 200,
        headers: {'Content-Type': 'audio/wav'},
      }),
  );
  const invalidBytesResult = await invalidBytesProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(invalidBytesResult.ok, false);
  if (!invalidBytesResult.ok) {
    assert.equal(invalidBytesResult.code, 'TTS_INVALID_AUDIO');
  }

  // Provider error bodies and thrown errors never leak secrets or raw text.
  const errorBodyProvider = await createRemote(
    async () =>
      new Response(`Failure with ${SECRET}`, {
        status: 500,
        headers: {'Content-Type': 'text/plain'},
      }),
  );
  const errorBodyResult = await errorBodyProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(errorBodyResult.ok, false);
  if (!errorBodyResult.ok) {
    assert.equal(errorBodyResult.code, 'TTS_PROVIDER_ERROR');
    assert.equal(errorBodyResult.message.includes(SECRET), false);
    assert.match(errorBodyResult.message, /HTTP 500/);
  }

  const throwingProvider = await createRemote(async () => {
    throw new Error(`network failure ${SECRET}`);
  });
  const throwingResult = await throwingProvider.synthesize({
    text: 'Hello.',
    voiceId: 'alloy',
    language: 'en-US',
    speed: 1,
    pitch: 0,
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(throwingResult.ok, false);
  if (!throwingResult.ok) {
    assert.equal(throwingResult.code, 'TTS_NETWORK_ERROR');
    assert.equal(throwingResult.message.includes(SECRET), false);
  }
});

test('generateStudioVoiceover stores unique safe audio assets, validates audio, and prevents duplicates', async (t) => {
  const tempRoot = createTempRoot(t);
  writeValidProject(tempRoot);
  const wav = createWavBuffer(1);
  const mock = createReadyMockProvider(wav);

  // Invalid audio from a provider is rejected by ffprobe validation.
  const invalidAudio = await generateStudioVoiceover(
    tempRoot,
    {STUDIO_TTS_API_KEY: SECRET},
    DEMO_SLUG,
    validGenerateInput(),
    {
      providers: [
        createMockProvider(async () => ({
          ok: true,
          bytes: Buffer.from('definitely not audio'),
          format: 'wav',
        })),
      ],
    },
  );
  assert.equal(invalidAudio.ok, false);
  if (!invalidAudio.ok) {
    assert.equal(invalidAudio.code, 'TTS_INVALID_AUDIO');
  }
  assert.equal(
    existsSync(
      path.join(tempRoot, 'public', 'projects', DEMO_SLUG, 'assets', 'voiceover'),
    ),
    false,
  );

  // Missing/unavailable provider reports a clear unavailable status.
  const unavailable = await generateStudioVoiceover(
    tempRoot,
    {STUDIO_TTS_API_KEY: SECRET},
    DEMO_SLUG,
    validGenerateInput(),
    {
      providers: [
        createMockProvider(async () => ({ok: true, bytes: wav, format: 'wav'}), mockStatus({
          available: false,
          status: 'api-key-missing',
          message: `Missing API key ${SECRET}`,
        })),
      ],
    },
  );
  assert.equal(unavailable.ok, false);
  if (!unavailable.ok) {
    assert.equal(unavailable.code, 'TTS_PROVIDER_API_KEY_MISSING');
    assert.equal(unavailable.message.includes(SECRET), false);
  }

  // Request validation failures.
  for (const [input, expectedCode] of [
    [{...validGenerateInput(), extra: true}, 'INVALID_REQUEST'],
    [validGenerateInput({text: '   '}), 'INVALID_REQUEST'],
    [validGenerateInput({provider: 'unknown'}), 'TTS_PROVIDER_UNKNOWN'],
    [validGenerateInput({voiceId: 'other-voice'}), 'TTS_VOICE_UNAVAILABLE'],
    [validGenerateInput({language: 'fr-FR'}), 'TTS_LANGUAGE_UNSUPPORTED'],
    [validGenerateInput({text: 'x'.repeat(5001)}), 'INVALID_REQUEST'],
  ] as const) {
    const result = await generateStudioVoiceover(
      tempRoot,
      {},
      DEMO_SLUG,
      input,
      {providers: [mock]},
    );
    assert.equal(result.ok, false, String(expectedCode));
    if (!result.ok) {
      assert.equal(result.code, expectedCode);
    }
  }

  // Provider without pitch support rejects non-zero pitch.
  const noPitchProvider = createMockProvider(
    async () => ({ok: true, bytes: wav, format: 'wav'}),
    mockStatus({
      capabilities: {
        speed: {min: 0.5, max: 2, default: 1},
        pitch: {supported: false, min: 0, max: 0, default: 0},
        formats: ['wav'],
        maxTextLength: 5000,
      },
    }),
  );
  const pitchResult = await generateStudioVoiceover(
    tempRoot,
    {},
    DEMO_SLUG,
    validGenerateInput({pitch: 2}),
    {providers: [noPitchProvider]},
  );
  assert.equal(pitchResult.ok, false);
  if (!pitchResult.ok) {
    assert.equal(pitchResult.code, 'TTS_SETTINGS_UNSUPPORTED');
  }

  // Missing project is reported safely.
  const missingProject = await generateStudioVoiceover(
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

  // Successful generation returns safe local asset and unique files.
  const first = await generateStudioVoiceover(
    tempRoot,
    {STUDIO_TTS_API_KEY: SECRET},
    DEMO_SLUG,
    validGenerateInput(),
    {providers: [mock]},
  );
  assert.equal(first.ok, true);
  if (!first.ok) {
    return;
  }
  assert.equal(first.voiceoverId, 'vo_1');
  assert.equal(first.durationSeconds, 1);
  assert.equal(first.durationInFrames, 30);
  assert.equal(first.format, 'wav');
  assert.match(
    first.asset.path,
    /^projects\/demo-explainer\/assets\/voiceover\/[A-Za-z0-9][A-Za-z0-9._-]*\.wav$/,
  );
  const firstFilePath = path.join(tempRoot, 'public', first.asset.path);
  assert.equal(existsSync(firstFilePath), true);
  assert.equal(readFileSync(firstFilePath).equals(wav), true);
  assert.equal(probeStudioAudioFile(firstFilePath).ok, true);

  const second = await generateStudioVoiceover(
    tempRoot,
    {},
    DEMO_SLUG,
    validGenerateInput({voiceoverId: 'vo_2'}),
    {providers: [mock]},
  );
  assert.equal(second.ok, true);
  if (!second.ok) {
    return;
  }
  assert.notEqual(second.asset.path, first.asset.path);
  assert.equal(readFileSync(firstFilePath).equals(wav), true);
  const listed = listStudioProjectAudioAssets(tempRoot, DEMO_SLUG);
  assert.ok(listed !== null);
  assert.equal(listed?.assets.some((asset) => asset.path === first.asset.path), true);
  assert.equal(listed?.assets.some((asset) => asset.path === second.asset.path), true);
  const read = readStudioProjectMediaAsset(
    tempRoot,
    DEMO_SLUG,
    first.asset.relativePath.split('/'),
  );
  assert.equal(read.ok, true);
  if (read.ok) {
    assert.equal(read.contentType, 'audio/wav');
    assert.equal(read.bytes.equals(wav), true);
  }

  // Client request cannot override timeout or response limits.
  const extraField = await generateStudioVoiceover(
    tempRoot,
    {},
    DEMO_SLUG,
    {...validGenerateInput(), timeoutMs: 1},
    {providers: [mock]},
  );
  assert.equal(extraField.ok, false);

  // Duplicate in-flight generation for the same voiceover id is prevented.
  let release: (() => void) | undefined;
  let signalStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  const deferred = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const slowMock = createMockProvider(async () => {
    calls += 1;
    signalStarted?.();
    await deferred;
    return {ok: true, bytes: wav, format: 'wav'};
  });
  const pending = generateStudioVoiceover(
    tempRoot,
    {},
    DEMO_SLUG,
    validGenerateInput({voiceoverId: 'vo_duplicate'}),
    {
      providers: [slowMock],
      probeAudio: () => ({ok: true, durationSeconds: 1, codec: 'pcm_s16le'}),
    },
  );
  await started;
  const duplicate = await generateStudioVoiceover(
    tempRoot,
    {},
    DEMO_SLUG,
    validGenerateInput({voiceoverId: 'vo_duplicate'}),
    {
      providers: [slowMock],
      probeAudio: () => ({ok: true, durationSeconds: 1, codec: 'pcm_s16le'}),
    },
  );
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) {
    assert.equal(duplicate.code, 'TTS_GENERATION_IN_PROGRESS');
  }
  assert.equal(calls, 1);
  release?.();
  const settled = await pending;
  assert.equal(settled.ok, true);

  // Timeout wrapper returns TTS_TIMEOUT for never-resolving providers.
  const hangingMock = createMockProvider(
    async () => new Promise<TtsSynthesisResult>(() => undefined),
  );
  const timedOut = await generateStudioVoiceover(
    tempRoot,
    {},
    DEMO_SLUG,
    validGenerateInput({voiceoverId: 'vo_timeout'}),
    {providers: [hangingMock], timeoutMs: 25},
  );
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) {
    assert.equal(timedOut.code, 'TTS_TIMEOUT');
  }

  // Thrown provider errors containing secrets are redacted.
  const throwingMock = createMockProvider(async () => {
    throw new Error(`provider exploded with ${SECRET}`);
  });
  const thrown = await generateStudioVoiceover(
    tempRoot,
    {STUDIO_TTS_API_KEY: SECRET},
    DEMO_SLUG,
    validGenerateInput({voiceoverId: 'vo_throw'}),
    {providers: [throwingMock]},
  );
  assert.equal(thrown.ok, false);
  if (!thrown.ok) {
    assert.equal(thrown.code, 'TTS_PROVIDER_FAILED');
    assert.equal(thrown.message.includes(SECRET), false);
  }

  // Asset store refuses invalid content/locations and never overwrites.
  const badExtension = storeStudioGeneratedAudioAsset(tempRoot, DEMO_SLUG, {
    baseName: 'voiceover',
    extension: 'exe',
    bytes: wav,
  });
  assert.equal(badExtension.ok, false);
  const badBytes = storeStudioGeneratedAudioAsset(tempRoot, DEMO_SLUG, {
    baseName: 'voiceover',
    extension: 'wav',
    bytes: Buffer.from('not wav'),
  });
  assert.equal(badBytes.ok, false);
  const traversalSlug = storeStudioGeneratedAudioAsset(tempRoot, '../escape', {
    baseName: 'voiceover',
    extension: 'wav',
    bytes: wav,
  });
  assert.equal(traversalSlug.ok, false);

  // A symlinked/junction voiceover directory is rejected safely.
  const outsideDir = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-voiceover-outside-'),
  );
  t.after(() => rmSync(outsideDir, {recursive: true, force: true}));
  const linkAssetsDir = path.join(
    tempRoot,
    'public',
    'projects',
    DEMO_SLUG,
    'assets',
  );
  const linkDir = path.join(linkAssetsDir, 'voiceover');
  rmSync(linkDir, {recursive: true, force: true});
  mkdirSync(linkAssetsDir, {recursive: true});
  try {
    symlinkSync(outsideDir, linkDir, 'junction');
    const unsafe = storeStudioGeneratedAudioAsset(tempRoot, DEMO_SLUG, {
      baseName: 'voiceover',
      extension: 'wav',
      bytes: wav,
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

test('voiceover editor panel is wired into the Studio editor and client API', () => {
  const editorSource = readFileSync(
    path.join(repoRoot, 'studio', 'client', 'components', 'StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /StudioVoiceoverEditor/);
  assert.match(editorSource, /editor-voiceover-panel/);
  assert.match(editorSource, /onAudioAssetsChanged/);
  const voiceoverSource = readFileSync(
    path.join(repoRoot, 'studio', 'client', 'components', 'StudioVoiceoverEditor.tsx'),
    'utf8',
  );
  assert.match(voiceoverSource, /fetchTtsStatus/);
  assert.match(voiceoverSource, /generateStudioVoiceoverAudio/);
  assert.match(voiceoverSource, /Regenerate/);
  assert.match(voiceoverSource, /Delete narration/);
  const apiSource = readFileSync(
    path.join(repoRoot, 'studio', 'client', 'api.ts'),
    'utf8',
  );
  assert.match(apiSource, /\/api\/tts\/status/);
  assert.match(apiSource, /\/voiceovers\/generate/);
});

test('Studio server exposes TTS status and voiceover generation routes with mock providers', async (t) => {
  const tempRoot = createTempRoot(t);
  writeValidProject(tempRoot);
  const wav = createWavBuffer(0.5);
  const mock = createReadyMockProvider(wav);
  const server = await startStudioServer({
    rootDir: tempRoot,
    env: {STUDIO_TTS_API_KEY: SECRET},
    port: 0,
    ttsProviders: async () => [mock],
    onError: () => undefined,
  });
  t.after(async () => {
    await server.close();
  });

  const statusResponse = await request(server, '/api/tts/status');
  assert.equal(statusResponse.status, 200);
  const statusBody = JSON.parse(statusResponse.body.toString('utf8')) as {
    availableProviderIds: string[];
    providers: Array<{id: string; apiKeyPresent: boolean}>;
  };
  assert.deepEqual(statusBody.availableProviderIds, ['mock']);
  assert.equal(statusResponse.body.toString('utf8').includes(SECRET), false);

  const payload = JSON.stringify(validGenerateInput());
  const generatedResponse = await request(
    server,
    `/api/projects/${DEMO_SLUG}/voiceovers/generate`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: payload,
    },
  );
  assert.equal(generatedResponse.status, 200);
  const generated = JSON.parse(
    generatedResponse.body.toString('utf8'),
  ) as StudioVoiceoverGenerateResponse;
  assert.equal(generated.ok, true);
  if (!generated.ok) {
    return;
  }
  assert.match(generated.asset.path, /^projects\/demo-explainer\/assets\/voiceover\//);

  const assetsResponse = await request(
    server,
    `/api/projects/${DEMO_SLUG}/audio-assets`,
  );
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
  assert.match(String(mediaResponse.headers['content-type']), /^audio\/wav/);
  assert.equal(mediaResponse.body.equals(wav), true);

  const invalidBodyResponse = await request(
    server,
    `/api/projects/${DEMO_SLUG}/voiceovers/generate`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: '{not json',
    },
  );
  assert.equal(invalidBodyResponse.status, 400);

  const unexpectedFieldResponse = await request(
    server,
    `/api/projects/${DEMO_SLUG}/voiceovers/generate`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: JSON.stringify({...validGenerateInput(), timeoutMs: 5}),
    },
  );
  assert.equal(unexpectedFieldResponse.status, 200);
  const unexpectedBody = JSON.parse(
    unexpectedFieldResponse.body.toString('utf8'),
  ) as StudioVoiceoverGenerateResponse;
  assert.equal(unexpectedBody.ok, false);
  if (!unexpectedBody.ok) {
    assert.equal(unexpectedBody.code, 'INVALID_REQUEST');
  }

  const nonJsonResponse = await request(
    server,
    `/api/projects/${DEMO_SLUG}/voiceovers/generate`,
    {
      method: 'POST',
      headers: {'Content-Type': 'text/plain'},
      body: payload,
    },
  );
  assert.equal(nonJsonResponse.status, 415);
});
