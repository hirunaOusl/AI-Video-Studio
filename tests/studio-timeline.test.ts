import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {StudioDocumentContent} from '../studio/shared/studio-document';
import {
  moveClip,
  removeClip,
  reorderClip,
  snapFrame,
  splitClip,
  trimClip,
  updateTrackState,
  validateStudioDocumentContent,
  type TimelineError,
  type TimelineResult,
} from '../studio/shared/studio-timeline';

const createDocument = (): StudioDocumentContent => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: 'studio-intro',
  durationInFrames: 420,
  scenes: [
    {
      id: 'scene-hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 180,
      props: {headline: 'Hook'},
    },
    {
      id: 'scene-problem',
      component: 'text',
      title: 'Problem',
      durationInFrames: 180,
      props: {heading: 'Problem'},
    },
    {
      id: 'scene-cta',
      component: 'cta',
      slot: 'cta',
      title: 'Call to Action',
      durationInFrames: 120,
      props: {headline: 'CTA'},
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
      id: 'clip-hook',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-hook',
      startFrame: 0,
      durationInFrames: 150,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-problem',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-problem',
      startFrame: 180,
      durationInFrames: 120,
      sourceStartFrame: 30,
    },
    {
      id: 'clip-cta',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-cta',
      startFrame: 330,
      durationInFrames: 90,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-overlay',
      trackId: 'track-overlay',
      kind: 'overlay',
      refId: 'overlay-title',
      startFrame: 0,
      durationInFrames: 60,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-audio',
      trackId: 'track-audio',
      kind: 'audio',
      refId: 'audio-bed',
      startFrame: 0,
      durationInFrames: 420,
      sourceStartFrame: 0,
    },
  ],
  overlays: [
    {
      id: 'overlay-title',
      kind: 'text',
      durationInFrames: 120,
      text: 'Overlay title',
      position: {x: 0.1, y: 0.1, width: 0.5, height: 0.1},
      opacity: 0.8,
      style: {color: '#FFFFFF', fontSize: 48, align: 'left'},
    },
    {
      id: 'overlay-image',
      kind: 'image',
      durationInFrames: 120,
      src: 'projects/studio-intro/hero.png',
      alt: 'Hero',
      position: {x: 0.2, y: 0.2, width: 0.4, height: 0.4},
    },
    {
      id: 'overlay-shape',
      kind: 'shape',
      durationInFrames: 60,
      shape: 'rectangle',
      color: '#000000',
      position: {x: 0, y: 0, width: 1, height: 1},
    },
  ],
  transitions: [
    {
      id: 'trans-hook-in',
      clipId: 'clip-hook',
      edge: 'in',
      kind: 'fade',
      durationInFrames: 12,
    },
    {
      id: 'trans-hook-out',
      clipId: 'clip-hook',
      edge: 'out',
      kind: 'fade',
      durationInFrames: 15,
    },
    {
      id: 'trans-problem-out',
      clipId: 'clip-problem',
      edge: 'out',
      kind: 'fade',
      durationInFrames: 20,
    },
  ],
  audio: [
    {
      id: 'audio-bed',
      src: 'projects/studio-intro/audio/bed.mp3',
      durationInFrames: 420,
      title: 'Bed',
      volume: 0.5,
      fadeInFrames: 15,
      fadeOutFrames: 30,
      loop: false,
    },
  ],
});

type MutableDocument = {
  schemaVersion: StudioDocumentContent['schemaVersion'];
  kind: StudioDocumentContent['kind'];
  projectSlug: string;
  durationInFrames: number;
  scenes: Array<StudioDocumentContent['scenes'][number]>;
  tracks: Array<StudioDocumentContent['tracks'][number]>;
  clips: Array<StudioDocumentContent['clips'][number]>;
  overlays: Array<StudioDocumentContent['overlays'][number]>;
  transitions: Array<StudioDocumentContent['transitions'][number]>;
  audio: Array<StudioDocumentContent['audio'][number]>;
};

const cloneDocument = (): MutableDocument => {
  return structuredClone(createDocument()) as unknown as MutableDocument;
};

const expectOk = <T>(result: TimelineResult<T>): T => {
  if (!result.ok) {
    throw new Error(
      `Expected success, received: ${result.errors
        .map((error) => `${error.code}: ${error.message}`)
        .join('; ')}`,
    );
  }
  return result.value;
};

const expectFailure = <T>(
  result: TimelineResult<T>,
): readonly TimelineError[] => {
  if (result.ok) {
    throw new Error('Expected failure but received success.');
  }
  return result.errors;
};

const expectErrorCode = <T>(
  result: TimelineResult<T>,
  code: TimelineError['code'],
): TimelineError => {
  const errors = expectFailure(result);
  const found = errors.find((error) => error.code === code);
  if (found === undefined) {
    throw new Error(
      `Expected error code "${code}", received: ${errors
        .map((error) => error.code)
        .join(', ')}`,
    );
  }
  return found;
};

