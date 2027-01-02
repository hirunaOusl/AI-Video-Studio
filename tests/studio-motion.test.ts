import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import type {StudioDocumentContent} from '../studio/shared/studio-document';
import {
  applyStudioEasing,
  getStudioEdgeFadeOpacity,
  getStudioSceneAnimationTransform,
  getStudioTransitionFrameState,
  getStudioTransitionProgress,
  normalizeStudioSceneAnimation,
  resolveStudioMotionPlan,
  resolveStudioTransitionKind,
  STUDIO_ANIMATION_DIRECTIONS,
  STUDIO_ANIMATION_EASINGS,
  STUDIO_ANIMATION_EFFECTS,
  STUDIO_TRANSITION_KINDS,
  validateStudioSceneAnimation,
} from '../studio/shared/studio-motion';
import {
  removeClip,
  removeClipTransition,
  setClipTransition,
  splitClip,
  validateStudioDocumentContent,
} from '../studio/shared/studio-timeline';
import {
  getStudioEditorValidationIssues,
  updateStudioEditorScene,
  createStudioEditorState,
  studioDocumentContentFromDocument,
} from '../studio/client/studio-editor';
import {
  EMPTY_STUDIO_EDITOR_HISTORY,
  recordStudioHistoryEdit,
  redoStudioHistory,
  undoStudioHistory,
} from '../studio/client/studio-history';
import {
  getStudioDocumentSaveFingerprint,
  getStudioAutosaveEligibility,
} from '../studio/client/studio-autosave';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const createDocument = (): StudioDocumentContent => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: 'motion-fixture',
  durationInFrames: 360,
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
      durationInFrames: 120,
      props: {title: 'B'},
    },
    {
      id: 'scene-c',
      component: 'cta',
      slot: 'cta',
      title: 'C',
      durationInFrames: 120,
      props: {eyebrow: 'C', headline: 'C', support: 'C', action: 'Act'},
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
      id: 'clip-a',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-a',
      startFrame: 0,
      durationInFrames: 120,
      sourceStartFrame: 0,
    },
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
      id: 'clip-c',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-c',
      startFrame: 240,
      durationInFrames: 120,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-overlay',
      trackId: 'track-overlay',
      kind: 'overlay',
      refId: 'overlay-1',
      startFrame: 0,
      durationInFrames: 60,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-audio',
      trackId: 'track-audio',
      kind: 'audio',
      refId: 'audio-1',
      startFrame: 0,
      durationInFrames: 360,
      sourceStartFrame: 0,
    },
  ],
  overlays: [
    {
      id: 'overlay-1',
      kind: 'text',
      durationInFrames: 60,
      position: {x: 0.1, y: 0.1, width: 0.4, height: 0.1},
      text: 'Overlay',
    },
  ],
  transitions: [],
  audio: [
    {
      id: 'audio-1',
      src: 'projects/motion-fixture/audio/bed.mp3',
      durationInFrames: 360,
      title: 'Bed',
    },
  ],
});

test('motion constants stay aligned with the Studio schema enums', () => {
  const schema = JSON.parse(
    readFileSync(path.join(repoRoot, 'contracts', 'studio.schema.json'), 'utf8'),
  ) as {
    definitions: Record<
      string,
      {
        readonly enum?: readonly string[];
        readonly properties?: Record<string, {readonly enum?: readonly string[]}>;
      }
    >;
  };
  assert.deepEqual(
    schema.definitions.animationEffect?.enum,
    [...STUDIO_ANIMATION_EFFECTS],
  );
  assert.deepEqual(
    schema.definitions.animationDirection?.enum,
    [...STUDIO_ANIMATION_DIRECTIONS],
  );
  assert.deepEqual(
    schema.definitions.animationEasing?.enum,
    [...STUDIO_ANIMATION_EASINGS],
  );
  const transitionKinds = [
    'fade',
    'crossfade',
    'fade-black',
    'slide',
    'wipe',
    'cut',
    'none',
  ];
  for (const kind of transitionKinds) {
    assert.ok(
      schema.definitions.studioTransition?.properties?.kind?.enum?.includes(
        kind,
      ),
      kind,
    );
  }
  for (const kind of STUDIO_TRANSITION_KINDS) {
    assert.ok(
      schema.definitions.studioTransition?.properties?.kind?.enum?.includes(
        kind,
      ),
      kind,
    );
  }
});

