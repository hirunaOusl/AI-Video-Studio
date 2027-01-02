import type {
  StudioAnimationDirection,
  StudioAnimationEasing,
  StudioAnimationEffect,
  StudioDocumentContent,
  StudioResolvedTransitionKind,
  StudioSceneAnimation,
  StudioTransition,
  StudioTransitionKind,
} from './studio-document';
import {resolveStudioPreview} from './studio-preview';

/**
 * Pure, browser-safe scene animation and transition motion calculations.
 *
 * No Node.js, filesystem, HTTP, React, or Remotion dependencies. Preview and
 * Remotion export both consume these same functions so frame calculations,
 * easing, and transition progress stay consistent.
 */

export const STUDIO_ANIMATION_EFFECTS: readonly StudioAnimationEffect[] = [
  'none',
  'fade',
  'slide',
  'scale',
  'zoom',
];

export const STUDIO_ANIMATION_DIRECTIONS: readonly StudioAnimationDirection[] = [
  'left',
  'right',
  'up',
  'down',
];

export const STUDIO_ANIMATION_EASINGS: readonly StudioAnimationEasing[] = [
  'linear',
  'ease-in',
  'ease-out',
  'ease-in-out',
];

export const STUDIO_TRANSITION_KINDS: readonly StudioResolvedTransitionKind[] = [
  'fade',
  'crossfade',
  'fade-black',
  'slide',
  'wipe',
  'cut',
];

export const STUDIO_ANIMATION_DEFAULT_DURATION = 12;
export const STUDIO_ANIMATION_DEFAULT_EASING: StudioAnimationEasing = 'ease-out';
export const STUDIO_ANIMATION_DEFAULT_DIRECTION: StudioAnimationDirection = 'left';
export const STUDIO_TRANSITION_DEFAULT_DURATION = 12;
export const STUDIO_TRANSITION_DEFAULT_EASING: StudioAnimationEasing = 'ease-in-out';
export const STUDIO_TRANSITION_DEFAULT_DIRECTION: StudioAnimationDirection = 'left';

const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const MAX_FRAME = 2147483647;

export type StudioMotionValidationIssue = {
  readonly path: string;
  readonly message: string;
};

export type ResolvedStudioSceneAnimation = {
  readonly entrance: StudioAnimationEffect;
  readonly exit: StudioAnimationEffect;
  readonly durationInFrames: number;
  readonly easing: StudioAnimationEasing;
  readonly direction: StudioAnimationDirection;
  readonly delayInFrames: number;
};

export type StudioSceneAnimationTransform = {
  readonly opacity: number;
  readonly translateXPercent: number;
  readonly translateYPercent: number;
  readonly scale: number;
};

export type ResolvedStudioBoundaryTransition = {
  readonly id: string;
  readonly kind: 'crossfade' | 'fade-black' | 'slide' | 'wipe';
  readonly leadingClipId: string;
  readonly trailingClipId: string;
  readonly boundaryFrame: number;
  readonly durationInFrames: number;
  readonly direction: StudioAnimationDirection;
  readonly easing: StudioAnimationEasing;
};

export type ResolvedStudioClipFade = {
  readonly fadeInFrames: number;
  readonly fadeOutFrames: number;
  readonly fadeInEasing: StudioAnimationEasing;
  readonly fadeOutEasing: StudioAnimationEasing;
};

export type StudioMotionPlan = {
  readonly transitions: readonly ResolvedStudioBoundaryTransition[];
  readonly clipFades: Readonly<Record<string, ResolvedStudioClipFade>>;
};

export type StudioTransitionFrameState = {
  readonly outgoingOpacity: number;
  readonly incomingOpacity: number;
  readonly outgoingTranslateXPercent: number;
  readonly outgoingTranslateYPercent: number;
  readonly incomingTranslateXPercent: number;
  readonly incomingTranslateYPercent: number;
  readonly incomingClipPath: string | null;
  readonly usesBlackBackdrop: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const clampUnit = (value: number): number => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
};