const assertUnchanged = (
  document: StudioDocumentContent,
  snapshot: StudioDocumentContent,
): void => {
  assert.deepEqual(document, snapshot);
};

const getClip = (
  document: StudioDocumentContent,
  clipId: string,
): StudioDocumentContent['clips'][number] => {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (clip === undefined) {
    throw new Error(`Missing clip ${clipId}`);
  }
  return clip;
};

test('validateStudioDocumentContent accepts valid documents and rejects semantic violations', () => {
  const document = createDocument();
  assert.deepEqual(validateStudioDocumentContent(document), {
    ok: true,
    value: true,
  });

  const duplicateClip = cloneDocument();
  duplicateClip.clips[1] = {
    ...(duplicateClip.clips[1] as StudioDocumentContent['clips'][number]),
    id: 'clip-hook',
  };
  expectErrorCode(
    validateStudioDocumentContent(duplicateClip),
    'DUPLICATE_CLIP_ID',
  );

  const missingTrack = cloneDocument();
  missingTrack.clips[0] = {
    ...(missingTrack.clips[0] as StudioDocumentContent['clips'][number]),
    trackId: 'missing-track',
  };
  expectErrorCode(
    validateStudioDocumentContent(missingTrack),
    'TRACK_NOT_FOUND',
  );

  const wrongTrackKind = cloneDocument();
  wrongTrackKind.clips[0] = {
    ...(wrongTrackKind.clips[0] as StudioDocumentContent['clips'][number]),
    trackId: 'track-overlay',
  };
  expectErrorCode(
    validateStudioDocumentContent(wrongTrackKind),
    'TRACK_KIND_MISMATCH',
  );

  const missingReference = cloneDocument();
  missingReference.clips[0] = {
    ...(missingReference.clips[0] as StudioDocumentContent['clips'][number]),
    refId: 'missing-scene',
  };
  expectErrorCode(
    validateStudioDocumentContent(missingReference),
    'INVALID_REFERENCE',
  );

  const clipOutOfBounds = cloneDocument();
  clipOutOfBounds.clips[2] = {
    ...(clipOutOfBounds.clips[2] as StudioDocumentContent['clips'][number]),
    startFrame: 360,
  };
  expectErrorCode(
    validateStudioDocumentContent(clipOutOfBounds),
    'CLIP_OUT_OF_BOUNDS',
  );

  const sourceOutOfBounds = cloneDocument();
  sourceOutOfBounds.clips[1] = {
    ...(sourceOutOfBounds.clips[1] as StudioDocumentContent['clips'][number]),
    sourceStartFrame: 90,
  };
  expectErrorCode(
    validateStudioDocumentContent(sourceOutOfBounds),
    'SOURCE_OUT_OF_BOUNDS',
  );

  const overlapping = cloneDocument();
  overlapping.clips[1] = {
    ...(overlapping.clips[1] as StudioDocumentContent['clips'][number]),
    startFrame: 140,
  };
  expectErrorCode(
    validateStudioDocumentContent(overlapping),
    'CLIP_OVERLAP',
  );

  const invalidTransition = cloneDocument();
  invalidTransition.transitions[1] = {
    ...(invalidTransition.transitions[1] as StudioDocumentContent['transitions'][number]),
    durationInFrames: 200,
  };
  const transitionError = expectErrorCode(
    validateStudioDocumentContent(invalidTransition),
    'INVALID_TRANSITION',
  );
  assert.equal(transitionError.transitionId, 'trans-hook-out');
  assert.equal(transitionError.clipId, 'clip-hook');
  assert.equal(transitionError.edge, 'out');
  assert.equal(
    transitionError.reason,
    'TRANSITION_DURATION_EXCEEDS_CLIP',
  );

  const invalidAudioFade = cloneDocument();
  invalidAudioFade.audio[0] = {
    ...(invalidAudioFade.audio[0] as StudioDocumentContent['audio'][number]),
    fadeInFrames: 500,
  };
  expectErrorCode(
    validateStudioDocumentContent(invalidAudioFade),
    'INVALID_AUDIO',
  );

  const invalidOverlayPosition = cloneDocument();
  const overlay = invalidOverlayPosition.overlays[0];
  if (overlay === undefined) {
    throw new Error('Missing overlay');
  }
  invalidOverlayPosition.overlays[0] = {
    ...overlay,
    position: {...overlay.position, x: 0.9, width: 0.5},
  };
  expectErrorCode(
    validateStudioDocumentContent(invalidOverlayPosition),
    'INVALID_OVERLAY',
  );
});