test('scene animation validation accepts supported settings and rejects invalid timing and values', () => {
  assert.deepEqual(
    validateStudioSceneAnimation(
      {
        entrance: 'fade',
        exit: 'slide',
        durationInFrames: 12,
        easing: 'ease-out',
        direction: 'left',
        delayInFrames: 6,
      },
      60,
    ),
    [],
  );
  assert.deepEqual(validateStudioSceneAnimation(undefined, 60), []);

  const invalidCases: Array<{
    readonly label: string;
    readonly animation: unknown;
    readonly max: number;
  }> = [
    {label: 'not object', animation: 'fade', max: 60},
    {label: 'unknown field', animation: {entrance: 'fade', extra: true}, max: 60},
    {label: 'bad entrance', animation: {entrance: 'spin'}, max: 60},
    {label: 'bad exit', animation: {exit: 'spin'}, max: 60},
    {label: 'bad easing', animation: {easing: 'bounce'}, max: 60},
    {label: 'bad direction', animation: {direction: 'diagonal'}, max: 60},
    {label: 'zero duration', animation: {durationInFrames: 0}, max: 60},
    {label: 'fractional duration', animation: {durationInFrames: 2.5}, max: 60},
    {label: 'duration exceeds scene', animation: {durationInFrames: 61}, max: 60},
    {label: 'negative delay', animation: {delayInFrames: -1}, max: 60},
    {label: 'delay plus duration exceeds', animation: {entrance: 'fade', durationInFrames: 40, delayInFrames: 30}, max: 60},
    {
      label: 'prototype field',
      animation: JSON.parse('{"__proto__":{"polluted":true},"entrance":"fade"}') as unknown,
      max: 60,
    },
  ];
  for (const candidate of invalidCases) {
    const issues = validateStudioSceneAnimation(
      candidate.animation,
      candidate.max,
    );
    assert.ok(issues.length > 0, candidate.label);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  }
});

test('scene timeline validation enforces animation duration against scene and trimmed clips', () => {
  const document = createDocument();
  const valid = structuredClone(document) as unknown as Record<string, unknown>;
  const scenes = valid.scenes as Array<Record<string, unknown>>;
  scenes[0] = {
    ...(scenes[0] ?? {}),
    animation: {
      entrance: 'slide',
      exit: 'fade',
      durationInFrames: 20,
      easing: 'ease-in-out',
      direction: 'up',
      delayInFrames: 5,
    },
  };
  assert.equal(
    validateStudioDocumentContent(valid as unknown as StudioDocumentContent).ok,
    true,
  );
  const invalid = structuredClone(valid);
  const invalidScenes = invalid.scenes as Array<Record<string, unknown>>;
  invalidScenes[0] = {
    ...(invalidScenes[0] ?? {}),
    animation: {entrance: 'fade', durationInFrames: 121, easing: 'linear'},
  };
  const result = validateStudioDocumentContent(
    invalid as unknown as StudioDocumentContent,
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.errors.some(
        (error) =>
          error.code === 'INVALID_ANIMATION' &&
          error.message.includes('available scene/clip duration'),
      ),
    );
  }

  // A trimmed clip shorter than the scene rejects an animation that no longer fits.
  const trimmed: StudioDocumentContent = {
    ...document,
    clips: document.clips.map((clip) =>
      clip.id === 'clip-a' ? {...clip, durationInFrames: 10} : clip,
    ),
    scenes: document.scenes.map((scene) =>
      scene.id === 'scene-a'
        ? {...scene, animation: {entrance: 'fade', durationInFrames: 20}}
        : scene,
    ),
  };
  const trimmedResult = validateStudioDocumentContent(trimmed);
  assert.equal(trimmedResult.ok, false);
  if (!trimmedResult.ok) {
    assert.ok(
      trimmedResult.errors.some((error) => error.code === 'INVALID_ANIMATION'),
    );
  }
});