export const isStudioAnimationEffect = (
  value: unknown,
): value is StudioAnimationEffect => {
  return (
    typeof value === 'string' &&
    (STUDIO_ANIMATION_EFFECTS as readonly string[]).includes(value)
  );
};

export const isStudioAnimationDirection = (
  value: unknown,
): value is StudioAnimationDirection => {
  return (
    typeof value === 'string' &&
    (STUDIO_ANIMATION_DIRECTIONS as readonly string[]).includes(value)
  );
};

export const isStudioAnimationEasing = (
  value: unknown,
): value is StudioAnimationEasing => {
  return (
    typeof value === 'string' &&
    (STUDIO_ANIMATION_EASINGS as readonly string[]).includes(value)
  );
};

export const resolveStudioTransitionKind = (
  kind: unknown,
): StudioResolvedTransitionKind | null => {
  if (kind === 'fade') {
    return 'fade';
  }
  if (kind === 'crossfade') {
    return 'crossfade';
  }
  if (kind === 'fade-black' || kind === 'fade-through-black') {
    return 'fade-black';
  }
  if (kind === 'slide') {
    return 'slide';
  }
  if (kind === 'wipe') {
    return 'wipe';
  }
  if (kind === 'cut' || kind === 'none') {
    return 'cut';
  }
  return null;
};

export const isStudioTransitionKind = (
  kind: unknown,
): kind is StudioTransitionKind => {
  return resolveStudioTransitionKind(kind) !== null;
};

export const isInterSceneStudioTransitionKind = (
  kind: StudioResolvedTransitionKind,
): kind is ResolvedStudioBoundaryTransition['kind'] => {
  return (
    kind === 'crossfade' ||
    kind === 'fade-black' ||
    kind === 'slide' ||
    kind === 'wipe'
  );
};

export const applyStudioEasing = (
  easing: StudioAnimationEasing,
  progress: number,
): number => {
  const value = clampUnit(progress);
  if (easing === 'ease-in') {
    return value * value * value;
  }
  if (easing === 'ease-out') {
    return 1 - (1 - value) ** 3;
  }
  if (easing === 'ease-in-out') {
    return value < 0.5
      ? 4 * value * value * value
      : 1 - (-2 * value + 2) ** 3 / 2;
  }
  return value;
};

const isPositiveInteger = (value: unknown): value is number => {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_FRAME
  );
};

const isNonNegativeInteger = (value: unknown): value is number => {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_FRAME
  );
};