test('validateStudioDocumentContent rejects cross-project overlay and audio asset paths', () => {
  const sameProject = cloneDocument();
  const sameProjectImage = sameProject.overlays[1];
  if (sameProjectImage?.kind !== 'image') {
    throw new Error('Expected image overlay fixture.');
  }
  sameProject.overlays[1] = {
    ...sameProjectImage,
    src: 'projects/studio-intro/backgrounds/hero.webp',
  };
  sameProject.audio[0] = {
    ...(sameProject.audio[0] as StudioDocumentContent['audio'][number]),
    src: 'projects/studio-intro/music/bed.wav',
  };
  assert.deepEqual(validateStudioDocumentContent(sameProject), {
    ok: true,
    value: true,
  });

  const crossProjectImage = cloneDocument();
  const crossProjectImageOverlay = crossProjectImage.overlays[1];
  if (crossProjectImageOverlay?.kind !== 'image') {
    throw new Error('Expected image overlay fixture.');
  }
  crossProjectImage.overlays[1] = {
    ...crossProjectImageOverlay,
    src: 'projects/other-project/hero.png',
  };
  const imageError = expectErrorCode(
    validateStudioDocumentContent(crossProjectImage),
    'INVALID_OVERLAY',
  );
  assert.equal(imageError.path, 'overlays[1].src');

  const crossProjectAudio = cloneDocument();
  crossProjectAudio.audio[0] = {
    ...(crossProjectAudio.audio[0] as StudioDocumentContent['audio'][number]),
    src: 'projects/other-project/audio/bed.mp3',
  };
  const audioError = expectErrorCode(
    validateStudioDocumentContent(crossProjectAudio),
    'INVALID_AUDIO',
  );
  assert.equal(audioError.path, 'audio[0].src');
});

test('validateStudioDocumentContent rejects invalid root fields and duplicate IDs', () => {
  const document = createDocument();
  const snapshot = structuredClone(document);

  assert.equal(
    validateStudioDocumentContent({
      ...document,
      durationInFrames: 0,
    }).ok,
    false,
  );
  assert.equal(
    validateStudioDocumentContent({
      ...document,
      projectSlug: 'Studio Intro',
    }).ok,
    false,
  );
  assert.equal(
    validateStudioDocumentContent({
      ...document,
      schemaVersion: 2 as 1,
    }).ok,
    false,
  );
  assert.equal(
    validateStudioDocumentContent({
      ...document,
      scenes: [],
    }).ok,
    false,
  );
  assert.equal(
    validateStudioDocumentContent({
      ...document,
      tracks: [],
    }).ok,
    false,
  );

  const duplicateTrackOrder = cloneDocument();
  duplicateTrackOrder.tracks[1] = {
    ...(duplicateTrackOrder.tracks[1] as StudioDocumentContent['tracks'][number]),
    order: 0,
  };
  expectErrorCode(
    validateStudioDocumentContent(duplicateTrackOrder),
    'DUPLICATE_TRACK_ORDER',
  );

  const duplicateScene = cloneDocument();
  duplicateScene.scenes[1] = {
    ...(duplicateScene.scenes[1] as StudioDocumentContent['scenes'][number]),
    id: 'scene-hook',
  };
  expectErrorCode(
    validateStudioDocumentContent(duplicateScene),
    'DUPLICATE_ID',
  );

  assertUnchanged(document, snapshot);
});