test('animation frame calculations are deterministic, clamped, and activate only when configured', () => {
  const fade = normalizeStudioSceneAnimation(
    {entrance: 'fade', exit: 'fade', durationInFrames: 10, easing: 'linear'},
    60,
  );
  assert.ok(fade);
  if (fade === null) {
    return;
  }
  assert.equal(getStudioSceneAnimationTransform(fade, 0, 60).opacity, 0);
  assert.equal(getStudioSceneAnimationTransform(fade, 5, 60).opacity, 0.5);
  assert.equal(getStudioSceneAnimationTransform(fade, 10, 60).opacity, 1);
  assert.equal(getStudioSceneAnimationTransform(fade, 59, 60).opacity, 0);

  const delayed = normalizeStudioSceneAnimation(
    {entrance: 'fade', durationInFrames: 10, easing: 'linear', delayInFrames: 5},
    60,
  );
  assert.ok(delayed);
  if (delayed === null) {
    return;
  }
  assert.equal(getStudioSceneAnimationTransform(delayed, 4, 60).opacity, 0);
  assert.equal(getStudioSceneAnimationTransform(delayed, 10, 60).opacity, 0.5);

  const slide = normalizeStudioSceneAnimation(
    {
      entrance: 'slide',
      exit: 'slide',
      durationInFrames: 10,
      easing: 'linear',
      direction: 'left',
    },
    60,
  );
  assert.ok(slide);
  if (slide === null) {
    return;
  }
  const slideStart = getStudioSceneAnimationTransform(slide, 0, 60);
  assert.equal(slideStart.translateXPercent, 100);
  const slideMid = getStudioSceneAnimationTransform(slide, 5, 60);
  assert.equal(slideMid.translateXPercent, 50);
  const slideEnd = getStudioSceneAnimationTransform(slide, 59, 60);
  assert.equal(slideEnd.translateXPercent, -100);

  const scale = normalizeStudioSceneAnimation(
    {entrance: 'scale', exit: 'scale', durationInFrames: 10, easing: 'linear'},
    60,
  );
  assert.ok(scale);
  if (scale !== null) {
    assert.ok(getStudioSceneAnimationTransform(scale, 0, 60).scale < 1);
    assert.equal(getStudioSceneAnimationTransform(scale, 10, 60).scale, 1);
    assert.ok(getStudioSceneAnimationTransform(scale, 59, 60).scale < 1);
  }

  assert.equal(normalizeStudioSceneAnimation(undefined, 60), null);
  assert.equal(applyStudioEasing('linear', 0.5), 0.5);
  assert.equal(applyStudioEasing('ease-in', 0.5), 0.125);
  assert.equal(applyStudioEasing('ease-out', 0.5), 0.875);
  assert.equal(applyStudioEasing('ease-in-out', 0.5), 0.5);
  assert.equal(applyStudioEasing('ease-out', -1), 0);
  assert.equal(applyStudioEasing('ease-out', 2), 1);
});