export const validateStudioSceneAnimation = (
  animation: unknown,
  maximumDurationInFrames: number,
  path = 'animation',
): readonly StudioMotionValidationIssue[] => {
  const issues: StudioMotionValidationIssue[] = [];
  if (animation === undefined) {
    return issues;
  }
  const push = (issuePath: string, message: string): void => {
    issues.push({path: issuePath, message});
  };
  if (!isRecord(animation)) {
    push(path, `${path} must be an object.`);
    return issues;
  }
  const maximum =
    Number.isInteger(maximumDurationInFrames) &&
    maximumDurationInFrames >= 1
      ? maximumDurationInFrames
      : 1;
  const allowedKeys = new Set([
    'entrance',
    'exit',
    'durationInFrames',
    'easing',
    'direction',
    'delayInFrames',
  ]);
  for (const key of Object.keys(animation)) {
    if (!allowedKeys.has(key)) {
      push(`${path}.${key}`, `${path}.${key} is not a supported animation field.`);
    }
  }
  if (
    animation.entrance !== undefined &&
    !isStudioAnimationEffect(animation.entrance)
  ) {
    push(
      `${path}.entrance`,
      `${path}.entrance must be one of: ${STUDIO_ANIMATION_EFFECTS.join(', ')}.`,
    );
  }
  if (
    animation.exit !== undefined &&
    !isStudioAnimationEffect(animation.exit)
  ) {
    push(
      `${path}.exit`,
      `${path}.exit must be one of: ${STUDIO_ANIMATION_EFFECTS.join(', ')}.`,
    );
  }
  if (
    animation.easing !== undefined &&
    !isStudioAnimationEasing(animation.easing)
  ) {
    push(
      `${path}.easing`,
      `${path}.easing must be one of: ${STUDIO_ANIMATION_EASINGS.join(', ')}.`,
    );
  }
  if (
    animation.direction !== undefined &&
    !isStudioAnimationDirection(animation.direction)
  ) {
    push(
      `${path}.direction`,
      `${path}.direction must be one of: ${STUDIO_ANIMATION_DIRECTIONS.join(', ')}.`,
    );
  }
  let duration: number | undefined;
  if (animation.durationInFrames !== undefined) {
    if (!isPositiveInteger(animation.durationInFrames)) {
      push(
        `${path}.durationInFrames`,
        `${path}.durationInFrames must be a positive integer within bounds.`,
      );
    } else {
      duration = animation.durationInFrames;
      if (duration > maximum) {
        push(
          `${path}.durationInFrames`,
          `${path}.durationInFrames ${duration} exceeds the available scene/clip duration of ${maximum} frames.`,
        );
      }
    }
  }
  let delay: number | undefined;
  if (animation.delayInFrames !== undefined) {
    if (!isNonNegativeInteger(animation.delayInFrames)) {
      push(
        `${path}.delayInFrames`,
        `${path}.delayInFrames must be a non-negative integer within bounds.`,
      );
    } else {
      delay = animation.delayInFrames;
      if (delay > maximum) {
        push(
          `${path}.delayInFrames`,
          `${path}.delayInFrames ${delay} exceeds the available scene/clip duration of ${maximum} frames.`,
        );
      }
    }
  }
  const entrance =
    isStudioAnimationEffect(animation.entrance)
      ? animation.entrance
      : typeof animation.entrance === 'undefined'
        ? 'none'
        : null;
  const exit =
    isStudioAnimationEffect(animation.exit)
      ? animation.exit
      : typeof animation.exit === 'undefined'
        ? 'none'
        : null;
  const hasAnyEffect = entrance !== 'none' || exit !== 'none';
  if (hasAnyEffect && duration === undefined) {
    duration = Math.min(STUDIO_ANIMATION_DEFAULT_DURATION, maximum);
  }
  if (
    duration !== undefined &&
    delay !== undefined &&
    !issues.some((issue) => issue.path.endsWith('.durationInFrames') || issue.path.endsWith('.delayInFrames')) &&
    delay + duration > maximum
  ) {
    push(
      `${path}.delayInFrames`,
      `${path}.delayInFrames plus animation duration ${duration} exceeds the available scene/clip duration of ${maximum} frames.`,
    );
  }
  return issues;
};

export const normalizeStudioSceneAnimation = (
  animation: StudioSceneAnimation | undefined,
  durationInFrames: number,
): ResolvedStudioSceneAnimation | null => {
  if (animation === undefined) {
    return null;
  }
  const maximum =
    Number.isInteger(durationInFrames) && durationInFrames >= 1
      ? durationInFrames
      : 1;
  const entrance = isStudioAnimationEffect(animation.entrance)
    ? animation.entrance
    : 'none';
  const exit = isStudioAnimationEffect(animation.exit)
    ? animation.exit
    : 'none';
  const rawDuration = isPositiveInteger(animation.durationInFrames)
    ? animation.durationInFrames
    : Math.min(STUDIO_ANIMATION_DEFAULT_DURATION, maximum);
  const duration = Math.min(maximum, Math.max(1, rawDuration));
  const rawDelay = isNonNegativeInteger(animation.delayInFrames)
    ? animation.delayInFrames
    : 0;
  const delay = Math.min(maximum, rawDelay);
  return {
    entrance,
    exit,
    durationInFrames: duration,
    easing: isStudioAnimationEasing(animation.easing)
      ? animation.easing
      : STUDIO_ANIMATION_DEFAULT_EASING,
    direction: isStudioAnimationDirection(animation.direction)
      ? animation.direction
      : STUDIO_ANIMATION_DEFAULT_DIRECTION,
    delayInFrames: delay,
  };
};