test('snapFrame snaps to timeline boundaries, clip edges, grids, and respects threshold/scope', () => {
  const document = createDocument();

  const clipEndSnap = expectOk(
    snapFrame(document, {
      frame: 147,
      edge: 'start',
      durationInFrames: 120,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 5,
    }),
  );
  assert.equal(clipEndSnap.frame, 150);
  assert.equal(clipEndSnap.boundaryFrame, 150);
  assert.equal(clipEndSnap.snapped, true);
  assert.deepEqual(clipEndSnap.target, {
    kind: 'clip-end',
    clipId: 'clip-hook',
    frame: 150,
  });

  const clipStartSnap = expectOk(
    snapFrame(document, {
      frame: 212,
      edge: 'end',
      durationInFrames: 120,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 5,
    }),
  );
  assert.equal(clipStartSnap.frame, 210);
  assert.equal(clipStartSnap.boundaryFrame, 330);
  assert.deepEqual(clipStartSnap.target, {
    kind: 'clip-start',
    clipId: 'clip-cta',
    frame: 330,
  });

  const gridSnap = expectOk(
    snapFrame(document, {
      frame: 62,
      edge: 'start',
      durationInFrames: 60,
      clipId: 'clip-overlay',
      trackId: 'track-overlay',
      thresholdInFrames: 3,
      gridInFrames: 30,
    }),
  );
  assert.equal(gridSnap.frame, 60);
  assert.equal(gridSnap.boundaryFrame, 60);
  assert.deepEqual(gridSnap.target, {kind: 'grid', frame: 60});

  const exactTimelineStart = expectOk(
    snapFrame(document, {
      frame: 0,
      edge: 'start',
      durationInFrames: 60,
      clipId: 'clip-overlay',
      trackId: 'track-overlay',
      thresholdInFrames: 0,
    }),
  );
  assert.equal(exactTimelineStart.frame, 0);
  assert.equal(exactTimelineStart.boundaryFrame, 0);
  assert.deepEqual(exactTimelineStart.target, {
    kind: 'timeline-start',
    frame: 0,
  });

  const noSnap = expectOk(
    snapFrame(document, {
      frame: 200,
      edge: 'start',
      durationInFrames: 60,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 5,
    }),
  );
  assert.equal(noSnap.frame, 200);
  assert.equal(noSnap.boundaryFrame, 200);
  assert.equal(noSnap.snapped, false);
  assert.equal(noSnap.target, null);

  const trackScope = expectOk(
    snapFrame(document, {
      frame: 62,
      edge: 'start',
      durationInFrames: 60,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 5,
      scope: 'track',
    }),
  );
  assert.equal(trackScope.frame, 62);
  assert.equal(trackScope.boundaryFrame, 62);
  assert.equal(trackScope.snapped, false);

  const allScope = expectOk(
    snapFrame(document, {
      frame: 62,
      edge: 'start',
      durationInFrames: 60,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 5,
      scope: 'all',
    }),
  );
  assert.equal(allScope.frame, 60);
  assert.equal(allScope.boundaryFrame, 60);
  assert.deepEqual(allScope.target, {
    kind: 'clip-end',
    clipId: 'clip-overlay',
    frame: 60,
  });

  const clipBoundaryBeatsGrid = expectOk(
    snapFrame(document, {
      frame: 150,
      edge: 'start',
      durationInFrames: 60,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 0,
      gridInFrames: 30,
    }),
  );
  assert.equal(clipBoundaryBeatsGrid.frame, 150);
  assert.equal(clipBoundaryBeatsGrid.boundaryFrame, 150);
  assert.deepEqual(clipBoundaryBeatsGrid.target, {
    kind: 'clip-end',
    clipId: 'clip-hook',
    frame: 150,
  });

  expectErrorCode(
    snapFrame(document, {
      frame: 1.5,
      edge: 'start',
      durationInFrames: 60,
      thresholdInFrames: 5,
    }),
    'INVALID_SNAP',
  );
  expectErrorCode(
    snapFrame(document, {
      frame: 10,
      edge: 'start',
      durationInFrames: 60,
      thresholdInFrames: 5,
      gridInFrames: 0,
    }),
    'INVALID_SNAP',
  );
  expectErrorCode(
    snapFrame(document, {
      frame: 10,
      edge: 'start',
      durationInFrames: 60,
      clipId: 'missing-clip',
      thresholdInFrames: 5,
    }),
    'CLIP_NOT_FOUND',
  );
});

test('snapFrame treats input frame as clip start for edge end and validates result bounds', () => {
  const document = createDocument();

  const noSnapEnd = expectOk(
    snapFrame(document, {
      frame: 200,
      edge: 'end',
      durationInFrames: 60,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 0,
    }),
  );
  assert.equal(noSnapEnd.frame, 200);
  assert.equal(noSnapEnd.boundaryFrame, 260);
  assert.equal(noSnapEnd.snapped, false);
  assert.equal(noSnapEnd.target, null);

  const snappedEnd = expectOk(
    snapFrame(document, {
      frame: 212,
      edge: 'end',
      durationInFrames: 120,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 5,
    }),
  );
  assert.equal(snappedEnd.frame, 210);
  assert.equal(snappedEnd.boundaryFrame, 330);
  assert.equal(snappedEnd.snapped, true);
  assert.deepEqual(snappedEnd.target, {
    kind: 'clip-start',
    clipId: 'clip-cta',
    frame: 330,
  });

  expectErrorCode(
    snapFrame(document, {
      frame: 400,
      edge: 'end',
      durationInFrames: 60,
      clipId: 'clip-problem',
      trackId: 'track-video',
      thresholdInFrames: 0,
    }),
    'INVALID_SNAP',
  );
});

test('snapFrame requires track context for track scope and resolves clipId track', () => {
  const document = createDocument();

  expectErrorCode(
    snapFrame(document, {
      frame: 62,
      edge: 'start',
      durationInFrames: 60,
      thresholdInFrames: 5,
    }),
    'INVALID_SNAP',
  );

  const trackContext = expectOk(
    snapFrame(document, {
      frame: 62,
      edge: 'start',
      durationInFrames: 60,
      trackId: 'track-video',
      thresholdInFrames: 5,
      scope: 'track',
    }),
  );
  assert.equal(trackContext.frame, 62);
  assert.equal(trackContext.boundaryFrame, 62);
  assert.equal(trackContext.snapped, false);

  const clipContext = expectOk(
    snapFrame(document, {
      frame: 147,
      edge: 'start',
      durationInFrames: 60,
      clipId: 'clip-problem',
      thresholdInFrames: 5,
      scope: 'track',
    }),
  );
  assert.equal(clipContext.frame, 150);
  assert.equal(clipContext.boundaryFrame, 150);
  assert.deepEqual(clipContext.target, {
    kind: 'clip-end',
    clipId: 'clip-hook',
    frame: 150,
  });

  const allScope = expectOk(
    snapFrame(document, {
      frame: 62,
      edge: 'start',
      durationInFrames: 60,
      thresholdInFrames: 5,
      scope: 'all',
    }),
  );
  assert.equal(allScope.frame, 60);
  assert.equal(allScope.boundaryFrame, 60);
  assert.deepEqual(allScope.target, {
    kind: 'clip-end',
    clipId: 'clip-overlay',
    frame: 60,
  });
});