test('transition resolution requires adjacent scene clips and rejects gaps, conflicts, and invalid targets', () => {
  const document = createDocument();
  const withCrossfade = setClipTransition(document, {
    clipId: 'clip-a',
    edge: 'out',
    kind: 'crossfade',
    durationInFrames: 12,
    direction: 'left',
    easing: 'ease-in-out',
  });
  assert.equal(withCrossfade.ok, true);
  if (!withCrossfade.ok) {
    return;
  }
  assert.equal(withCrossfade.value.transitions.length, 1);
  assert.equal(validateStudioDocumentContent(withCrossfade.value).ok, true);
  const plan = resolveStudioMotionPlan(withCrossfade.value);
  assert.equal(plan.transitions.length, 1);
  assert.deepEqual(
    {
      kind: plan.transitions[0]?.kind,
      leading: plan.transitions[0]?.leadingClipId,
      trailing: plan.transitions[0]?.trailingClipId,
      boundary: plan.transitions[0]?.boundaryFrame,
      duration: plan.transitions[0]?.durationInFrames,
    },
    {
      kind: 'crossfade',
      leading: 'clip-a',
      trailing: 'clip-b',
      boundary: 120,
      duration: 12,
    },
  );

  // Incoming edge anchor resolves the same boundary from the other side.
  const incoming = setClipTransition(document, {
    clipId: 'clip-b',
    edge: 'in',
    kind: 'slide',
    durationInFrames: 10,
    direction: 'right',
  });
  assert.equal(incoming.ok, true);
  if (incoming.ok) {
    const incomingPlan = resolveStudioMotionPlan(incoming.value);
    assert.equal(incomingPlan.transitions[0]?.leadingClipId, 'clip-a');
    assert.equal(incomingPlan.transitions[0]?.trailingClipId, 'clip-b');
    assert.equal(incomingPlan.transitions[0]?.boundaryFrame, 120);
  }

  const gapDocument: StudioDocumentContent = {
    ...document,
    clips: document.clips
      .filter((clip) => clip.id !== 'clip-c')
      .map((clip) =>
        clip.id === 'clip-b' ? {...clip, startFrame: 130} : clip,
      ),
  };
  assert.equal(validateStudioDocumentContent(gapDocument).ok, true);
  const gapResult = setClipTransition(gapDocument, {
    clipId: 'clip-a',
    edge: 'out',
    kind: 'wipe',
    durationInFrames: 12,
  });
  assert.equal(gapResult.ok, false);
  if (!gapResult.ok) {
    assert.ok(
      gapResult.errors.some((error) => error.reason === 'TRANSITION_NOT_ADJACENT'),
    );
  }

  const conflictDocument: StudioDocumentContent = {
    ...document,
    transitions: [
      {
        id: 'transition_out',
        clipId: 'clip-a',
        edge: 'out',
        kind: 'crossfade',
        durationInFrames: 12,
      },
    ],
  };
  const conflict = setClipTransition(conflictDocument, {
    clipId: 'clip-b',
    edge: 'in',
    kind: 'fade-black',
    durationInFrames: 12,
  });
  assert.equal(conflict.ok, false);
  if (!conflict.ok) {
    assert.ok(
      conflict.errors.some((error) => error.reason === 'TRANSITION_CONFLICT'),
    );
  }

  const tooLong = setClipTransition(document, {
    clipId: 'clip-a',
    edge: 'out',
    kind: 'crossfade',
    durationInFrames: 121,
  });
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) {
    assert.ok(
      tooLong.errors.some(
        (error) => error.reason === 'TRANSITION_DURATION_EXCEEDS_CLIP',
      ),
    );
  }

  const overlayTarget = setClipTransition(document, {
    clipId: 'clip-overlay',
    edge: 'out',
    kind: 'crossfade',
    durationInFrames: 10,
  });
  assert.equal(overlayTarget.ok, false);

  for (const invalid of [
    {kind: 'dissolve', durationInFrames: 10},
    {kind: 'slide', durationInFrames: 0},
    {kind: 'slide', durationInFrames: 1.5},
    {kind: 'slide', durationInFrames: 10, direction: 'diagonal'},
    {kind: 'slide', durationInFrames: 10, easing: 'bounce'},
  ]) {
    const result = setClipTransition(document, {
      clipId: 'clip-a',
      edge: 'out',
      ...invalid,
    } as Parameters<typeof setClipTransition>[1]);
    assert.equal(result.ok, false, JSON.stringify(invalid));
  }
  assert.equal(resolveStudioTransitionKind('fade-through-black'), 'fade-black');
  assert.equal(resolveStudioTransitionKind('none'), 'cut');
  assert.equal(resolveStudioTransitionKind('bogus'), null);
});