const getEntranceProgress = (
  frame: number,
  delayInFrames: number,
  durationInFrames: number,
): number => {
  return clampUnit((frame - delayInFrames) / Math.max(1, durationInFrames));
};

const getExitProgress = (
  frame: number,
  durationInFrames: number,
  effectDurationInFrames: number,
): number => {
  if (effectDurationInFrames <= 1) {
    return frame >= durationInFrames - 1 ? 1 : 0;
  }
  const start = Math.max(0, durationInFrames - effectDurationInFrames);
  const end = Math.max(start, durationInFrames - 1);
  return clampUnit((frame - start) / Math.max(1, end - start));
};

const getSlideOffset = (
  direction: StudioAnimationDirection,
  amount: number,
): {readonly translateXPercent: number; readonly translateYPercent: number} => {
  if (direction === 'left') {
    return {translateXPercent: amount, translateYPercent: 0};
  }
  if (direction === 'right') {
    return {translateXPercent: -amount, translateYPercent: 0};
  }
  if (direction === 'up') {
    return {translateXPercent: 0, translateYPercent: amount};
  }
  return {translateXPercent: 0, translateYPercent: -amount};
};

export const getStudioSceneAnimationTransform = (
  animation: ResolvedStudioSceneAnimation,
  frame: number,
  durationInFrames: number,
): StudioSceneAnimationTransform => {
  let opacity = 1;
  let translateXPercent = 0;
  let translateYPercent = 0;
  let scale = 1;
  const safeFrame = Number.isFinite(frame) ? Math.max(0, frame) : 0;
  const duration =
    Number.isInteger(durationInFrames) && durationInFrames >= 1
      ? durationInFrames
      : 1;

  if (animation.entrance !== 'none') {
    const raw = getEntranceProgress(
      safeFrame,
      animation.delayInFrames,
      animation.durationInFrames,
    );
    const progress = applyStudioEasing(animation.easing, raw);
    const remaining = 1 - progress;
    if (animation.entrance === 'fade') {
      opacity *= progress;
    } else if (animation.entrance === 'slide') {
      const offset = getSlideOffset(animation.direction, remaining * 100);
      translateXPercent += offset.translateXPercent;
      translateYPercent += offset.translateYPercent;
    } else if (animation.entrance === 'scale') {
      scale *= 0.82 + 0.18 * progress;
    } else if (animation.entrance === 'zoom') {
      scale *= 1.12 - 0.12 * progress;
    }
  }

  if (animation.exit !== 'none') {
    const raw = getExitProgress(
      safeFrame,
      duration,
      animation.durationInFrames,
    );
    const progress = applyStudioEasing(animation.easing, raw);
    if (animation.exit === 'fade') {
      opacity *= 1 - progress;
    } else if (animation.exit === 'slide') {
      const offset = getSlideOffset(animation.direction, -progress * 100);
      translateXPercent += offset.translateXPercent;
      translateYPercent += offset.translateYPercent;
    } else if (animation.exit === 'scale') {
      scale *= 1 - 0.18 * progress;
    } else if (animation.exit === 'zoom') {
      scale *= 1 + 0.12 * progress;
    }
  }

  return {
    opacity: clampUnit(opacity),
    translateXPercent,
    translateYPercent,
    scale: Math.max(0.01, scale),
  };
};

export const getStudioEdgeFadeOpacity = (
  frame: number,
  durationInFrames: number,
  fadeInFrames: number,
  fadeOutFrames: number,
  easing: StudioAnimationEasing = 'linear',
): number => {
  const duration =
    Number.isInteger(durationInFrames) && durationInFrames >= 1
      ? durationInFrames
      : 1;
  const safeFrame = Math.min(duration, Math.max(0, frame));
  let opacity = 1;
  if (fadeInFrames > 0) {
    const progress = applyStudioEasing(
      easing,
      clampUnit(safeFrame / Math.max(1, fadeInFrames)),
    );
    opacity *= progress;
  }
  if (fadeOutFrames > 0) {
    const progress = applyStudioEasing(
      easing,
      getExitProgress(safeFrame, duration, fadeOutFrames),
    );
    opacity *= 1 - progress;
  }
  return clampUnit(opacity);
};