test('moveClip moves one clip without ripple and enforces track, bounds, overlap, and snap rules', () => {
  const document = createDocument();
  const snapshot = structuredClone(document);

  const moved = expectOk(
    moveClip(document, {
      clipId: 'clip-cta',
      startFrame: 300,
    }),
  );
  assert.notEqual(moved, document);
  assert.equal(getClip(moved, 'clip-cta').startFrame, 300);
  assert.equal(getClip(moved, 'clip-hook').startFrame, 0);
  assert.equal(getClip(moved, 'clip-problem').startFrame, 180);
  assert.deepEqual(moved.transitions, document.transitions);
  assert.equal(validateStudioDocumentContent(moved).ok, true);
  assertUnchanged(document, snapshot);

  const snappedMove = expectOk(
    moveClip(document, {
      clipId: 'clip-cta',
      startFrame: 303,
      snap: {thresholdInFrames: 5},
    }),
  );
  assert.equal(getClip(snappedMove, 'clip-cta').startFrame, 300);

  expectErrorCode(
    moveClip(document, {clipId: 'clip-cta', startFrame: 340}),
    'CLIP_OUT_OF_BOUNDS',
  );
  expectErrorCode(
    moveClip(document, {clipId: 'clip-problem', startFrame: 100}),
    'CLIP_OVERLAP',
  );
  expectErrorCode(
    moveClip(document, {clipId: 'missing-clip', startFrame: 0}),
    'CLIP_NOT_FOUND',
  );
  expectErrorCode(
    moveClip(document, {
      clipId: 'clip-hook',
      trackId: 'track-overlay',
      startFrame: 0,
    }),
    'TRACK_KIND_MISMATCH',
  );
  expectErrorCode(
    moveClip(document, {
      clipId: 'clip-hook',
      trackId: 'missing-track',
      startFrame: 0,
    }),
    'TRACK_NOT_FOUND',
  );
  expectErrorCode(
    moveClip(document, {clipId: 'clip-hook', startFrame: -1}),
    'INVALID_FRAME',
  );

  const locked = cloneDocument();
  locked.tracks[0] = {
    ...(locked.tracks[0] as StudioDocumentContent['tracks'][number]),
    locked: true,
  };
  expectErrorCode(
    moveClip(locked, {clipId: 'clip-cta', startFrame: 300}),
    'TRACK_LOCKED',
  );
  assertUnchanged(document, snapshot);
});

test('trimClip trims inward/outward, preserves source offsets, and enforces bounds and overlap', () => {
  const document = createDocument();
  const snapshot = structuredClone(document);

  const trimmedStart = expectOk(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'start',
      frame: 210,
    }),
  );
  const startClip = getClip(trimmedStart, 'clip-problem');
  assert.equal(startClip.startFrame, 210);
  assert.equal(startClip.durationInFrames, 90);
  assert.equal(startClip.sourceStartFrame, 60);
  assert.equal(getClip(trimmedStart, 'clip-hook').startFrame, 0);
  assert.equal(getClip(trimmedStart, 'clip-cta').startFrame, 330);
  assert.deepEqual(trimmedStart.transitions, document.transitions);
  assert.equal(validateStudioDocumentContent(trimmedStart).ok, true);

  const trimmedEnd = expectOk(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'end',
      frame: 270,
    }),
  );
  const endClip = getClip(trimmedEnd, 'clip-problem');
  assert.equal(endClip.startFrame, 180);
  assert.equal(endClip.durationInFrames, 90);
  assert.equal(endClip.sourceStartFrame, 30);

  const extendedStart = expectOk(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'start',
      frame: 150,
    }),
  );
  const extendedStartClip = getClip(extendedStart, 'clip-problem');
  assert.equal(extendedStartClip.startFrame, 150);
  assert.equal(extendedStartClip.durationInFrames, 150);
  assert.equal(extendedStartClip.sourceStartFrame, 0);

  const snappedEnd = expectOk(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'end',
      frame: 328,
      snap: {thresholdInFrames: 5},
    }),
  );
  assert.equal(
    getClip(snappedEnd, 'clip-problem').startFrame +
      getClip(snappedEnd, 'clip-problem').durationInFrames,
    330,
  );

  expectErrorCode(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'start',
      frame: 300,
    }),
    'INVALID_TRIM',
  );
  expectErrorCode(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'end',
      frame: 180,
    }),
    'INVALID_TRIM',
  );
  expectErrorCode(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'end',
      frame: 430,
    }),
    'CLIP_OUT_OF_BOUNDS',
  );
  expectErrorCode(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'end',
      frame: 360,
    }),
    'SOURCE_OUT_OF_BOUNDS',
  );
  const overlapTrim = cloneDocument();
  overlapTrim.scenes[0] = {
    ...(overlapTrim.scenes[0] as StudioDocumentContent['scenes'][number]),
    durationInFrames: 240,
  };
  expectErrorCode(
    trimClip(overlapTrim, {
      clipId: 'clip-hook',
      edge: 'end',
      frame: 190,
    }),
    'CLIP_OVERLAP',
  );
  expectErrorCode(
    trimClip(document, {
      clipId: 'clip-problem',
      edge: 'end',
      frame: 1.5,
    }),
    'INVALID_FRAME',
  );

  const locked = cloneDocument();
  locked.tracks[0] = {
    ...(locked.tracks[0] as StudioDocumentContent['tracks'][number]),
    locked: true,
  };
  expectErrorCode(
    trimClip(locked, {clipId: 'clip-problem', edge: 'end', frame: 270}),
    'TRACK_LOCKED',
  );
  assertUnchanged(document, snapshot);
});