test('transition timeline editing respects locked tracks, clears transitions, and preserves edits on split/remove', () => {
  const document = createDocument();
  const created = setClipTransition(document, {
    clipId: 'clip-a',
    edge: 'out',
    kind: 'wipe',
    durationInFrames: 15,
    direction: 'up',
    easing: 'ease-in',
  });
  assert.equal(created.ok, true);
  if (!created.ok) {
    return;
  }
  const transition = created.value.transitions[0];
  assert.ok(transition);
  assert.equal(transition?.kind, 'wipe');
  assert.equal(transition?.direction, 'up');
  assert.equal(transition?.easing, 'ease-in');

  // Updating preserves the transition id.
  const updated = setClipTransition(created.value, {
    clipId: 'clip-a',
    edge: 'out',
    kind: 'slide',
    durationInFrames: 20,
    direction: 'down',
  });
  assert.equal(updated.ok, true);
  if (updated.ok) {
    assert.equal(updated.value.transitions[0]?.id, transition?.id);
    assert.equal(updated.value.transitions[0]?.kind, 'slide');
    assert.equal(updated.value.transitions[0]?.durationInFrames, 20);
    assert.equal(updated.value.transitions[0]?.direction, 'down');
  }

  const cleared = setClipTransition(created.value, {
    clipId: 'clip-a',
    edge: 'out',
    kind: 'none',
    durationInFrames: 12,
  });
  assert.equal(cleared.ok, true);
  if (cleared.ok) {
    assert.deepEqual(cleared.value.transitions, []);
  }

  const removed = removeClipTransition(created.value, {
    clipId: 'clip-a',
    edge: 'out',
  });
  assert.equal(removed.ok, true);
  if (removed.ok) {
    assert.deepEqual(removed.value.transitions, []);
  }

  const lockedDocument: StudioDocumentContent = {
    ...created.value,
    tracks: created.value.tracks.map((track) =>
      track.id === 'track-video' ? {...track, locked: true} : track,
    ),
  };
  const lockedSet = setClipTransition(lockedDocument, {
    clipId: 'clip-a',
    edge: 'out',
    kind: 'crossfade',
    durationInFrames: 10,
  });
  assert.equal(lockedSet.ok, false);
  if (!lockedSet.ok) {
    assert.equal(lockedSet.errors[0]?.code, 'TRACK_LOCKED');
  }
  const lockedRemove = removeClipTransition(lockedDocument, {
    clipId: 'clip-a',
    edge: 'out',
  });
  assert.equal(lockedRemove.ok, false);
  if (!lockedRemove.ok) {
    assert.equal(lockedRemove.errors[0]?.code, 'TRACK_LOCKED');
  }

  // Remove cleanup: removing the trailing clip removes its boundary transition.
  const removedTrailing = removeClip(created.value, {clipId: 'clip-b'});
  assert.equal(removedTrailing.ok, true);
  if (removedTrailing.ok) {
    assert.deepEqual(removedTrailing.value.transitions, []);
  }

  // Split keeps the transition anchored at the end of the split clip sequence.
  const split = splitClip(created.value, {
    clipId: 'clip-a',
    atFrame: 60,
    newClipId: 'clip-a-right',
  });
  assert.equal(split.ok, true);
  if (split.ok) {
    const splitTransition = split.value.transitions[0];
    assert.equal(splitTransition?.clipId, 'clip-a-right');
    assert.equal(splitTransition?.kind, 'wipe');
    assert.equal(validateStudioDocumentContent(split.value).ok, true);
  }
});