export const getStudioTransitionProgress = (
  localFrame: number,
  durationInFrames: number,
): number => {
  const duration =
    Number.isInteger(durationInFrames) && durationInFrames >= 1
      ? durationInFrames
      : 1;
  if (duration === 1) {
    return 1;
  }
  return clampUnit(localFrame / (duration - 1));
};

export const getStudioTransitionFrameState = (
  kind: ResolvedStudioBoundaryTransition['kind'],
  rawProgress: number,
  direction: StudioAnimationDirection,
  easing: StudioAnimationEasing,
): StudioTransitionFrameState => {
  const progress = applyStudioEasing(easing, clampUnit(rawProgress));
  const base: StudioTransitionFrameState = {
    outgoingOpacity: 1,
    incomingOpacity: 1,
    outgoingTranslateXPercent: 0,
    outgoingTranslateYPercent: 0,
    incomingTranslateXPercent: 0,
    incomingTranslateYPercent: 0,
    incomingClipPath: null,
    usesBlackBackdrop: false,
  };
  if (kind === 'crossfade') {
    return {...base, incomingOpacity: progress};
  }
  if (kind === 'fade-black') {
    return {
      ...base,
      outgoingOpacity: clampUnit(1 - progress * 2),
      incomingOpacity: clampUnit(progress * 2 - 1),
      usesBlackBackdrop: true,
    };
  }
  if (kind === 'slide') {
    if (direction === 'left') {
      return {
        ...base,
        outgoingTranslateXPercent: -progress * 100,
        incomingTranslateXPercent: (1 - progress) * 100,
      };
    }
    if (direction === 'right') {
      return {
        ...base,
        outgoingTranslateXPercent: progress * 100,
        incomingTranslateXPercent: -(1 - progress) * 100,
      };
    }
    if (direction === 'up') {
      return {
        ...base,
        outgoingTranslateYPercent: -progress * 100,
        incomingTranslateYPercent: (1 - progress) * 100,
      };
    }
    return {
      ...base,
      outgoingTranslateYPercent: progress * 100,
      incomingTranslateYPercent: -(1 - progress) * 100,
    };
  }
  const hidden = (1 - progress) * 100;
  if (direction === 'left') {
    return {...base, incomingClipPath: `inset(0 0 0 ${hidden}%)`};
  }
  if (direction === 'right') {
    return {...base, incomingClipPath: `inset(0 ${hidden}% 0 0)`};
  }
  if (direction === 'up') {
    return {...base, incomingClipPath: `inset(${hidden}% 0 0 0)`};
  }
  return {...base, incomingClipPath: `inset(0 0 ${hidden}% 0)`};
};