test('trimClip never silently shortens or removes an invalidated transition', () => {
  const document = createDocument();
  const snapshot = structuredClone(document);

  const result = trimClip(document, {
    clipId: 'clip-hook',
    edge: 'end',
    frame: 13,
  });
  const error = expectErrorCode(result, 'TRANSITION_INVALIDATED_BY_EDIT');
  assert.equal(error.transitionId, 'trans-hook-out');
  assert.equal(error.clipId, 'clip-hook');
  assert.equal(error.edge, 'out');
  assert.equal(error.reason, 'TRANSITION_DURATION_EXCEEDS_CLIP');
  assertUnchanged(document, snapshot);
  assert.equal(document.transitions.length, snapshot.transitions.length);
});

test('splitClip splits at a frame, preserves source ranges, and remaps transitions deterministically', () => {
  const document = createDocument();
  const snapshot = structuredClone(document);

  const split = expectOk(
    splitClip(document, {
      clipId: 'clip-problem',
      atFrame: 240,
      newClipId: 'clip-problem-right',
    }),
  );
  const left = getClip(split, 'clip-problem');
  const right = getClip(split, 'clip-problem-right');
  assert.equal(left.startFrame, 180);
  assert.equal(left.durationInFrames, 60);
  assert.equal(left.sourceStartFrame, 30);
  assert.equal(right.startFrame, 240);
  assert.equal(right.durationInFrames, 60);
  assert.equal(right.sourceStartFrame, 90);
  assert.equal(right.refId, 'scene-problem');
  assert.equal(right.trackId, 'track-video');
  assert.equal(right.kind, 'scene');
  assert.equal(split.clips.filter((clip) => clip.id === 'clip-problem').length, 1);
  assert.equal(split.clips.filter((clip) => clip.id === 'clip-problem-right').length, 1);
  assert.deepEqual(
    split.transitions.map((transition) => ({
      id: transition.id,
      clipId: transition.clipId,
      edge: transition.edge,
      duration: transition.durationInFrames,
    })),
    [
      {id: 'trans-hook-in', clipId: 'clip-hook', edge: 'in', duration: 12},
      {id: 'trans-hook-out', clipId: 'clip-hook', edge: 'out', duration: 15},
      {
        id: 'trans-problem-out',
        clipId: 'clip-problem-right',
        edge: 'out',
        duration: 20,
      },
    ],
  );
  assert.equal(validateStudioDocumentContent(split).ok, true);
  assertUnchanged(document, snapshot);

  const splitHook = expectOk(
    splitClip(document, {
      clipId: 'clip-hook',
      atFrame: 75,
      newClipId: 'clip-hook-right',
    }),
  );
  assert.deepEqual(
    splitHook.transitions.map((transition) => ({
      id: transition.id,
      clipId: transition.clipId,
      edge: transition.edge,
    })),
    [
      {id: 'trans-hook-in', clipId: 'clip-hook', edge: 'in'},
      {id: 'trans-hook-out', clipId: 'clip-hook-right', edge: 'out'},
      {id: 'trans-problem-out', clipId: 'clip-problem', edge: 'out'},
    ],
  );

  expectErrorCode(
    splitClip(document, {
      clipId: 'clip-problem',
      atFrame: 180,
      newClipId: 'clip-problem-left',
    }),
    'INVALID_SPLIT',
  );
  expectErrorCode(
    splitClip(document, {
      clipId: 'clip-problem',
      atFrame: 300,
      newClipId: 'clip-problem-right',
    }),
    'INVALID_SPLIT',
  );
  expectErrorCode(
    splitClip(document, {
      clipId: 'clip-problem',
      atFrame: 240,
      newClipId: 'clip-hook',
    }),
    'DUPLICATE_CLIP_ID',
  );
  expectErrorCode(
    splitClip(document, {
      clipId: 'clip-problem',
      atFrame: 240,
      newClipId: '1bad',
    }),
    'INVALID_ID',
  );
  expectErrorCode(
    splitClip(document, {
      clipId: 'clip-problem',
      atFrame: 1.5,
      newClipId: 'clip-problem-right',
    }),
    'INVALID_FRAME',
  );

  const invalidLeftTransition = splitClip(document, {
    clipId: 'clip-hook',
    atFrame: 10,
    newClipId: 'clip-hook-right',
  });
  const leftError = expectErrorCode(
    invalidLeftTransition,
    'TRANSITION_INVALIDATED_BY_EDIT',
  );
  assert.equal(leftError.transitionId, 'trans-hook-in');
  assert.equal(leftError.clipId, 'clip-hook');
  assert.equal(leftError.edge, 'in');
  assert.equal(leftError.reason, 'TRANSITION_DURATION_EXCEEDS_CLIP');

  const invalidRightTransition = splitClip(document, {
    clipId: 'clip-hook',
    atFrame: 140,
    newClipId: 'clip-hook-right',
  });
  const rightError = expectErrorCode(
    invalidRightTransition,
    'TRANSITION_INVALIDATED_BY_EDIT',
  );
  assert.equal(rightError.transitionId, 'trans-hook-out');
  assert.equal(rightError.clipId, 'clip-hook-right');
  assert.equal(rightError.edge, 'out');
  assert.equal(rightError.reason, 'TRANSITION_DURATION_EXCEEDS_CLIP');
  assertUnchanged(document, snapshot);
});