test('transition frame calculations cover crossfade, fade through black, slide, wipe, and edge fades', () => {
  assert.equal(getStudioTransitionProgress(0, 1), 1);
  assert.equal(getStudioTransitionProgress(0, 11), 0);
  assert.equal(getStudioTransitionProgress(10, 11), 1);

  const crossfade = getStudioTransitionFrameState(
    'crossfade',
    0.5,
    'left',
    'linear',
  );
  assert.equal(crossfade.outgoingOpacity, 1);
  assert.equal(crossfade.incomingOpacity, 0.5);
  assert.equal(crossfade.incomingClipPath, null);

  const fadeBlack = getStudioTransitionFrameState(
    'fade-black',
    0.5,
    'left',
    'linear',
  );
  assert.equal(fadeBlack.outgoingOpacity, 0);
  assert.equal(fadeBlack.incomingOpacity, 0);
  assert.equal(fadeBlack.usesBlackBackdrop, true);
  const fadeBlackQuarter = getStudioTransitionFrameState(
    'fade-black',
    0.25,
    'left',
    'linear',
  );
  assert.equal(fadeBlackQuarter.outgoingOpacity, 0.5);
  assert.equal(fadeBlackQuarter.incomingOpacity, 0);

  const slideLeft = getStudioTransitionFrameState(
    'slide',
    0.5,
    'left',
    'linear',
  );
  assert.equal(slideLeft.outgoingTranslateXPercent, -50);
  assert.equal(slideLeft.incomingTranslateXPercent, 50);
  const slideRight = getStudioTransitionFrameState(
    'slide',
    0.5,
    'right',
    'linear',
  );
  assert.equal(slideRight.incomingTranslateXPercent, -50);
  const slideUp = getStudioTransitionFrameState(
    'slide',
    0.5,
    'up',
    'linear',
  );
  assert.equal(slideUp.incomingTranslateYPercent, 50);

  const wipeLeft = getStudioTransitionFrameState(
    'wipe',
    0.25,
    'left',
    'linear',
  );
  assert.equal(wipeLeft.incomingClipPath, 'inset(0 0 0 75%)');
  const wipeRight = getStudioTransitionFrameState(
    'wipe',
    0.25,
    'right',
    'linear',
  );
  assert.equal(wipeRight.incomingClipPath, 'inset(0 75% 0 0)');
  const wipeUp = getStudioTransitionFrameState('wipe', 0.25, 'up', 'linear');
  assert.equal(wipeUp.incomingClipPath, 'inset(75% 0 0 0)');
  const wipeDown = getStudioTransitionFrameState(
    'wipe',
    0.25,
    'down',
    'linear',
  );
  assert.equal(wipeDown.incomingClipPath, 'inset(0 0 75% 0)');

  assert.equal(getStudioEdgeFadeOpacity(0, 60, 10, 10, 'linear'), 0);
  assert.equal(getStudioEdgeFadeOpacity(10, 60, 10, 10, 'linear'), 1);
  assert.equal(getStudioEdgeFadeOpacity(59, 60, 10, 10, 'linear'), 0);
});

test('legacy fade transitions and motionless documents remain backward compatible', () => {
  const document = createDocument();
  assert.equal(validateStudioDocumentContent(document).ok, true);
  assert.deepEqual(resolveStudioMotionPlan(document), {
    transitions: [],
    clipFades: {},
  });

  const legacyFade: StudioDocumentContent = {
    ...document,
    transitions: [
      {
        id: 'legacy-in',
        clipId: 'clip-a',
        edge: 'in',
        kind: 'fade',
        durationInFrames: 8,
      },
      {
        id: 'legacy-out',
        clipId: 'clip-b',
        edge: 'out',
        kind: 'fade',
        durationInFrames: 10,
      },
    ],
  };
  assert.equal(validateStudioDocumentContent(legacyFade).ok, true);
  const plan = resolveStudioMotionPlan(legacyFade);
  assert.equal(plan.transitions.length, 0);
  assert.equal(plan.clipFades['clip-a']?.fadeInFrames, 8);
  assert.equal(plan.clipFades['clip-b']?.fadeOutFrames, 10);
});