const sameTrackSceneClips = (
  document: StudioDocumentContent,
  trackId: string,
): readonly StudioDocumentContent['clips'][number][] => {
  return document.clips
    .filter((clip) => clip.trackId === trackId && clip.kind === 'scene')
    .sort((left, right) => {
      const startDiff = left.startFrame - right.startFrame;
      if (startDiff !== 0) {
        return startDiff;
      }
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
};

export const findAdjacentSceneClip = (
  document: StudioDocumentContent,
  clipId: string,
  edge: 'in' | 'out',
): StudioDocumentContent['clips'][number] | null => {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (clip === undefined || clip.kind !== 'scene') {
    return null;
  }
  const track = document.tracks.find(
    (candidate) => candidate.id === clip.trackId,
  );
  if (track === undefined || track.kind !== 'video') {
    return null;
  }
  const trackClips = sameTrackSceneClips(document, track.id);
  const index = trackClips.findIndex((candidate) => candidate.id === clip.id);
  if (index < 0) {
    return null;
  }
  if (edge === 'out') {
    const next = trackClips[index + 1];
    if (
      next === undefined ||
      clip.startFrame + clip.durationInFrames !== next.startFrame
    ) {
      return null;
    }
    return next;
  }
  const previous = trackClips[index - 1];
  if (
    previous === undefined ||
    previous.startFrame + previous.durationInFrames !== clip.startFrame
  ) {
    return null;
  }
  return previous;
};

export const resolveStudioMotionPlan = (
  document: StudioDocumentContent,
): StudioMotionPlan => {
  const preview = resolveStudioPreview(document);
  const placementByClipId = new Map(
    preview.scenes.map((placement) => [placement.key, placement] as const),
  );
  const clipById = new Map(
    document.clips.map((clip) => [clip.id, clip] as const),
  );
  const transitions: ResolvedStudioBoundaryTransition[] = [];
  const clipFades: Record<
    string,
    {
      fadeInFrames: number;
      fadeOutFrames: number;
      fadeInEasing: StudioAnimationEasing;
      fadeOutEasing: StudioAnimationEasing;
    }
  > = {};

  for (const transition of document.transitions) {
    const kind = resolveStudioTransitionKind(transition.kind);
    if (kind === null || kind === 'cut') {
      continue;
    }
    const clip = clipById.get(transition.clipId);
    if (clip === undefined || clip.kind !== 'scene' || !placementByClipId.has(clip.id)) {
      continue;
    }
    const easing = isStudioAnimationEasing(transition.easing)
      ? transition.easing
      : kind === 'fade'
        ? 'linear'
        : STUDIO_TRANSITION_DEFAULT_EASING;
    if (kind === 'fade') {
      const current = clipFades[clip.id] ?? {
        fadeInFrames: 0,
        fadeOutFrames: 0,
        fadeInEasing: easing,
        fadeOutEasing: easing,
      };
      if (transition.edge === 'in') {
        current.fadeInFrames = Math.max(current.fadeInFrames, transition.durationInFrames);
        current.fadeInEasing = easing;
      } else {
        current.fadeOutFrames = Math.max(current.fadeOutFrames, transition.durationInFrames);
        current.fadeOutEasing = easing;
      }
      clipFades[clip.id] = current;
      continue;
    }
    if (!isInterSceneStudioTransitionKind(kind)) {
      continue;
    }
    const adjacent = findAdjacentSceneClip(document, clip.id, transition.edge);
    if (adjacent === null || !placementByClipId.has(adjacent.id)) {
      continue;
    }
    const leading = transition.edge === 'out' ? clip : adjacent;
    const trailing = transition.edge === 'out' ? adjacent : clip;
    const trailingPlacement = placementByClipId.get(trailing.id);
    if (trailingPlacement === undefined) {
      continue;
    }
    transitions.push({
      id: transition.id,
      kind,
      leadingClipId: leading.id,
      trailingClipId: trailing.id,
      boundaryFrame: trailingPlacement.startFrame,
      durationInFrames: Math.min(
        transition.durationInFrames,
        leading.durationInFrames,
        trailing.durationInFrames,
      ),
      direction: isStudioAnimationDirection(transition.direction)
        ? transition.direction
        : STUDIO_TRANSITION_DEFAULT_DIRECTION,
      easing,
    });
  }

  return {transitions, clipFades};
};

export const createUniqueTransitionId = (
  clipId: string,
  edge: 'in' | 'out',
  existingIds: ReadonlySet<string>,
): string => {
  const base = `transition_${clipId}_${edge}`;
  const safeBase = ID_PATTERN.test(base)
    ? base.slice(0, 100)
    : `transition_${edge}`;
  if (!existingIds.has(safeBase)) {
    return safeBase;
  }
  let suffix = 2;
  while (true) {
    const suffixText = `_${suffix}`;
    const candidate = `${safeBase.slice(0, 100 - suffixText.length)}${suffixText}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
    suffix += 1;
  }
};

export type StudioTransitionBinding = {
  readonly transition: StudioTransition;
  readonly kind: StudioResolvedTransitionKind;
};

export const getStudioClipTransitions = (
  document: StudioDocumentContent,
  clipId: string,
): readonly StudioTransitionBinding[] => {
  return document.transitions
    .filter((transition) => transition.clipId === clipId)
    .map((transition) => ({
      transition,
      kind: resolveStudioTransitionKind(transition.kind) ?? 'cut',
    }));
};