test('reorderClip repacks only the affected track end-to-end, removes its gaps, and preserves other tracks and transitions', () => {
  const document = createDocument();
  const snapshot = structuredClone(document);

  const reordered = expectOk(
    reorderClip(document, {
      trackId: 'track-video',
      clipId: 'clip-cta',
      toIndex: 0,
    }),
  );
  const videoClips = reordered.clips
    .filter((clip) => clip.trackId === 'track-video')
    .sort((a, b) => a.startFrame - b.startFrame);
  assert.deepEqual(
    videoClips.map((clip) => ({
      id: clip.id,
      startFrame: clip.startFrame,
      durationInFrames: clip.durationInFrames,
    })),
    [
      {id: 'clip-cta', startFrame: 0, durationInFrames: 90},
      {id: 'clip-hook', startFrame: 90, durationInFrames: 150},
      {id: 'clip-problem', startFrame: 240, durationInFrames: 120},
    ],
  );
  assert.deepEqual(
    reordered.clips
      .filter((clip) => clip.trackId !== 'track-video')
      .map((clip) => ({...clip})),
    document.clips
      .filter((clip) => clip.trackId !== 'track-video')
      .map((clip) => ({...clip})),
  );
  assert.deepEqual(reordered.transitions, document.transitions);
  assert.deepEqual(
    reordered.clips
      .filter((clip) => clip.trackId === 'track-video')
      .map((clip) => clip.id),
    ['clip-cta', 'clip-hook', 'clip-problem'],
  );
  assert.equal(validateStudioDocumentContent(reordered).ok, true);
  assertUnchanged(document, snapshot);

  const reorderedLast = expectOk(
    reorderClip(document, {
      trackId: 'track-video',
      clipId: 'clip-hook',
      toIndex: 2,
    }),
  );
  assert.deepEqual(
    reorderedLast.clips
      .filter((clip) => clip.trackId === 'track-video')
      .sort((a, b) => a.startFrame - b.startFrame)
      .map((clip) => ({
        id: clip.id,
        startFrame: clip.startFrame,
        durationInFrames: clip.durationInFrames,
      })),
    [
      {id: 'clip-problem', startFrame: 0, durationInFrames: 120},
      {id: 'clip-cta', startFrame: 120, durationInFrames: 90},
      {id: 'clip-hook', startFrame: 210, durationInFrames: 150},
    ],
  );
  assert.deepEqual(reorderedLast.transitions, document.transitions);

  const noOp = expectOk(
    reorderClip(document, {
      trackId: 'track-video',
      clipId: 'clip-problem',
      toIndex: 1,
    }),
  );
  assert.deepEqual(noOp, document);
  assert.notEqual(noOp, document);
  assertUnchanged(document, snapshot);

  expectErrorCode(
    reorderClip(document, {
      trackId: 'track-video',
      clipId: 'clip-hook',
      toIndex: -1,
    }),
    'INVALID_REORDER',
  );
  expectErrorCode(
    reorderClip(document, {
      trackId: 'track-video',
      clipId: 'clip-hook',
      toIndex: 3,
    }),
    'INVALID_REORDER',
  );
  expectErrorCode(
    reorderClip(document, {
      trackId: 'track-overlay',
      clipId: 'clip-hook',
      toIndex: 0,
    }),
    'INVALID_REORDER',
  );
  expectErrorCode(
    reorderClip(document, {
      trackId: 'missing-track',
      clipId: 'clip-hook',
      toIndex: 0,
    }),
    'TRACK_NOT_FOUND',
  );
  expectErrorCode(
    reorderClip(document, {
      trackId: 'track-video',
      clipId: 'missing-clip',
      toIndex: 0,
    }),
    'CLIP_NOT_FOUND',
  );

  const locked = cloneDocument();
  locked.tracks[0] = {
    ...(locked.tracks[0] as StudioDocumentContent['tracks'][number]),
    locked: true,
  };
  expectErrorCode(
    reorderClip(locked, {
      trackId: 'track-video',
      clipId: 'clip-cta',
      toIndex: 0,
    }),
    'TRACK_LOCKED',
  );
  assertUnchanged(document, snapshot);
});