test('animation and transition edits integrate with editor validation, Undo/Redo, and autosave', () => {
  const baseDocument = createDocument();
  const base = {...baseDocument, revision: 1};
  const initial = createStudioEditorState({
    document: base,
    revision: 1,
    hash: 'a'.repeat(64),
  });
  const previousContent = studioDocumentContentFromDocument(initial.document);
  const animated = updateStudioEditorScene(initial, 'scene-a', {
    animation: {
      entrance: 'slide',
      exit: 'fade',
      durationInFrames: 12,
      easing: 'ease-out',
      direction: 'left',
    },
  });
  assert.equal(animated.dirty, true);
  assert.deepEqual(getStudioEditorValidationIssues(animated.document), []);
  const nextContent = studioDocumentContentFromDocument(animated.document);
  const transitioned = setClipTransition(nextContent, {
    clipId: 'clip-a',
    edge: 'out',
    kind: 'fade-black',
    durationInFrames: 12,
  });
  assert.equal(transitioned.ok, true);
  if (!transitioned.ok) {
    return;
  }
  assert.equal(validateStudioDocumentContent(transitioned.value).ok, true);

  const history = recordStudioHistoryEdit(EMPTY_STUDIO_EDITOR_HISTORY, {
    previousContent,
    nextContent,
    mergeKey: 'scene:scene-a:animation',
    now: 1000,
  });
  const undone = undoStudioHistory(history, nextContent);
  assert.ok(undone);
  assert.equal(undone.content.scenes[0]?.animation, undefined);
  const redone = redoStudioHistory(undone.history, undone.content);
  assert.ok(redone);
  assert.equal(redone.content.scenes[0]?.animation?.entrance, 'slide');

  const eligibility = getStudioAutosaveEligibility({
    state: animated,
    hasDraftFieldEdits: false,
    hasInvalidJson: false,
    hasInvalidDurationDraft: false,
    saveInFlight: false,
    conflict: false,
    autosavePaused: false,
    reloadConfirmationOpen: false,
    lastSavedContentFingerprint: getStudioDocumentSaveFingerprint(
      initial.document,
    ),
  });
  assert.equal(eligibility.eligible, true);

  const invalidAnimationDocument = {
    ...nextContent,
    scenes: nextContent.scenes.map((scene) =>
      scene.id === 'scene-a'
        ? {...scene, animation: {entrance: 'fade' as const, durationInFrames: 999}}
        : scene,
    ),
  };
  assert.ok(
    getStudioEditorValidationIssues(invalidAnimationDocument).some(
      (issue) => issue.field === 'animation',
    ),
  );

  const invalidTransitionDocument: StudioDocumentContent = {
    ...nextContent,
    transitions: [
      {
        id: 'bad-transition',
        clipId: 'clip-a',
        edge: 'out',
        kind: 'crossfade',
        durationInFrames: 500,
      },
    ],
  };
  assert.ok(
    getStudioEditorValidationIssues(invalidTransitionDocument).some(
      (issue) => issue.field === 'transition',
    ),
  );
});

test('preview and Remotion composition share motion definitions and preserve legacy fallback', () => {
  const source = readFileSync(
    path.join(repoRoot, 'src/compositions/StudioComposition.tsx'),
    'utf8',
  );
  assert.match(source, /resolveStudioMotionPlan\(/);
  assert.match(source, /getStudioSceneAnimationTransform\(/);
  assert.match(source, /getStudioTransitionFrameState\(/);
  assert.match(source, /getStudioTransitionProgress\(/);
  assert.match(source, /getStudioEdgeFadeOpacity\(/);
  assert.match(source, /normalizeStudioSceneAnimation\(/);
  assert.match(source, /StudioMotionScene/);
  assert.match(source, /SceneTransition/);
  const editorSource = readFileSync(
    path.join(
      repoRoot,
      'studio/client/components/StudioDocumentEditor.tsx',
    ),
    'utf8',
  );
  assert.match(editorSource, /StudioSceneAnimationEditor/);
  assert.match(editorSource, /StudioSceneTransitionEditor/);
  const timelineSource = readFileSync(
    path.join(
      repoRoot,
      'studio/client/components/StudioTimelineEditor.tsx',
    ),
    'utf8',
  );
  assert.match(timelineSource, /getStudioClipTransitions/);
  assert.match(timelineSource, /StudioSceneTransitionEditor/);
  const dialogSource = readFileSync(
    path.join(
      repoRoot,
      'studio/client/components/StudioSceneMotionEditor.tsx',
    ),
    'utf8',
  );
  assert.match(dialogSource, /Entrance animation/);
  assert.match(dialogSource, /Exit animation/);
  assert.match(dialogSource, /Transition to next scene/);
  assert.match(dialogSource, /Clear transition/);
  assert.match(dialogSource, /Reset animation/);
});
