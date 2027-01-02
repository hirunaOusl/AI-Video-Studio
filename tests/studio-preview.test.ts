import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {StudioDocumentContent} from '../studio/shared/studio-document';
import {resolveStudioPreview} from '../studio/shared/studio-preview';

const createDocument = (): StudioDocumentContent => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: 'preview-fixture',
  durationInFrames: 300,
  scenes: [
    {
      id: 'scene-a',
      component: 'hook',
      slot: 'hook',
      title: 'A',
      durationInFrames: 120,
      props: {eyebrow: 'A', headline: 'A', support: 'A'},
    },
    {
      id: 'scene-b',
      component: 'title',
      slot: 'solution',
      title: 'B',
      durationInFrames: 180,
      props: {title: 'B'},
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
      id: 'clip-b',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-b',
      startFrame: 120,
      durationInFrames: 120,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-a',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-a',
      startFrame: 0,
      durationInFrames: 120,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-overlay',
      trackId: 'track-overlay',
      kind: 'overlay',
      refId: 'overlay-1',
      startFrame: 30,
      durationInFrames: 45,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-audio',
      trackId: 'track-audio',
      kind: 'audio',
      refId: 'audio-1',
      startFrame: 10,
      durationInFrames: 90,
      sourceStartFrame: 0,
    },
  ],
  overlays: [
    {
      id: 'overlay-1',
      kind: 'text',
      durationInFrames: 60,
      position: {x: 0.1, y: 0.1, width: 0.4, height: 0.1},
      text: 'Hello',
    },
    {
      id: 'overlay-2',
      kind: 'shape',
      durationInFrames: 30,
      position: {x: 0.5, y: 0.5, width: 0.2, height: 0.2},
      shape: 'ellipse',
    },
  ],
  transitions: [],
  audio: [
    {
      id: 'audio-1',
      src: 'projects/preview-fixture/audio.mp3',
      durationInFrames: 120,
      title: 'Bed',
      volume: 0.8,
    },
  ],
});

test('resolveStudioPreview resolves scene clips in timeline order and falls back to scene order', () => {
  const document = createDocument();
  const preview = resolveStudioPreview(document);
  assert.deepEqual(
    preview.scenes.map((entry) => ({
      key: entry.key,
      sceneId: entry.scene.id,
      startFrame: entry.startFrame,
      durationInFrames: entry.durationInFrames,
    })),
    [
      {key: 'clip-a', sceneId: 'scene-a', startFrame: 0, durationInFrames: 120},
      {key: 'clip-b', sceneId: 'scene-b', startFrame: 120, durationInFrames: 120},
    ],
  );

  const withoutClips: StudioDocumentContent = {
    ...document,
    clips: [],
    overlays: [],
    audio: [],
    durationInFrames: 300,
  };
  const fallback = resolveStudioPreview(withoutClips);
  assert.deepEqual(
    fallback.scenes.map((entry) => [
      entry.scene.id,
      entry.startFrame,
      entry.durationInFrames,
    ]),
    [
      ['scene-a', 0, 120],
      ['scene-b', 120, 180],
    ],
  );
  assert.equal(fallback.durationInFrames, 300);
});

test('resolveStudioPreview resolves overlay/audio timing and omits hidden or muted tracks', () => {
  const document = createDocument();
  const preview = resolveStudioPreview(document);
  assert.deepEqual(
    preview.overlays.map((entry) => [
      entry.key,
      entry.overlay.id,
      entry.startFrame,
      entry.durationInFrames,
    ]),
    [
      ['clip-overlay', 'overlay-1', 30, 45],
      ['overlay:overlay-2', 'overlay-2', 0, 30],
    ],
  );
  assert.deepEqual(
    preview.audio.map((entry) => [
      entry.key,
      entry.audio.id,
      entry.startFrame,
      entry.durationInFrames,
    ]),
    [['clip-audio', 'audio-1', 10, 90]],
  );

    const hidden = resolveStudioPreview({
      ...document,
      overlays: document.overlays.slice(0, 1),
      tracks: document.tracks.map((track) =>
        track.id === 'track-video'
          ? {...track, hidden: true}
          : track.id === 'track-overlay'
            ? {...track, hidden: true}
            : {...track, muted: true},
      ),
    });
  assert.deepEqual(hidden.scenes, []);
  assert.deepEqual(hidden.overlays, []);
  assert.deepEqual(hidden.audio, []);
});