test('reorderClip keeps a repacked track exactly within the timeline boundary', () => {
  const document = cloneDocument();
  document.durationInFrames = 360;
  document.clips[0] = {
    ...(document.clips[0] as StudioDocumentContent['clips'][number]),
    startFrame: 0,
    durationInFrames: 150,
  };
  document.clips[1] = {
    ...(document.clips[1] as StudioDocumentContent['clips'][number]),
    startFrame: 150,
    durationInFrames: 120,
  };
  document.clips[2] = {
    ...(document.clips[2] as StudioDocumentContent['clips'][number]),
    startFrame: 270,
    durationInFrames: 90,
  };
  document.clips[4] = {
    ...(document.clips[4] as StudioDocumentContent['clips'][number]),
    durationInFrames: 360,
  };
  document.audio[0] = {
    ...(document.audio[0] as StudioDocumentContent['audio'][number]),
    durationInFrames: 360,
    fadeOutFrames: 30,
  };
  assert.equal(validateStudioDocumentContent(document).ok, true);
  const snapshot = structuredClone(document);

  const reordered = expectOk(
    reorderClip(document, {
      trackId: 'track-video',
      clipId: 'clip-cta',
      toIndex: 0,
    }),
  );
  const videoClips = reordered.clips
    .filter((clip) => clip.trackId === 'track-video')
    .sort((a, b) => a.startFrame - b.startFrame);
  assert.equal(
    (videoClips[2]?.startFrame ?? 0) +
      (videoClips[2]?.durationInFrames ?? 0),
    360,
  );
  assert.equal(validateStudioDocumentContent(reordered).ok, true);
  assertUnchanged(document, snapshot);
});

test('removeClip removes clips and transitions while respecting locked tracks', () => {
  const document = createDocument();
  const snapshot = structuredClone(document);
  const withTransition: StudioDocumentContent = {
    ...document,
    transitions: [
      {
        id: 'transition-hook',
        clipId: 'clip-hook',
        edge: 'out',
        kind: 'fade',
        durationInFrames: 12,
      },
    ],
  };
  const removed = expectOk(
    removeClip(withTransition, {clipId: 'clip-hook'}),
  );
  assert.equal(
    removed.clips.some((clip) => clip.id === 'clip-hook'),
    false,
  );
  assert.equal(removed.transitions.length, 0);
  assert.equal(validateStudioDocumentContent(removed).ok, true);
  assertUnchanged(document, snapshot);

  const locked = expectOk(
    updateTrackState(document, {trackId: 'track-video', locked: true}),
  );
  const failure = removeClip(locked, {clipId: 'clip-hook'});
  assert.equal(failure.ok, false);
  if (!failure.ok) {
    assert.equal(failure.errors[0]?.code, 'TRACK_LOCKED');
  }
});

test('updateTrackState toggles lock, visibility, mute, and name immutably', () => {
  const document = createDocument();
  const snapshot = structuredClone(document);
  const updated = expectOk(
    updateTrackState(document, {
      trackId: 'track-overlay',
      locked: true,
      hidden: true,
      name: 'Hidden overlays',
    }),
  );
  const track = updated.tracks.find((entry) => entry.id === 'track-overlay');
  assert.equal(track?.locked, true);
  assert.equal(track?.hidden, true);
  assert.equal(track?.name, 'Hidden overlays');
  assert.equal(validateStudioDocumentContent(updated).ok, true);
  assertUnchanged(document, snapshot);

  const emptyUpdate = updateTrackState(document, {trackId: 'track-video'});
  assert.equal(emptyUpdate.ok, false);
  const missingTrack = updateTrackState(document, {
    trackId: 'missing',
    locked: true,
  });
  assert.equal(missingTrack.ok, false);
});
