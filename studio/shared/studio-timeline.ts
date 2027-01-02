import type {
  StudioAnimationDirection,
  StudioAnimationEasing,
  StudioClip,
  StudioDocumentContent,
  StudioTrack,
  StudioTransition,
  StudioTransitionKind,
} from './studio-document';
import {
  createUniqueTransitionId,
  isInterSceneStudioTransitionKind,
  isStudioAnimationDirection,
  isStudioAnimationEasing,
  isStudioTransitionKind,
  resolveStudioTransitionKind,
  validateStudioSceneAnimation,
} from './studio-motion';

/**
 * Pure, browser-safe Studio timeline operations.
 *
 * No Node.js, filesystem, HTTP, Ajv, server, React, or Remotion dependencies.
 * All frame coordinates are non-negative integers at the project's frame rate.
 * Input documents and nested objects are never mutated.
 *
 * validateStudioDocumentContent is the semantic validation layer only. Callers
 * must validate StudioDocumentContent against contracts/studio.schema.json
 * first; the JSON Schema owns shape, extra-property, string-length, and
 * schema-level range rules. Current empty-timeline policy: scenes and tracks
 * must be non-empty, while clips may be empty; no video-track/scene-clip
 * presence invariant is enforced here.
 */

export const MAX_TIMELINE_FRAME = 2147483647;

const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const SLOT_PATTERN = /^[a-z][a-z0-9_-]*$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;
const LOCAL_IMAGE_PATTERN =
  /^projects\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp)$/;
const LOCAL_AUDIO_PATTERN =
  /^projects\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:mp3|wav|m4a|aac|ogg)$/;

export type TimelineErrorCode =
  | 'INVALID_DOCUMENT'
  | 'INVALID_SCHEMA_VERSION'
  | 'INVALID_KIND'
  | 'INVALID_PROJECT_SLUG'
  | 'INVALID_DURATION'
  | 'INVALID_FRAME'
  | 'INVALID_ID'
  | 'INVALID_SCENE'
  | 'INVALID_ANIMATION'
  | 'INVALID_OVERLAY'
  | 'INVALID_AUDIO'
  | 'INVALID_VOICEOVER'
  | 'INVALID_IMAGE_PLAN'
  | 'INVALID_TRACK'
  | 'INVALID_CLIP'
  | 'INVALID_REFERENCE'
  | 'INVALID_TRANSITION'
  | 'INVALID_TRIM'
  | 'INVALID_SPLIT'
  | 'INVALID_REORDER'
  | 'INVALID_SNAP'
  | 'DUPLICATE_ID'
  | 'DUPLICATE_CLIP_ID'
  | 'DUPLICATE_TRANSITION_ID'
  | 'DUPLICATE_TRANSITION_EDGE'
  | 'DUPLICATE_TRACK_ORDER'
  | 'CLIP_NOT_FOUND'
  | 'TRACK_NOT_FOUND'
  | 'TRACK_LOCKED'
  | 'TRACK_KIND_MISMATCH'
  | 'CLIP_OUT_OF_BOUNDS'
  | 'SOURCE_OUT_OF_BOUNDS'
  | 'CLIP_OVERLAP'
  | 'TRANSITION_INVALIDATED_BY_EDIT'
  | 'REORDER_BOUNDARY_OVERFLOW';

export type TimelineError = {
  readonly code: TimelineErrorCode;
  readonly message: string;
  readonly path?: string;
  readonly clipId?: string;
  readonly trackId?: string;
  readonly transitionId?: string;
  readonly edge?: 'in' | 'out';
  readonly reason?: string;
};

export type TimelineResult<T> =
  | {readonly ok: true; readonly value: T}
  | {readonly ok: false; readonly errors: readonly TimelineError[]};

export type ValidationOptions = {
  readonly maxDurationInFrames?: number;
};

export type SnapOptions = {
  readonly thresholdInFrames: number;
  readonly gridInFrames?: number;
  readonly scope?: 'track' | 'all';
};

export type SnapTarget =
  | {readonly kind: 'timeline-start'; readonly frame: 0}
  | {readonly kind: 'timeline-end'; readonly frame: number}
  | {
      readonly kind: 'clip-start';
      readonly clipId: string;
      readonly frame: number;
    }
  | {
      readonly kind: 'clip-end';
      readonly clipId: string;
      readonly frame: number;
    }
  | {readonly kind: 'grid'; readonly frame: number};

export type SnapInput = {
  /** Proposed clip start frame. */
  readonly frame: number;
  readonly edge: 'start' | 'end';
  readonly durationInFrames: number;
  readonly clipId?: string;
  readonly trackId?: string;
  readonly thresholdInFrames: number;
  readonly gridInFrames?: number;
  readonly scope?: 'track' | 'all';
};

export type SnapResult = {
  /** Adjusted clip start frame. */
  readonly frame: number;
  /** Snapped boundary frame (start boundary for edge "start", end boundary for edge "end"). */
  readonly boundaryFrame: number;
  readonly snapped: boolean;
  readonly target: SnapTarget | null;
};

export type MoveClipInput = {
  readonly clipId: string;
  readonly trackId?: string;
  readonly startFrame: number;
  readonly snap?: SnapOptions;
};

export type TrimClipInput = {
  readonly clipId: string;
  readonly edge: 'start' | 'end';
  readonly frame: number;
  readonly snap?: SnapOptions;
};

export type SplitClipInput = {
  readonly clipId: string;
  readonly atFrame: number;
  readonly newClipId: string;
};

export type ReorderClipInput = {
  readonly trackId: string;
  readonly clipId: string;
  readonly toIndex: number;
};

export type RemoveClipInput = {
  readonly clipId: string;
};

export type UpdateTrackStateInput = {
  readonly trackId: string;
  readonly locked?: boolean;
  readonly hidden?: boolean;
  readonly muted?: boolean;
  readonly name?: string;
};

export type SetClipTransitionInput = {
  readonly clipId: string;
  readonly edge: 'in' | 'out';
  readonly kind: StudioTransitionKind;
  readonly durationInFrames: number;
  readonly direction?: StudioAnimationDirection;
  readonly easing?: StudioAnimationEasing;
  readonly transitionId?: string;
};

export type RemoveClipTransitionInput = {
  readonly clipId: string;
  readonly edge: 'in' | 'out';
};

type DocumentValidationOptions = {
  readonly maxDurationInFrames: number;
  readonly transitionErrorCode:
    | 'INVALID_TRANSITION'
    | 'TRANSITION_INVALIDATED_BY_EDIT';
};

type Candidate = {
  readonly frame: number;
  readonly target: SnapTarget;
  readonly priority: number;
  readonly clipId: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const isIntegerInRange = (
  value: unknown,
  minimum: number,
  maximum: number,
): value is number => {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= maximum
  );
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === 'string' && value.length > 0;
};

const isFiniteNumberInRange = (
  value: unknown,
  minimum: number,
  maximum: number,
): value is number => {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
  );
};

const compareStrings = (a: string, b: string): number => {
  return a < b ? -1 : a > b ? 1 : 0;
};

const makeError = (
  code: TimelineErrorCode,
  message: string,
  details: Omit<TimelineError, 'code' | 'message'> = {},
): TimelineError => {
  return {code, message, ...details};
};

const failure = (errors: readonly TimelineError[]): TimelineResult<never> => {
  return {ok: false, errors};
};

const success = <T>(value: T): TimelineResult<T> => {
  return {ok: true, value};
};

const isValidId = (value: unknown): value is string => {
  return typeof value === 'string' && ID_PATTERN.test(value);
};

const isHexColor = (value: unknown): value is string => {
  return typeof value === 'string' && HEX_COLOR_PATTERN.test(value);
};

const getLocalAssetProjectSlug = (
  value: string,
  pattern: RegExp,
): string | undefined => {
  const match = pattern.exec(value);
  return match?.[1];
};

const trackKindMatchesClipKind = (
  trackKind: StudioTrack['kind'],
  clipKind: StudioClip['kind'],
): boolean => {
  return (
    (trackKind === 'video' && clipKind === 'scene') ||
    (trackKind === 'overlay' && clipKind === 'overlay') ||
    (trackKind === 'audio' && clipKind === 'audio')
  );
};

const cloneDocumentContent = (
  document: StudioDocumentContent,
): StudioDocumentContent => {
  return {
    ...document,
    scenes: document.scenes.map((scene) => ({...scene})),
    tracks: document.tracks.map((track) => ({...track})),
    clips: document.clips.map((clip) => ({...clip})),
    overlays: document.overlays.map((overlay) => {
      if (overlay.kind === 'text') {
        return {
          ...overlay,
          position: {...overlay.position},
          ...(overlay.style !== undefined ? {style: {...overlay.style}} : {}),
        };
      }
      if (overlay.kind === 'image') {
        return {...overlay, position: {...overlay.position}};
      }
      return {...overlay, position: {...overlay.position}};
    }),
    transitions: document.transitions.map((transition) => ({...transition})),
    audio: document.audio.map((audio) => ({...audio})),
    ...(document.voiceovers !== undefined
      ? {
          voiceovers: document.voiceovers.map((voiceover) => ({
            ...voiceover,
            sceneIds: [...voiceover.sceneIds],
          })),
        }
      : {}),
    ...(document.imagePlans !== undefined
      ? {
          imagePlans: document.imagePlans.map((plan) => ({
            ...plan,
            promptVariants: [...plan.promptVariants],
            alternatives: plan.alternatives.map((alternative) => ({
              ...alternative,
            })),
          })),
        }
      : {}),
  };
};

const validateOptionalStyle = (
  value: unknown,
  path: string,
  errors: TimelineError[],
): void => {
  if (value === undefined) {
    return;
  }
  if (!isRecord(value)) {
    errors.push(
      makeError('INVALID_OVERLAY', `${path} must be an object.`, {path}),
    );
    return;
  }
  if (value.color !== undefined && !isHexColor(value.color)) {
    errors.push(
      makeError('INVALID_OVERLAY', `${path}.color must be a #RRGGBB color.`, {
        path: `${path}.color`,
      }),
    );
  }
  if (
    value.fontSize !== undefined &&
    !isFiniteNumberInRange(value.fontSize, 1, 1000)
  ) {
    errors.push(
      makeError(
        'INVALID_OVERLAY',
        `${path}.fontSize must be between 1 and 1000.`,
        {path: `${path}.fontSize`},
      ),
    );
  }
  if (
    value.align !== undefined &&
    value.align !== 'left' &&
    value.align !== 'center' &&
    value.align !== 'right'
  ) {
    errors.push(
      makeError(
        'INVALID_OVERLAY',
        `${path}.align must be left, center, or right.`,
        {path: `${path}.align`},
      ),
    );
  }
};

const validateOverlayPosition = (
  value: unknown,
  path: string,
  errors: TimelineError[],
): void => {
  if (!isRecord(value)) {
    errors.push(
      makeError('INVALID_OVERLAY', `${path} must be an object.`, {path}),
    );
    return;
  }
  const x = value.x;
  const y = value.y;
  const width = value.width;
  const height = value.height;
  if (!isFiniteNumberInRange(x, 0, 1)) {
    errors.push(
      makeError('INVALID_OVERLAY', `${path}.x must be between 0 and 1.`, {
        path: `${path}.x`,
      }),
    );
  }
  if (!isFiniteNumberInRange(y, 0, 1)) {
    errors.push(
      makeError('INVALID_OVERLAY', `${path}.y must be between 0 and 1.`, {
        path: `${path}.y`,
      }),
    );
  }
  if (
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    width > 1
  ) {
    errors.push(
      makeError(
        'INVALID_OVERLAY',
        `${path}.width must be greater than 0 and at most 1.`,
        {path: `${path}.width`},
      ),
    );
  }
  if (
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height <= 0 ||
    height > 1
  ) {
    errors.push(
      makeError(
        'INVALID_OVERLAY',
        `${path}.height must be greater than 0 and at most 1.`,
        {path: `${path}.height`},
      ),
    );
  }
  if (
    typeof x === 'number' &&
    Number.isFinite(x) &&
    typeof width === 'number' &&
    Number.isFinite(width) &&
    x + width > 1 + Number.EPSILON * 8
  ) {
    errors.push(
      makeError(
        'INVALID_OVERLAY',
        `${path}.x + width must not exceed 1.`,
        {path},
      ),
    );
  }
  if (
    typeof y === 'number' &&
    Number.isFinite(y) &&
    typeof height === 'number' &&
    Number.isFinite(height) &&
    y + height > 1 + Number.EPSILON * 8
  ) {
    errors.push(
      makeError(
        'INVALID_OVERLAY',
        `${path}.y + height must not exceed 1.`,
        {path},
      ),
    );
  }
};

const validateDocumentInternal = (
  document: StudioDocumentContent,
  options: DocumentValidationOptions,
): TimelineError[] => {
  const errors: TimelineError[] = [];
  const raw = document as unknown;

  if (!isRecord(raw)) {
    return [
      makeError('INVALID_DOCUMENT', 'Studio document must be an object.', {
        path: '',
      }),
    ];
  }

  const maxDuration = options.maxDurationInFrames;
  if (raw.schemaVersion !== 1) {
    errors.push(
      makeError('INVALID_SCHEMA_VERSION', 'schemaVersion must be 1.', {
        path: 'schemaVersion',
      }),
    );
  }
  if (raw.kind !== 'studio-document') {
    errors.push(
      makeError('INVALID_KIND', 'kind must be "studio-document".', {
        path: 'kind',
      }),
    );
  }
  const rawProjectSlug = raw.projectSlug;
  const projectSlug =
    typeof rawProjectSlug === 'string' && SLUG_PATTERN.test(rawProjectSlug)
      ? rawProjectSlug
      : undefined;
  if (projectSlug === undefined) {
    errors.push(
      makeError('INVALID_PROJECT_SLUG', 'projectSlug is not valid.', {
        path: 'projectSlug',
      }),
    );
  }

  const rawDocumentDuration = raw.durationInFrames;
  const documentDuration = isIntegerInRange(
    rawDocumentDuration,
    1,
    maxDuration,
  )
    ? rawDocumentDuration
    : undefined;
  if (documentDuration === undefined) {
    errors.push(
      makeError(
        'INVALID_DURATION',
        `durationInFrames must be an integer between 1 and ${maxDuration}.`,
        {path: 'durationInFrames'},
      ),
    );
  }
  const durationValid = documentDuration !== undefined;
  const durationInFrames = documentDuration ?? 0;

  const readArray = (key: string, minItems: number): unknown[] => {
    const value = raw[key];
    if (!Array.isArray(value)) {
      errors.push(
        makeError('INVALID_DOCUMENT', `${key} must be an array.`, {path: key}),
      );
      return [];
    }
    if (value.length < minItems) {
      errors.push(
        makeError(
          'INVALID_DOCUMENT',
          `${key} must contain at least ${minItems} item(s).`,
          {path: key},
        ),
      );
    }
    return value;
  };

  const rawScenes = readArray('scenes', 1);
  const rawTracks = readArray('tracks', 1);
  const rawClips = readArray('clips', 0);
  const rawOverlays = readArray('overlays', 0);
  const rawTransitions = readArray('transitions', 0);
  const rawAudio = readArray('audio', 0);

  const sceneDurations = new Map<string, number>();
  const sceneAnimations = new Map<
    string,
    {
      readonly animation: unknown;
      readonly path: string;
      readonly sceneDuration: number;
    }
  >();
  const sceneClipDurations = new Map<string, number>();
  const overlayDurations = new Map<string, number>();
  const audioDurations = new Map<string, number>();
  const audioSrcById = new Map<string, string>();
  const trackKinds = new Map<string, StudioTrack['kind']>();
  const clipById = new Map<string, StudioClip>();

  // Scenes
  rawScenes.forEach((entry, index) => {
    const path = `scenes[${index}]`;
    if (!isRecord(entry)) {
      errors.push(
        makeError('INVALID_SCENE', `${path} must be an object.`, {path}),
      );
      return;
    }
    const id = entry.id;
    if (!isValidId(id)) {
      errors.push(
        makeError('INVALID_ID', `${path}.id is not a valid Studio ID.`, {
          path: `${path}.id`,
        }),
      );
    } else if (sceneDurations.has(id)) {
      errors.push(
        makeError('DUPLICATE_ID', `Duplicate scene id "${id}".`, {
          path: `${path}.id`,
        }),
      );
    }
    if (!isValidId(entry.component)) {
      errors.push(
        makeError('INVALID_SCENE', `${path}.component is not valid.`, {
          path: `${path}.component`,
        }),
      );
    }
    if (entry.slot !== undefined) {
      if (typeof entry.slot !== 'string' || !SLOT_PATTERN.test(entry.slot)) {
        errors.push(
          makeError('INVALID_SCENE', `${path}.slot is not valid.`, {
            path: `${path}.slot`,
          }),
        );
      }
    }
    if (!isNonEmptyString(entry.title)) {
      errors.push(
        makeError('INVALID_SCENE', `${path}.title must be non-empty.`, {
          path: `${path}.title`,
        }),
      );
    }
    const rawSceneDuration = entry.durationInFrames;
    const sceneDuration = isIntegerInRange(
      rawSceneDuration,
      1,
      maxDuration,
    )
      ? rawSceneDuration
      : undefined;
    if (sceneDuration === undefined) {
      errors.push(
        makeError(
          'INVALID_FRAME',
          `${path}.durationInFrames must be a positive integer within bounds.`,
          {path: `${path}.durationInFrames`},
        ),
      );
    }
    if (!isRecord(entry.props)) {
      errors.push(
        makeError('INVALID_SCENE', `${path}.props must be an object.`, {
          path: `${path}.props`,
        }),
      );
    }
    if (entry.notes !== undefined && typeof entry.notes !== 'string') {
      errors.push(
        makeError('INVALID_SCENE', `${path}.notes must be a string.`, {
          path: `${path}.notes`,
        }),
      );
    }
    if (
      entry.sourceSceneId !== undefined &&
      !isValidId(entry.sourceSceneId)
    ) {
      errors.push(
        makeError(
          'INVALID_SCENE',
          `${path}.sourceSceneId is not a valid Studio ID.`,
          {path: `${path}.sourceSceneId`},
        ),
      );
    }
    if (
      isValidId(id) &&
      sceneDuration !== undefined &&
      !sceneDurations.has(id)
    ) {
      sceneDurations.set(id, sceneDuration);
      if (entry.animation !== undefined) {
        sceneAnimations.set(id, {
          animation: entry.animation,
          path: `${path}.animation`,
          sceneDuration,
        });
      }
    }
  });

  // Overlays
  rawOverlays.forEach((entry, index) => {
    const path = `overlays[${index}]`;
    if (!isRecord(entry)) {
      errors.push(
        makeError('INVALID_OVERLAY', `${path} must be an object.`, {path}),
      );
      return;
    }
    const id = entry.id;
    if (!isValidId(id)) {
      errors.push(
        makeError('INVALID_ID', `${path}.id is not a valid Studio ID.`, {
          path: `${path}.id`,
        }),
      );
    } else if (overlayDurations.has(id)) {
      errors.push(
        makeError('DUPLICATE_ID', `Duplicate overlay id "${id}".`, {
          path: `${path}.id`,
        }),
      );
    }
    const kind = entry.kind;
    if (kind !== 'text' && kind !== 'image' && kind !== 'shape') {
      errors.push(
        makeError('INVALID_OVERLAY', `${path}.kind is not valid.`, {
          path: `${path}.kind`,
        }),
      );
      return;
    }
    const rawOverlayDuration = entry.durationInFrames;
    const overlayDuration = isIntegerInRange(
      rawOverlayDuration,
      1,
      maxDuration,
    )
      ? rawOverlayDuration
      : undefined;
    if (overlayDuration === undefined) {
      errors.push(
        makeError(
          'INVALID_FRAME',
          `${path}.durationInFrames must be a positive integer within bounds.`,
          {path: `${path}.durationInFrames`},
        ),
      );
    }
    validateOverlayPosition(entry.position, `${path}.position`, errors);
    if (
      entry.opacity !== undefined &&
      !isFiniteNumberInRange(entry.opacity, 0, 1)
    ) {
      errors.push(
        makeError(
          'INVALID_OVERLAY',
          `${path}.opacity must be between 0 and 1.`,
          {path: `${path}.opacity`},
        ),
      );
    }
    if (kind === 'text') {
      if (!isNonEmptyString(entry.text)) {
        errors.push(
          makeError('INVALID_OVERLAY', `${path}.text must be non-empty.`, {
            path: `${path}.text`,
          }),
        );
      }
      validateOptionalStyle(entry.style, `${path}.style`, errors);
    } else if (kind === 'image') {
      const imageSrc = entry.src;
      if (
        typeof imageSrc !== 'string' ||
        !LOCAL_IMAGE_PATTERN.test(imageSrc)
      ) {
        errors.push(
          makeError('INVALID_OVERLAY', `${path}.src must be a local image path.`, {
            path: `${path}.src`,
          }),
        );
      } else if (
        projectSlug !== undefined &&
        getLocalAssetProjectSlug(imageSrc, LOCAL_IMAGE_PATTERN) !== projectSlug
      ) {
        errors.push(
          makeError(
            'INVALID_OVERLAY',
            `${path}.src must reference files under projects/${projectSlug}/.`,
            {path: `${path}.src`},
          ),
        );
      }
      if (!isNonEmptyString(entry.alt)) {
        errors.push(
          makeError('INVALID_OVERLAY', `${path}.alt must be non-empty.`, {
            path: `${path}.alt`,
          }),
        );
      }
    } else {
      if (
        entry.shape !== 'rectangle' &&
        entry.shape !== 'rounded-rectangle' &&
        entry.shape !== 'ellipse' &&
        entry.shape !== 'line'
      ) {
        errors.push(
          makeError('INVALID_OVERLAY', `${path}.shape is not valid.`, {
            path: `${path}.shape`,
          }),
        );
      }
      if (entry.color !== undefined && !isHexColor(entry.color)) {
        errors.push(
          makeError(
            'INVALID_OVERLAY',
            `${path}.color must be a #RRGGBB color.`,
            {path: `${path}.color`},
          ),
        );
      }
    }
    if (
      isValidId(id) &&
      overlayDuration !== undefined &&
      !overlayDurations.has(id)
    ) {
      overlayDurations.set(id, overlayDuration);
    }
  });

  // Audio
  rawAudio.forEach((entry, index) => {
    const path = `audio[${index}]`;
    if (!isRecord(entry)) {
      errors.push(
        makeError('INVALID_AUDIO', `${path} must be an object.`, {path}),
      );
      return;
    }
    const id = entry.id;
    if (!isValidId(id)) {
      errors.push(
        makeError('INVALID_ID', `${path}.id is not a valid Studio ID.`, {
          path: `${path}.id`,
        }),
      );
    } else if (audioDurations.has(id)) {
      errors.push(
        makeError('DUPLICATE_ID', `Duplicate audio id "${id}".`, {
          path: `${path}.id`,
        }),
      );
    }
    const audioSrc = entry.src;
    if (
      typeof audioSrc !== 'string' ||
      !LOCAL_AUDIO_PATTERN.test(audioSrc)
    ) {
      errors.push(
        makeError('INVALID_AUDIO', `${path}.src must be a local audio path.`, {
          path: `${path}.src`,
        }),
      );
    } else if (
      projectSlug !== undefined &&
      getLocalAssetProjectSlug(audioSrc, LOCAL_AUDIO_PATTERN) !== projectSlug
    ) {
      errors.push(
        makeError(
          'INVALID_AUDIO',
          `${path}.src must reference files under projects/${projectSlug}/.`,
          {path: `${path}.src`},
        ),
      );
    }
    const rawAudioDuration = entry.durationInFrames;
    const audioDuration = isIntegerInRange(
      rawAudioDuration,
      1,
      maxDuration,
    )
      ? rawAudioDuration
      : undefined;
    if (audioDuration === undefined) {
      errors.push(
        makeError(
          'INVALID_FRAME',
          `${path}.durationInFrames must be a positive integer within bounds.`,
          {path: `${path}.durationInFrames`},
        ),
      );
    }
    if (entry.title !== undefined && !isNonEmptyString(entry.title)) {
      errors.push(
        makeError('INVALID_AUDIO', `${path}.title must be non-empty.`, {
          path: `${path}.title`,
        }),
      );
    }
    if (
      entry.volume !== undefined &&
      !isFiniteNumberInRange(entry.volume, 0, 1)
    ) {
      errors.push(
        makeError('INVALID_AUDIO', `${path}.volume must be between 0 and 1.`, {
          path: `${path}.volume`,
        }),
      );
    }
    for (const field of ['fadeInFrames', 'fadeOutFrames'] as const) {
      const value = entry[field];
      if (value === undefined) {
        continue;
      }
      if (!isIntegerInRange(value, 0, maxDuration)) {
        errors.push(
          makeError(
            'INVALID_AUDIO',
            `${path}.${field} must be a non-negative integer within bounds.`,
            {path: `${path}.${field}`},
          ),
        );
      } else if (
        audioDuration !== undefined &&
        value > audioDuration
      ) {
        errors.push(
          makeError(
            'INVALID_AUDIO',
            `${path}.${field} must not exceed durationInFrames.`,
            {path: `${path}.${field}`},
          ),
        );
      }
    }
    if (entry.loop !== undefined && typeof entry.loop !== 'boolean') {
      errors.push(
        makeError('INVALID_AUDIO', `${path}.loop must be a boolean.`, {
          path: `${path}.loop`,
        }),
      );
    }
    if (
      isValidId(id) &&
      audioDuration !== undefined &&
      !audioDurations.has(id)
    ) {
      audioDurations.set(id, audioDuration);
      if (typeof audioSrc === 'string') {
        audioSrcById.set(id, audioSrc);
      }
    }
  });

  // Voiceovers (optional for backward compatibility with pre-voiceover documents)
  const rawVoiceovers = raw.voiceovers;
  if (rawVoiceovers !== undefined) {
    const voiceoverProviderPattern = /^[a-z][a-z0-9-]{0,31}$/;
    const voiceoverVoicePattern = /^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,119}$/;
    const voiceoverLanguagePattern =
      /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
    const voiceoverTimestampPattern =
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?Z$/;
    const isValidTimestamp = (value: unknown): value is string => {
      return (
        typeof value === 'string' &&
        voiceoverTimestampPattern.test(value) &&
        Number.isFinite(Date.parse(value))
      );
    };
    const pushVoiceoverError = (message: string, path: string): void => {
      errors.push(
        makeError('INVALID_VOICEOVER', message, {path}),
      );
    };
    if (!Array.isArray(rawVoiceovers)) {
      errors.push(
        makeError('INVALID_VOICEOVER', 'voiceovers must be an array.', {
          path: 'voiceovers',
        }),
      );
    } else {
      if (rawVoiceovers.length > 500) {
        errors.push(
          makeError(
            'INVALID_VOICEOVER',
            'voiceovers must contain at most 500 items.',
            {path: 'voiceovers'},
          ),
        );
      }
      const voiceoverIds = new Set<string>();
      rawVoiceovers.forEach((entry, index) => {
        const path = `voiceovers[${index}]`;
        if (!isRecord(entry)) {
          pushVoiceoverError(`${path} must be an object.`, path);
          return;
        }
        const id = entry.id;
        if (!isValidId(id)) {
          pushVoiceoverError(
            `${path}.id is not a valid Studio ID.`,
            `${path}.id`,
          );
        } else if (voiceoverIds.has(id)) {
          pushVoiceoverError(
            `Duplicate voiceover id "${id}".`,
            `${path}.id`,
          );
        } else {
          voiceoverIds.add(id);
        }
        const text = entry.text;
        if (
          typeof text !== 'string' ||
          text.trim().length === 0 ||
          text.length > 5000
        ) {
          pushVoiceoverError(
            `${path}.text must be non-empty text up to 5000 characters.`,
            `${path}.text`,
          );
        } else if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
          pushVoiceoverError(
            `${path}.text contains unsupported control characters.`,
            `${path}.text`,
          );
        }
        if (
          typeof entry.provider !== 'string' ||
          !voiceoverProviderPattern.test(entry.provider)
        ) {
          pushVoiceoverError(
            `${path}.provider is not a valid provider identifier.`,
            `${path}.provider`,
          );
        }
        if (
          typeof entry.voiceId !== 'string' ||
          !voiceoverVoicePattern.test(entry.voiceId)
        ) {
          pushVoiceoverError(
            `${path}.voiceId is not a valid voice identifier.`,
            `${path}.voiceId`,
          );
        }
        if (
          typeof entry.language !== 'string' ||
          !voiceoverLanguagePattern.test(entry.language)
        ) {
          pushVoiceoverError(
            `${path}.language is not a valid language tag.`,
            `${path}.language`,
          );
        }
        if (!isFiniteNumberInRange(entry.speed, 0.5, 2)) {
          pushVoiceoverError(
            `${path}.speed must be between 0.5 and 2.`,
            `${path}.speed`,
          );
        }
        if (!isFiniteNumberInRange(entry.pitch, -12, 12)) {
          pushVoiceoverError(
            `${path}.pitch must be between -12 and 12.`,
            `${path}.pitch`,
          );
        }
        const sceneIds = entry.sceneIds;
        if (
          !Array.isArray(sceneIds) ||
          sceneIds.length === 0 ||
          sceneIds.length > 100
        ) {
          pushVoiceoverError(
            `${path}.sceneIds must contain between 1 and 100 scene IDs.`,
            `${path}.sceneIds`,
          );
        } else {
          const seenSceneIds = new Set<string>();
          sceneIds.forEach((sceneId, sceneIndex) => {
            if (!isValidId(sceneId)) {
              pushVoiceoverError(
                `${path}.sceneIds[${sceneIndex}] is not a valid Studio ID.`,
                `${path}.sceneIds[${sceneIndex}]`,
              );
              return;
            }
            if (seenSceneIds.has(sceneId)) {
              pushVoiceoverError(
                `${path}.sceneIds contains duplicate scene "${sceneId}".`,
                `${path}.sceneIds[${sceneIndex}]`,
              );
              return;
            }
            seenSceneIds.add(sceneId);
            if (!sceneDurations.has(sceneId)) {
              pushVoiceoverError(
                `${path}.sceneIds references unknown scene "${sceneId}".`,
                `${path}.sceneIds[${sceneIndex}]`,
              );
            }
          });
        }
        const status = entry.status;
        if (status !== 'draft' && status !== 'ready' && status !== 'failed') {
          pushVoiceoverError(
            `${path}.status is not valid.`,
            `${path}.status`,
          );
        }
        const createdAtValid = isValidTimestamp(entry.createdAt);
        const updatedAtValid = isValidTimestamp(entry.updatedAt);
        if (!createdAtValid) {
          pushVoiceoverError(
            `${path}.createdAt must be an ISO UTC timestamp.`,
            `${path}.createdAt`,
          );
        }
        if (!updatedAtValid) {
          pushVoiceoverError(
            `${path}.updatedAt must be an ISO UTC timestamp.`,
            `${path}.updatedAt`,
          );
        }
        if (
          createdAtValid &&
          updatedAtValid &&
          Date.parse(entry.updatedAt as string) <
            Date.parse(entry.createdAt as string)
        ) {
          pushVoiceoverError(
            `${path}.updatedAt must not precede createdAt.`,
            `${path}.updatedAt`,
          );
        }
        const hasAudioId = entry.audioId !== undefined;
        const hasAssetPath = entry.audioAssetPath !== undefined;
        const hasDuration = entry.durationInFrames !== undefined;
        const hasGeneratedAt = entry.generatedAt !== undefined;
        const hasError = entry.error !== undefined;

        if (status === 'ready') {
          if (!isValidId(entry.audioId)) {
            pushVoiceoverError(
              `${path}.audioId is required for ready narration.`,
              `${path}.audioId`,
            );
          } else if (!audioDurations.has(entry.audioId)) {
            pushVoiceoverError(
              `${path}.audioId references unknown audio "${entry.audioId}".`,
              `${path}.audioId`,
            );
          }
          const assetPath = entry.audioAssetPath;
          if (
            typeof assetPath !== 'string' ||
            !LOCAL_AUDIO_PATTERN.test(assetPath)
          ) {
            pushVoiceoverError(
              `${path}.audioAssetPath must be a local audio path.`,
              `${path}.audioAssetPath`,
            );
          } else if (
            projectSlug !== undefined &&
            getLocalAssetProjectSlug(assetPath, LOCAL_AUDIO_PATTERN) !==
              projectSlug
          ) {
            pushVoiceoverError(
              `${path}.audioAssetPath must reference files under projects/${projectSlug}/.`,
              `${path}.audioAssetPath`,
            );
          }
          if (
            !isIntegerInRange(entry.durationInFrames, 1, maxDuration)
          ) {
            pushVoiceoverError(
              `${path}.durationInFrames must be a positive integer within bounds.`,
              `${path}.durationInFrames`,
            );
          }
          if (!isValidTimestamp(entry.generatedAt)) {
            pushVoiceoverError(
              `${path}.generatedAt must be an ISO UTC timestamp for ready narration.`,
              `${path}.generatedAt`,
            );
          }
          if (hasError) {
            pushVoiceoverError(
              `${path}.error must not be present for ready narration.`,
              `${path}.error`,
            );
          }
          if (
            isValidId(entry.audioId) &&
            typeof entry.audioAssetPath === 'string' &&
            audioSrcById.has(entry.audioId) &&
            audioSrcById.get(entry.audioId) !== entry.audioAssetPath
          ) {
            pushVoiceoverError(
              `${path}.audioAssetPath must match audio "${entry.audioId}" src.`,
              `${path}.audioAssetPath`,
            );
          }
        } else if (status === 'failed') {
          if (
            typeof entry.error !== 'string' ||
            entry.error.trim().length === 0 ||
            entry.error.length > 500
          ) {
            pushVoiceoverError(
              `${path}.error must be a non-empty safe message up to 500 characters.`,
              `${path}.error`,
            );
          }
          if (hasAudioId || hasAssetPath || hasDuration || hasGeneratedAt) {
            pushVoiceoverError(
              `${path} failed narration must not reference generated audio.`,
              path,
            );
          }
        } else if (status === 'draft') {
          if (hasAudioId || hasAssetPath || hasDuration || hasGeneratedAt) {
            pushVoiceoverError(
              `${path} draft narration must not reference generated audio.`,
              path,
            );
          }
          if (hasError) {
            pushVoiceoverError(
              `${path}.error must not be present for draft narration.`,
              `${path}.error`,
            );
          }
        }
      });
    }
  }

  // Image plans (optional for backward compatibility)
  const rawImagePlans = raw.imagePlans;
  if (rawImagePlans !== undefined) {
    const imageTimestampPattern =
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?Z$/;
    const imagePromptPattern = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
    const imageStyles = new Set([
      'cinematic',
      'documentary',
      'educational',
      'explainer',
      'promotional',
      'minimal',
    ]);
    const imageAspectRatios = new Set(['16:9', '9:16', '1:1', '4:3', '3:2']);
    const imageFormats = new Set(['png', 'jpg', 'webp']);
    const imageProviderPattern = /^[a-z][a-z0-9-]{0,31}$/;
    const isValidImageTimestamp = (value: unknown): value is string =>
      typeof value === 'string' &&
      imageTimestampPattern.test(value) &&
      Number.isFinite(Date.parse(value));
    const isValidPrompt = (value: unknown): value is string =>
      typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= 2000 &&
      !imagePromptPattern.test(value);
    const isValidDimensions = (width: unknown, height: unknown): boolean =>
      typeof width === 'number' &&
      typeof height === 'number' &&
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width >= 64 &&
      width <= 4096 &&
      height >= 64 &&
      height <= 4096 &&
      width * height <= 16_777_216;
    const pushImagePlanError = (message: string, path: string): void => {
      errors.push(makeError('INVALID_IMAGE_PLAN', message, {path}));
    };
    if (!Array.isArray(rawImagePlans)) {
      errors.push(
        makeError('INVALID_IMAGE_PLAN', 'imagePlans must be an array.', {
          path: 'imagePlans',
        }),
      );
    } else {
      if (rawImagePlans.length > 200) {
        errors.push(
          makeError(
            'INVALID_IMAGE_PLAN',
            'imagePlans must contain at most 200 items.',
            {path: 'imagePlans'},
          ),
        );
      }
      const planIds = new Set<string>();
      const plannedSceneIds = new Set<string>();
      const alternativeIds = new Set<string>();
      rawImagePlans.forEach((entry, index) => {
        const path = `imagePlans[${index}]`;
        if (!isRecord(entry)) {
          pushImagePlanError(`${path} must be an object.`, path);
          return;
        }
        const id = entry.id;
        if (!isValidId(id)) {
          pushImagePlanError(`${path}.id is not a valid Studio ID.`, `${path}.id`);
        } else if (planIds.has(id)) {
          pushImagePlanError(`Duplicate image plan id "${id}".`, `${path}.id`);
        } else {
          planIds.add(id);
        }
        const sceneId = entry.sceneId;
        if (!isValidId(sceneId)) {
          pushImagePlanError(`${path}.sceneId is not a valid Studio ID.`, `${path}.sceneId`);
        } else if (!sceneDurations.has(sceneId)) {
          pushImagePlanError(
            `${path}.sceneId references unknown scene "${sceneId}".`,
            `${path}.sceneId`,
          );
        } else if (plannedSceneIds.has(sceneId)) {
          pushImagePlanError(
            `${path}.sceneId duplicates the image plan for scene "${sceneId}".`,
            `${path}.sceneId`,
          );
        } else {
          plannedSceneIds.add(sceneId);
        }
        if (!isValidPrompt(entry.prompt)) {
          pushImagePlanError(
            `${path}.prompt must be non-empty text up to 2000 characters.`,
            `${path}.prompt`,
          );
        }
        const variants = entry.promptVariants;
        if (!Array.isArray(variants) || variants.length > 8) {
          pushImagePlanError(
            `${path}.promptVariants must be an array of at most 8 prompts.`,
            `${path}.promptVariants`,
          );
        } else {
          variants.forEach((variant, variantIndex) => {
            if (!isValidPrompt(variant)) {
              pushImagePlanError(
                `${path}.promptVariants[${variantIndex}] is not a valid prompt.`,
                `${path}.promptVariants[${variantIndex}]`,
              );
            }
          });
        }
        if (typeof entry.style !== 'string' || !imageStyles.has(entry.style)) {
          pushImagePlanError(`${path}.style is not supported.`, `${path}.style`);
        }
        if (
          typeof entry.aspectRatio !== 'string' ||
          !imageAspectRatios.has(entry.aspectRatio)
        ) {
          pushImagePlanError(
            `${path}.aspectRatio is not supported.`,
            `${path}.aspectRatio`,
          );
        }
        if (!isValidDimensions(entry.width, entry.height)) {
          pushImagePlanError(
            `${path}.width and height must be supported image dimensions.`,
            `${path}.width`,
          );
        }
        const status = entry.status;
        if (status !== 'draft' && status !== 'ready' && status !== 'failed') {
          pushImagePlanError(`${path}.status is not valid.`, `${path}.status`);
        }
        const createdAtValid = isValidImageTimestamp(entry.createdAt);
        const updatedAtValid = isValidImageTimestamp(entry.updatedAt);
        if (!createdAtValid) {
          pushImagePlanError(
            `${path}.createdAt must be an ISO UTC timestamp.`,
            `${path}.createdAt`,
          );
        }
        if (!updatedAtValid) {
          pushImagePlanError(
            `${path}.updatedAt must be an ISO UTC timestamp.`,
            `${path}.updatedAt`,
          );
        }
        if (
          createdAtValid &&
          updatedAtValid &&
          Date.parse(entry.updatedAt as string) < Date.parse(entry.createdAt as string)
        ) {
          pushImagePlanError(
            `${path}.updatedAt must not precede createdAt.`,
            `${path}.updatedAt`,
          );
        }
        const alternatives = entry.alternatives;
        const validAlternativeIds = new Set<string>();
        if (!Array.isArray(alternatives) || alternatives.length > 20) {
          pushImagePlanError(
            `${path}.alternatives must be an array of at most 20 items.`,
            `${path}.alternatives`,
          );
        } else {
          alternatives.forEach((alternative, altIndex) => {
            const altPath = `${path}.alternatives[${altIndex}]`;
            if (!isRecord(alternative)) {
              pushImagePlanError(`${altPath} must be an object.`, altPath);
              return;
            }
            const altId = alternative.id;
            if (!isValidId(altId)) {
              pushImagePlanError(`${altPath}.id is not a valid Studio ID.`, `${altPath}.id`);
            } else if (alternativeIds.has(altId)) {
              pushImagePlanError(
                `Duplicate image alternative id "${altId}".`,
                `${altPath}.id`,
              );
            } else {
              alternativeIds.add(altId);
              validAlternativeIds.add(altId);
            }
            const assetPath = alternative.assetPath;
            if (
              typeof assetPath !== 'string' ||
              !LOCAL_IMAGE_PATTERN.test(assetPath)
            ) {
              pushImagePlanError(
                `${altPath}.assetPath must be a local image path.`,
                `${altPath}.assetPath`,
              );
            } else if (
              projectSlug !== undefined &&
              getLocalAssetProjectSlug(assetPath, LOCAL_IMAGE_PATTERN) !== projectSlug
            ) {
              pushImagePlanError(
                `${altPath}.assetPath must reference files under projects/${projectSlug}/.`,
                `${altPath}.assetPath`,
              );
            }
            if (!isValidPrompt(alternative.prompt)) {
              pushImagePlanError(
                `${altPath}.prompt must be non-empty text up to 2000 characters.`,
                `${altPath}.prompt`,
              );
            }
            if (!isValidDimensions(alternative.width, alternative.height)) {
              pushImagePlanError(
                `${altPath}.width and height must be supported image dimensions.`,
                `${altPath}.width`,
              );
            }
            if (
              typeof alternative.format !== 'string' ||
              !imageFormats.has(alternative.format)
            ) {
              pushImagePlanError(
                `${altPath}.format is not supported.`,
                `${altPath}.format`,
              );
            }
            if (
              typeof alternative.provider !== 'string' ||
              !imageProviderPattern.test(alternative.provider)
            ) {
              pushImagePlanError(
                `${altPath}.provider is not valid.`,
                `${altPath}.provider`,
              );
            }
            if (
              alternative.status !== 'pending' &&
              alternative.status !== 'approved' &&
              alternative.status !== 'rejected'
            ) {
              pushImagePlanError(
                `${altPath}.status is not valid.`,
                `${altPath}.status`,
              );
            }
            if (!isValidImageTimestamp(alternative.createdAt)) {
              pushImagePlanError(
                `${altPath}.createdAt must be an ISO UTC timestamp.`,
                `${altPath}.createdAt`,
              );
            }
          });
        }
        const approvedAltId = entry.approvedAlternativeId;
        const altStates = Array.isArray(alternatives)
          ? alternatives.filter(
              (alternative): alternative is Record<string, unknown> =>
                isRecord(alternative),
            )
          : [];
        const approvedAlternatives = altStates.filter(
          (alternative) => alternative.status === 'approved',
        );
        if (approvedAltId !== undefined) {
          if (!isValidId(approvedAltId)) {
            pushImagePlanError(
              `${path}.approvedAlternativeId is not a valid Studio ID.`,
              `${path}.approvedAlternativeId`,
            );
          } else if (!validAlternativeIds.has(approvedAltId)) {
            pushImagePlanError(
              `${path}.approvedAlternativeId references an unknown alternative.`,
              `${path}.approvedAlternativeId`,
            );
          } else {
            const matching = altStates.find(
              (alternative) => alternative.id === approvedAltId,
            );
            if (matching?.status !== 'approved') {
              pushImagePlanError(
                `${path}.approvedAlternativeId must reference an approved alternative.`,
                `${path}.approvedAlternativeId`,
              );
            }
          }
        }
        if (approvedAlternatives.length > 1) {
          pushImagePlanError(
            `${path}.alternatives must contain at most one approved image.`,
            `${path}.alternatives`,
          );
        }
        if (approvedAltId === undefined && approvedAlternatives.length > 0) {
          pushImagePlanError(
            `${path}.approvedAlternativeId is required when an alternative is approved.`,
            `${path}.approvedAlternativeId`,
          );
        }
        const hasError = entry.error !== undefined;
        if (status === 'draft') {
          if (altStates.length !== 0) {
            pushImagePlanError(
              `${path} draft image plan must not contain alternatives.`,
              `${path}.alternatives`,
            );
          }
          if (hasError) {
            pushImagePlanError(
              `${path}.error must not be present for draft image plans.`,
              `${path}.error`,
            );
          }
          if (approvedAltId !== undefined) {
            pushImagePlanError(
              `${path}.approvedAlternativeId must not be present for draft image plans.`,
              `${path}.approvedAlternativeId`,
            );
          }
        } else if (status === 'ready') {
          if (altStates.length === 0) {
            pushImagePlanError(
              `${path} ready image plan must contain at least one alternative.`,
              `${path}.alternatives`,
            );
          }
          if (hasError) {
            pushImagePlanError(
              `${path}.error must not be present for ready image plans.`,
              `${path}.error`,
            );
          }
        } else if (status === 'failed') {
          if (
            typeof entry.error !== 'string' ||
            entry.error.trim().length === 0 ||
            entry.error.length > 500
          ) {
            pushImagePlanError(
              `${path}.error must be a non-empty safe message up to 500 characters.`,
              `${path}.error`,
            );
          }
          if (altStates.length !== 0) {
            pushImagePlanError(
              `${path} failed image plan must not contain alternatives.`,
              `${path}.alternatives`,
            );
          }
          if (approvedAltId !== undefined) {
            pushImagePlanError(
              `${path}.approvedAlternativeId must not be present for failed image plans.`,
              `${path}.approvedAlternativeId`,
            );
          }
        }
      });
    }
  }

  // Tracks
  const trackOrders = new Set<number>();
  rawTracks.forEach((entry, index) => {
    const path = `tracks[${index}]`;
    if (!isRecord(entry)) {
      errors.push(
        makeError('INVALID_TRACK', `${path} must be an object.`, {path}),
      );
      return;
    }
    const id = entry.id;
    if (!isValidId(id)) {
      errors.push(
        makeError('INVALID_ID', `${path}.id is not a valid Studio ID.`, {
          path: `${path}.id`,
        }),
      );
    } else if (trackKinds.has(id)) {
      errors.push(
        makeError('DUPLICATE_ID', `Duplicate track id "${id}".`, {
          path: `${path}.id`,
        }),
      );
    }
    const kind = entry.kind;
    if (kind !== 'video' && kind !== 'overlay' && kind !== 'audio') {
      errors.push(
        makeError('INVALID_TRACK', `${path}.kind is not valid.`, {
          path: `${path}.kind`,
        }),
      );
    }
    if (!isNonEmptyString(entry.name)) {
      errors.push(
        makeError('INVALID_TRACK', `${path}.name must be non-empty.`, {
          path: `${path}.name`,
        }),
      );
    }
    if (!isIntegerInRange(entry.order, 0, maxDuration)) {
      errors.push(
        makeError(
          'INVALID_TRACK',
          `${path}.order must be a non-negative integer within bounds.`,
          {path: `${path}.order`},
        ),
      );
    } else if (trackOrders.has(entry.order)) {
      errors.push(
        makeError(
          'DUPLICATE_TRACK_ORDER',
          `Duplicate track order ${entry.order}.`,
          {path: `${path}.order`, trackId: isValidId(id) ? id : undefined},
        ),
      );
    } else {
      trackOrders.add(entry.order);
    }
    for (const field of ['locked', 'hidden', 'muted'] as const) {
      if (typeof entry[field] !== 'boolean') {
        errors.push(
          makeError('INVALID_TRACK', `${path}.${field} must be a boolean.`, {
            path: `${path}.${field}`,
          }),
        );
      }
    }
    if (isValidId(id) && (kind === 'video' || kind === 'overlay' || kind === 'audio')) {
      if (!trackKinds.has(id)) {
        trackKinds.set(id, kind);
      }
    }
  });

  // Clips
  const clipsByTrack = new Map<
    string,
    Array<{readonly clip: StudioClip; readonly index: number}>
  >();
  rawClips.forEach((entry, index) => {
    const path = `clips[${index}]`;
    if (!isRecord(entry)) {
      errors.push(
        makeError('INVALID_CLIP', `${path} must be an object.`, {path}),
      );
      return;
    }
    const id = entry.id;
    const clipId = isValidId(id) ? id : undefined;
    if (!isValidId(id)) {
      errors.push(
        makeError('INVALID_ID', `${path}.id is not a valid Studio ID.`, {
          path: `${path}.id`,
        }),
      );
    } else if (clipById.has(id)) {
      errors.push(
        makeError('DUPLICATE_CLIP_ID', `Duplicate clip id "${id}".`, {
          path: `${path}.id`,
          clipId: id,
        }),
      );
    }
    const trackId = entry.trackId;
    if (!isValidId(trackId)) {
      errors.push(
        makeError('INVALID_ID', `${path}.trackId is not a valid Studio ID.`, {
          path: `${path}.trackId`,
          clipId,
        }),
      );
    }
    const kind = entry.kind;
    if (kind !== 'scene' && kind !== 'overlay' && kind !== 'audio') {
      errors.push(
        makeError('INVALID_CLIP', `${path}.kind is not valid.`, {
          path: `${path}.kind`,
          clipId,
        }),
      );
    }
    const refId = entry.refId;
    if (!isValidId(refId)) {
      errors.push(
        makeError('INVALID_ID', `${path}.refId is not a valid Studio ID.`, {
          path: `${path}.refId`,
          clipId,
        }),
      );
    }

    const rawStartFrame = entry.startFrame;
    const startFrame = isIntegerInRange(rawStartFrame, 0, maxDuration)
      ? rawStartFrame
      : undefined;
    const rawClipDuration = entry.durationInFrames;
    const clipDuration = isIntegerInRange(
      rawClipDuration,
      1,
      maxDuration,
    )
      ? rawClipDuration
      : undefined;
    const rawSourceStartFrame = entry.sourceStartFrame;
    const sourceStartFrame = isIntegerInRange(
      rawSourceStartFrame,
      0,
      maxDuration,
    )
      ? rawSourceStartFrame
      : undefined;
    if (startFrame === undefined) {
      errors.push(
        makeError(
          'INVALID_FRAME',
          `${path}.startFrame must be a non-negative integer within bounds.`,
          {path: `${path}.startFrame`, clipId},
        ),
      );
    }
    if (clipDuration === undefined) {
      errors.push(
        makeError(
          'INVALID_FRAME',
          `${path}.durationInFrames must be a positive integer within bounds.`,
          {path: `${path}.durationInFrames`, clipId},
        ),
      );
    }
    if (sourceStartFrame === undefined) {
      errors.push(
        makeError(
          'INVALID_FRAME',
          `${path}.sourceStartFrame must be a non-negative integer within bounds.`,
          {path: `${path}.sourceStartFrame`, clipId},
        ),
      );
    }

    if (isValidId(trackId)) {
      const trackKind = trackKinds.get(trackId);
      if (trackKind === undefined) {
        errors.push(
          makeError('TRACK_NOT_FOUND', `Track "${trackId}" was not found.`, {
            path: `${path}.trackId`,
            clipId,
            trackId,
          }),
        );
      } else if (
        (kind === 'scene' || kind === 'overlay' || kind === 'audio') &&
        !trackKindMatchesClipKind(trackKind, kind)
      ) {
        errors.push(
          makeError(
            'TRACK_KIND_MISMATCH',
            `Clip kind "${kind}" cannot be placed on ${trackKind} track "${trackId}".`,
            {path: `${path}.trackId`, clipId, trackId},
          ),
        );
      }
    }

    let referenceDuration: number | undefined;
    if (kind === 'scene' && isValidId(refId)) {
      referenceDuration = sceneDurations.get(refId);
    } else if (kind === 'overlay' && isValidId(refId)) {
      referenceDuration = overlayDurations.get(refId);
    } else if (kind === 'audio' && isValidId(refId)) {
      referenceDuration = audioDurations.get(refId);
    }
    if (
      (kind === 'scene' || kind === 'overlay' || kind === 'audio') &&
      isValidId(refId) &&
      referenceDuration === undefined
    ) {
      errors.push(
        makeError(
          'INVALID_REFERENCE',
          `Clip references unknown ${kind} "${refId}".`,
          {path: `${path}.refId`, clipId},
        ),
      );
    }

    if (
      clipDuration !== undefined &&
      sourceStartFrame !== undefined &&
      referenceDuration !== undefined &&
      sourceStartFrame + clipDuration > referenceDuration
    ) {
      errors.push(
        makeError(
          'SOURCE_OUT_OF_BOUNDS',
          `Clip source range exceeds referenced ${String(kind)} duration ${referenceDuration}.`,
          {path: `${path}.durationInFrames`, clipId},
        ),
      );
    }

    if (startFrame !== undefined && clipDuration !== undefined) {
      const endFrame = startFrame + clipDuration;
      if (durationValid && endFrame > durationInFrames) {
        errors.push(
          makeError(
            'CLIP_OUT_OF_BOUNDS',
            `Clip end frame ${endFrame} exceeds document duration ${durationInFrames}.`,
            {path: `${path}.durationInFrames`, clipId},
          ),
        );
      }
      if (isValidId(trackId)) {
        const list = clipsByTrack.get(trackId) ?? [];
        list.push({
          clip: {
            id: isValidId(id) ? id : '',
            trackId,
            kind:
              kind === 'scene' || kind === 'overlay' || kind === 'audio'
                ? kind
                : 'scene',
            refId: isValidId(refId) ? refId : '',
            startFrame,
            durationInFrames: clipDuration,
            sourceStartFrame: sourceStartFrame ?? 0,
          },
          index,
        });
        clipsByTrack.set(trackId, list);
      }
    }

    if (
      kind === 'scene' &&
      isValidId(refId) &&
      clipDuration !== undefined
    ) {
      const existingMinimum = sceneClipDurations.get(refId);
      sceneClipDurations.set(
        refId,
        existingMinimum === undefined
          ? clipDuration
          : Math.min(existingMinimum, clipDuration),
      );
    }

    if (clipId !== undefined && !clipById.has(clipId)) {
      clipById.set(clipId, {
        id: clipId,
        trackId: isValidId(trackId) ? trackId : '',
        kind:
          kind === 'scene' || kind === 'overlay' || kind === 'audio'
            ? kind
            : 'scene',
        refId: isValidId(refId) ? refId : '',
        startFrame: startFrame ?? 0,
        durationInFrames: clipDuration ?? 1,
        sourceStartFrame: sourceStartFrame ?? 0,
      });
    }
  });

  // Scene animation timing must fit inside each scene and every clip using it.
  for (const [sceneId, entry] of sceneAnimations) {
    const clipMinimum = sceneClipDurations.get(sceneId);
    const effectiveMaximum =
      clipMinimum === undefined
        ? entry.sceneDuration
        : Math.min(entry.sceneDuration, clipMinimum);
    for (const issue of validateStudioSceneAnimation(
      entry.animation,
      effectiveMaximum,
      entry.path,
    )) {
      errors.push(
        makeError('INVALID_ANIMATION', issue.message, {path: issue.path}),
      );
    }
  }

  // Track overlap validation, deterministic order by track id then clip start/id.
  const trackIds = [...clipsByTrack.keys()].sort(compareStrings);
  for (const trackId of trackIds) {
    const list = [...(clipsByTrack.get(trackId) ?? [])].sort((a, b) => {
      const startDiff = a.clip.startFrame - b.clip.startFrame;
      if (startDiff !== 0) {
        return startDiff;
      }
      return compareStrings(a.clip.id, b.clip.id);
    });
    for (let index = 1; index < list.length; index += 1) {
      const previous = list[index - 1];
      const current = list[index];
      if (!previous || !current) {
        continue;
      }
      const previousEnd =
        previous.clip.startFrame + previous.clip.durationInFrames;
      if (current.clip.startFrame < previousEnd) {
        errors.push(
          makeError(
            'CLIP_OVERLAP',
            `Clip "${current.clip.id}" overlaps clip "${previous.clip.id}" on track "${trackId}".`,
            {
              path: `clips[${current.index}]`,
              clipId: current.clip.id,
              trackId,
            },
          ),
        );
      }
    }
  }

  // Transitions, sorted deterministically by transition id, clip id, edge.
  const transitions = rawTransitions
    .map((entry, index) => ({entry, index}))
    .sort((a, b) => {
      const aRecord = isRecord(a.entry) ? a.entry : {};
      const bRecord = isRecord(b.entry) ? b.entry : {};
      const aId = typeof aRecord.id === 'string' ? aRecord.id : '';
      const bId = typeof bRecord.id === 'string' ? bRecord.id : '';
      const idDiff = compareStrings(aId, bId);
      if (idDiff !== 0) {
        return idDiff;
      }
      const aClip = typeof aRecord.clipId === 'string' ? aRecord.clipId : '';
      const bClip = typeof bRecord.clipId === 'string' ? bRecord.clipId : '';
      const clipDiff = compareStrings(aClip, bClip);
      if (clipDiff !== 0) {
        return clipDiff;
      }
      const aEdge = typeof aRecord.edge === 'string' ? aRecord.edge : '';
      const bEdge = typeof bRecord.edge === 'string' ? bRecord.edge : '';
      return compareStrings(aEdge, bEdge);
    });

  const transitionIds = new Set<string>();
  const transitionEdges = new Set<string>();
  const transitionBoundaries = new Map<string, string>();
  const pushTransitionError = (
    path: string,
    message: string,
    details: {
      readonly transitionId?: string;
      readonly clipId?: string;
      readonly edge?: 'in' | 'out';
      readonly reason: string;
    },
  ): void => {
    errors.push(
      makeError(options.transitionErrorCode, message, {
        path,
        ...details,
      }),
    );
  };

  for (const {entry, index} of transitions) {
    const path = `transitions[${index}]`;
    if (!isRecord(entry)) {
      pushTransitionError(path, `${path} must be an object.`, {
        reason: 'INVALID_TRANSITION',
      });
      continue;
    }
    const transitionId = typeof entry.id === 'string' ? entry.id : undefined;
    const clipId = typeof entry.clipId === 'string' ? entry.clipId : undefined;
    const rawEdge = entry.edge;
    const edge: 'in' | 'out' | undefined =
      rawEdge === 'in' || rawEdge === 'out' ? rawEdge : undefined;
    const baseDetails: {
      readonly transitionId?: string;
      readonly clipId?: string;
      readonly edge?: 'in' | 'out';
    } = {
      ...(transitionId !== undefined ? {transitionId} : {}),
      ...(clipId !== undefined ? {clipId} : {}),
      ...(edge !== undefined ? {edge} : {}),
    };

    if (!isValidId(entry.id)) {
      pushTransitionError(path, `${path}.id is not a valid Studio ID.`, {
        ...baseDetails,
        reason: 'INVALID_TRANSITION_ID',
      });
    } else if (transitionIds.has(entry.id)) {
      pushTransitionError(path, `Duplicate transition id "${entry.id}".`, {
        ...baseDetails,
        reason: 'DUPLICATE_TRANSITION_ID',
      });
    } else {
      transitionIds.add(entry.id);
    }
    if (!isValidId(entry.clipId)) {
      pushTransitionError(path, `${path}.clipId is not a valid Studio ID.`, {
        ...baseDetails,
        reason: 'INVALID_TRANSITION_CLIP',
      });
    }
    if (edge === undefined) {
      pushTransitionError(path, `${path}.edge must be "in" or "out".`, {
        ...baseDetails,
        reason: 'INVALID_TRANSITION_EDGE',
      });
    }
    const resolvedKind = resolveStudioTransitionKind(entry.kind);
    if (resolvedKind === null) {
      pushTransitionError(
        path,
        `${path}.kind must be one of "fade", "crossfade", "fade-black", "slide", "wipe", "cut", or "none".`,
        {
          ...baseDetails,
          reason: 'INVALID_TRANSITION_KIND',
        },
      );
    }
    if (
      entry.direction !== undefined &&
      !isStudioAnimationDirection(entry.direction)
    ) {
      pushTransitionError(path, `${path}.direction is not valid.`, {
        ...baseDetails,
        reason: 'INVALID_TRANSITION_DIRECTION',
      });
    }
    if (
      entry.easing !== undefined &&
      !isStudioAnimationEasing(entry.easing)
    ) {
      pushTransitionError(path, `${path}.easing is not valid.`, {
        ...baseDetails,
        reason: 'INVALID_TRANSITION_EASING',
      });
    }
    const rawTransitionDuration = entry.durationInFrames;
    const transitionDuration = isIntegerInRange(
      rawTransitionDuration,
      1,
      maxDuration,
    )
      ? rawTransitionDuration
      : undefined;
    if (transitionDuration === undefined) {
      pushTransitionError(
        path,
        `${path}.durationInFrames must be a positive integer within bounds.`,
        {...baseDetails, reason: 'INVALID_TRANSITION_DURATION'},
      );
    }

    const targetClip =
      clipId !== undefined ? clipById.get(clipId) : undefined;
    if (clipId !== undefined && targetClip === undefined) {
      pushTransitionError(path, `Transition clip "${clipId}" was not found.`, {
        ...baseDetails,
        reason: 'CLIP_NOT_FOUND',
      });
    }
    if (targetClip !== undefined) {
      const targetTrackKind = trackKinds.get(targetClip.trackId);
      if (targetClip.kind !== 'scene' || targetTrackKind !== 'video') {
        pushTransitionError(
          path,
          `Transition clip "${targetClip.id}" must be a scene clip on a video track.`,
          {
            ...baseDetails,
            reason: 'INVALID_TRANSITION_TARGET',
          },
        );
      }
    }
    if (clipId !== undefined && edge !== undefined) {
      const key = `${clipId}\u0000${edge}`;
      if (transitionEdges.has(key)) {
        pushTransitionError(
          path,
          `Duplicate transition for clip "${clipId}" edge "${edge}".`,
          {...baseDetails, reason: 'DUPLICATE_TRANSITION_EDGE'},
        );
      } else {
        transitionEdges.add(key);
      }
    }
    if (
      targetClip !== undefined &&
      transitionDuration !== undefined &&
      transitionDuration > targetClip.durationInFrames
    ) {
      pushTransitionError(
        path,
        `Transition "${String(transitionId ?? '')}" duration ${transitionDuration} exceeds clip "${targetClip.id}" duration ${targetClip.durationInFrames}.`,
        {
          ...baseDetails,
          clipId: targetClip.id,
          reason: 'TRANSITION_DURATION_EXCEEDS_CLIP',
        },
      );
    }

    if (
      targetClip !== undefined &&
      targetClip.kind === 'scene' &&
      edge !== undefined &&
      resolvedKind !== null &&
      resolvedKind !== 'cut'
    ) {
      const boundaryFrame =
        edge === 'out'
          ? targetClip.startFrame + targetClip.durationInFrames
          : targetClip.startFrame;
      const boundaryKey = `${targetClip.trackId}\u0000${boundaryFrame}`;
      const existingBoundaryTransition = transitionBoundaries.get(boundaryKey);
      if (
        existingBoundaryTransition !== undefined &&
        existingBoundaryTransition !== transitionId
      ) {
        pushTransitionError(
          path,
          `Transition "${String(transitionId ?? '')}" conflicts with transition "${existingBoundaryTransition}" at the same clip boundary.`,
          {...baseDetails, reason: 'TRANSITION_CONFLICT'},
        );
      } else if (transitionId !== undefined) {
        transitionBoundaries.set(boundaryKey, transitionId);
      }

      if (isInterSceneStudioTransitionKind(resolvedKind)) {
        const trackClips = [
          ...(clipsByTrack.get(targetClip.trackId) ?? []),
        ]
          .map((entry) => entry.clip)
          .filter((clip) => clip.kind === 'scene')
          .sort((left, right) => {
            const startDiff = left.startFrame - right.startFrame;
            return startDiff !== 0
              ? startDiff
              : compareStrings(left.id, right.id);
          });
        const targetIndex = trackClips.findIndex(
          (clip) => clip.id === targetClip.id,
        );
        const leadingClip =
          edge === 'out'
            ? targetClip
            : targetIndex > 0
              ? trackClips[targetIndex - 1]
              : undefined;
        const trailingClip =
          edge === 'in'
            ? targetClip
            : targetIndex >= 0
              ? trackClips[targetIndex + 1]
              : undefined;
        const adjacent =
          leadingClip !== undefined &&
          trailingClip !== undefined &&
          leadingClip.startFrame + leadingClip.durationInFrames ===
            trailingClip.startFrame;
        if (!adjacent || leadingClip === undefined || trailingClip === undefined) {
          pushTransitionError(
            path,
            `Transition "${String(transitionId ?? '')}" kind "${resolvedKind}" requires an adjacent scene clip on the same video track with no gap.`,
            {
              ...baseDetails,
              reason: 'TRANSITION_NOT_ADJACENT',
            },
          );
        } else if (transitionDuration !== undefined) {
          const otherClip =
            targetClip.id === leadingClip.id ? trailingClip : leadingClip;
          if (
            transitionDuration <= targetClip.durationInFrames &&
            transitionDuration > otherClip.durationInFrames
          ) {
            pushTransitionError(
              path,
              `Transition "${String(transitionId ?? '')}" duration ${transitionDuration} exceeds adjacent clip "${otherClip.id}" duration ${otherClip.durationInFrames}.`,
              {
                ...baseDetails,
                clipId: targetClip.id,
                reason: 'TRANSITION_DURATION_EXCEEDS_CLIP',
              },
            );
          }
          if (
            durationValid &&
            boundaryFrame + transitionDuration > durationInFrames
          ) {
            pushTransitionError(
              path,
              `Transition "${String(transitionId ?? '')}" extends beyond document duration ${durationInFrames}.`,
              {
                ...baseDetails,
                clipId: targetClip.id,
                reason: 'TRANSITION_DURATION_EXCEEDS_CLIP',
              },
            );
          }
        }
      }
    }
  }

  return errors;
};

const normalizeValidationOptions = (
  options?: ValidationOptions,
): DocumentValidationOptions => {
  const maxDuration =
    options?.maxDurationInFrames !== undefined &&
    isIntegerInRange(options.maxDurationInFrames, 1, MAX_TIMELINE_FRAME)
      ? options.maxDurationInFrames
      : MAX_TIMELINE_FRAME;
  return {
    maxDurationInFrames: maxDuration,
    transitionErrorCode: 'INVALID_TRANSITION',
  };
};

export const validateStudioDocumentContent = (
  document: StudioDocumentContent,
  options?: ValidationOptions,
): TimelineResult<true> => {
  const errors = validateDocumentInternal(
    document,
    normalizeValidationOptions(options),
  );
  return errors.length === 0 ? success(true) : failure(errors);
};

const validateEditedDocument = (
  document: StudioDocumentContent,
): readonly TimelineError[] => {
  return validateDocumentInternal(document, {
    maxDurationInFrames: MAX_TIMELINE_FRAME,
    transitionErrorCode: 'TRANSITION_INVALIDATED_BY_EDIT',
  });
};

const findClip = (
  document: StudioDocumentContent,
  clipId: string,
): StudioClip | undefined => {
  return document.clips.find((clip) => clip.id === clipId);
};

const findTrack = (
  document: StudioDocumentContent,
  trackId: string,
): StudioTrack | undefined => {
  return document.tracks.find((track) => track.id === trackId);
};

const definitionDuration = (
  document: StudioDocumentContent,
  clip: StudioClip,
): number | undefined => {
  if (clip.kind === 'scene') {
    return document.scenes.find((scene) => scene.id === clip.refId)
      ?.durationInFrames;
  }
  if (clip.kind === 'overlay') {
    return document.overlays.find((overlay) => overlay.id === clip.refId)
      ?.durationInFrames;
  }
  return document.audio.find((audio) => audio.id === clip.refId)
    ?.durationInFrames;
};

const findOverlap = (
  document: StudioDocumentContent,
  trackId: string,
  startFrame: number,
  durationInFrames: number,
  ignoreClipId: string,
): StudioClip | undefined => {
  const endFrame = startFrame + durationInFrames;
  const candidates = document.clips
    .filter((clip) => clip.trackId === trackId && clip.id !== ignoreClipId)
    .sort((a, b) => {
      const startDiff = a.startFrame - b.startFrame;
      return startDiff !== 0 ? startDiff : compareStrings(a.id, b.id);
    });
  return candidates.find((clip) => {
    const clipEnd = clip.startFrame + clip.durationInFrames;
    return startFrame < clipEnd && clip.startFrame < endFrame;
  });
};

const snapFrameInternal = (
  document: StudioDocumentContent,
  input: SnapInput,
): TimelineResult<SnapResult> => {
  const errors: TimelineError[] = [];
  if (
    !Number.isInteger(input.frame) ||
    input.frame < 0 ||
    input.frame > MAX_TIMELINE_FRAME
  ) {
    errors.push(
      makeError(
        'INVALID_SNAP',
        'Snap frame must be a non-negative integer within bounds.',
        {path: 'frame'},
      ),
    );
  }
  if (input.edge !== 'start' && input.edge !== 'end') {
    errors.push(
      makeError('INVALID_SNAP', 'Snap edge must be "start" or "end".', {
        path: 'edge',
      }),
    );
  }
  if (
    !isIntegerInRange(
      input.durationInFrames,
      1,
      MAX_TIMELINE_FRAME,
    )
  ) {
    errors.push(
      makeError(
        'INVALID_SNAP',
        'Snap durationInFrames must be a positive integer within bounds.',
        {path: 'durationInFrames'},
      ),
    );
  }
  if (
    !Number.isInteger(input.thresholdInFrames) ||
    input.thresholdInFrames < 0 ||
    input.thresholdInFrames > MAX_TIMELINE_FRAME
  ) {
    errors.push(
      makeError(
        'INVALID_SNAP',
        'Snap thresholdInFrames must be a non-negative integer within bounds.',
        {path: 'thresholdInFrames'},
      ),
    );
  }
  if (
    input.gridInFrames !== undefined &&
    !isIntegerInRange(input.gridInFrames, 1, MAX_TIMELINE_FRAME)
  ) {
    errors.push(
      makeError(
        'INVALID_SNAP',
        'Snap gridInFrames must be a positive integer within bounds.',
        {path: 'gridInFrames'},
      ),
    );
  }
  if (
    input.scope !== undefined &&
    input.scope !== 'track' &&
    input.scope !== 'all'
  ) {
    errors.push(
      makeError('INVALID_SNAP', 'Snap scope must be "track" or "all".', {
        path: 'scope',
      }),
    );
  }
  if (input.clipId !== undefined && !isValidId(input.clipId)) {
    errors.push(
      makeError('INVALID_SNAP', 'Snap clipId is not a valid Studio ID.', {
        path: 'clipId',
      }),
    );
  }
  if (input.trackId !== undefined && !isValidId(input.trackId)) {
    errors.push(
      makeError('INVALID_SNAP', 'Snap trackId is not a valid Studio ID.', {
        path: 'trackId',
      }),
    );
  }
  if (input.clipId !== undefined && !findClip(document, input.clipId)) {
    errors.push(
      makeError('CLIP_NOT_FOUND', `Clip "${input.clipId}" was not found.`, {
        clipId: input.clipId,
      }),
    );
  }
  if (input.trackId !== undefined && !findTrack(document, input.trackId)) {
    errors.push(
      makeError('TRACK_NOT_FOUND', `Track "${input.trackId}" was not found.`, {
        trackId: input.trackId,
      }),
    );
  }
  if (errors.length > 0) {
    return failure(errors);
  }

  const scope = input.scope ?? 'track';
  let trackFilter: string | undefined;
  if (scope === 'track') {
    if (input.trackId !== undefined) {
      trackFilter = input.trackId;
    } else if (input.clipId !== undefined) {
      trackFilter = findClip(document, input.clipId)?.trackId;
    }
    if (trackFilter === undefined) {
      return failure([
        makeError(
          'INVALID_SNAP',
          'Snap scope "track" requires trackId or clipId to identify the track.',
          {path: 'scope'},
        ),
      ]);
    }
  }

  const proposedBoundary =
    input.edge === 'end'
      ? input.frame + input.durationInFrames
      : input.frame;

  const candidates: Candidate[] = [
    {
      frame: 0,
      target: {kind: 'timeline-start', frame: 0},
      priority: 0,
      clipId: '',
    },
    {
      frame: document.durationInFrames,
      target: {kind: 'timeline-end', frame: document.durationInFrames},
      priority: 0,
      clipId: '',
    },
  ];

  for (const clip of document.clips) {
    if (clip.id === input.clipId) {
      continue;
    }
    if (trackFilter !== undefined && clip.trackId !== trackFilter) {
      continue;
    }
    const clipEnd = clip.startFrame + clip.durationInFrames;
    candidates.push(
      {
        frame: clip.startFrame,
        target: {
          kind: 'clip-start',
          clipId: clip.id,
          frame: clip.startFrame,
        },
        priority: 1,
        clipId: clip.id,
      },
      {
        frame: clipEnd,
        target: {kind: 'clip-end', clipId: clip.id, frame: clipEnd},
        priority: 2,
        clipId: clip.id,
      },
    );
  }

  if (input.gridInFrames !== undefined) {
    const grid = input.gridInFrames;
    const lower = Math.floor(proposedBoundary / grid) * grid;
    const upper = Math.ceil(proposedBoundary / grid) * grid;
    for (const gridFrame of [lower, upper]) {
      if (
        Number.isInteger(gridFrame) &&
        gridFrame >= 0 &&
        gridFrame <= document.durationInFrames
      ) {
        candidates.push({
          frame: gridFrame,
          target: {kind: 'grid', frame: gridFrame},
          priority: 3,
          clipId: '',
        });
      }
    }
  }

  let best: {candidate: Candidate; distance: number} | null = null;
  for (const candidate of candidates) {
    const candidateStart =
      input.edge === 'end'
        ? candidate.frame - input.durationInFrames
        : candidate.frame;
    if (
      !Number.isInteger(candidate.frame) ||
      candidate.frame < 0 ||
      candidate.frame > document.durationInFrames ||
      !Number.isInteger(candidateStart) ||
      candidateStart < 0 ||
      candidateStart > document.durationInFrames
    ) {
      continue;
    }
    const distance = Math.abs(candidate.frame - proposedBoundary);
    if (distance > input.thresholdInFrames) {
      continue;
    }
    if (best === null) {
      best = {candidate, distance};
      continue;
    }
    const current = best;
    if (distance < current.distance) {
      best = {candidate, distance};
      continue;
    }
    if (distance > current.distance) {
      continue;
    }
    if (candidate.frame < current.candidate.frame) {
      best = {candidate, distance};
      continue;
    }
    if (candidate.frame > current.candidate.frame) {
      continue;
    }
    if (candidate.priority < current.candidate.priority) {
      best = {candidate, distance};
      continue;
    }
    if (candidate.priority > current.candidate.priority) {
      continue;
    }
    if (compareStrings(candidate.clipId, current.candidate.clipId) < 0) {
      best = {candidate, distance};
    }
  }

  const resultingBoundary = best?.candidate.frame ?? proposedBoundary;
  const resultingStart =
    input.edge === 'end'
      ? resultingBoundary - input.durationInFrames
      : resultingBoundary;
  if (
    !Number.isInteger(resultingStart) ||
    resultingStart < 0 ||
    resultingStart > document.durationInFrames ||
    !Number.isInteger(resultingBoundary) ||
    resultingBoundary < 0 ||
    resultingBoundary > document.durationInFrames
  ) {
    return failure([
      makeError(
        'INVALID_SNAP',
        'Snapped start and boundary frames must be within timeline bounds.',
        {path: 'frame'},
      ),
    ]);
  }
  if (best === null) {
    return success({
      frame: resultingStart,
      boundaryFrame: resultingBoundary,
      snapped: false,
      target: null,
    });
  }
  return success({
    frame: resultingStart,
    boundaryFrame: resultingBoundary,
    snapped: true,
    target: best.candidate.target,
  });
};

export const snapFrame = (
  document: StudioDocumentContent,
  input: SnapInput,
): TimelineResult<SnapResult> => {
  const documentValidation = validateStudioDocumentContent(document);
  if (!documentValidation.ok) {
    return failure(documentValidation.errors);
  }
  return snapFrameInternal(document, input);
};

const applySnap = (
  document: StudioDocumentContent,
  frame: number,
  edge: 'start' | 'end',
  durationInFrames: number,
  clipId: string,
  trackId: string,
  snap: SnapOptions,
): TimelineResult<SnapResult> => {
  return snapFrameInternal(document, {
    frame,
    edge,
    durationInFrames,
    clipId,
    trackId,
    thresholdInFrames: snap.thresholdInFrames,
    ...(snap.gridInFrames !== undefined
      ? {gridInFrames: snap.gridInFrames}
      : {}),
    ...(snap.scope !== undefined ? {scope: snap.scope} : {}),
  });
};

export const moveClip = (
  document: StudioDocumentContent,
  input: MoveClipInput,
): TimelineResult<StudioDocumentContent> => {
  const validation = validateStudioDocumentContent(document);
  if (!validation.ok) {
    return failure(validation.errors);
  }

  const clip = findClip(document, input.clipId);
  if (clip === undefined) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${input.clipId}" was not found.`, {
        clipId: input.clipId,
      }),
    ]);
  }
  const sourceTrack = findTrack(document, clip.trackId);
  if (sourceTrack === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${clip.trackId}" was not found.`, {
        clipId: clip.id,
        trackId: clip.trackId,
      }),
    ]);
  }
  if (sourceTrack.locked) {
    return failure([
      makeError('TRACK_LOCKED', `Track "${sourceTrack.id}" is locked.`, {
        clipId: clip.id,
        trackId: sourceTrack.id,
      }),
    ]);
  }

  const targetTrackId = input.trackId ?? clip.trackId;
  const targetTrack = findTrack(document, targetTrackId);
  if (targetTrack === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${targetTrackId}" was not found.`, {
        clipId: clip.id,
        trackId: targetTrackId,
      }),
    ]);
  }
  if (targetTrack.locked) {
    return failure([
      makeError('TRACK_LOCKED', `Track "${targetTrack.id}" is locked.`, {
        clipId: clip.id,
        trackId: targetTrack.id,
      }),
    ]);
  }
  if (!trackKindMatchesClipKind(targetTrack.kind, clip.kind)) {
    return failure([
      makeError(
        'TRACK_KIND_MISMATCH',
        `Clip kind "${clip.kind}" cannot be placed on ${targetTrack.kind} track "${targetTrack.id}".`,
        {clipId: clip.id, trackId: targetTrack.id},
      ),
    ]);
  }
  if (
    !isIntegerInRange(input.startFrame, 0, MAX_TIMELINE_FRAME)
  ) {
    return failure([
      makeError(
        'INVALID_FRAME',
        'startFrame must be a non-negative integer within bounds.',
        {clipId: clip.id},
      ),
    ]);
  }

  let proposedStart = input.startFrame;
  if (input.snap !== undefined) {
    const snapped = applySnap(
      document,
      proposedStart,
      'start',
      clip.durationInFrames,
      clip.id,
      targetTrack.id,
      input.snap,
    );
    if (!snapped.ok) {
      return failure(snapped.errors);
    }
    proposedStart = snapped.value.frame;
  }

  if (proposedStart + clip.durationInFrames > document.durationInFrames) {
    return failure([
      makeError(
        'CLIP_OUT_OF_BOUNDS',
        `Moving clip "${clip.id}" would end at frame ${proposedStart + clip.durationInFrames}, beyond document duration ${document.durationInFrames}.`,
        {clipId: clip.id, trackId: targetTrack.id},
      ),
    ]);
  }
  const overlap = findOverlap(
    document,
    targetTrack.id,
    proposedStart,
    clip.durationInFrames,
    clip.id,
  );
  if (overlap !== undefined) {
    return failure([
      makeError(
        'CLIP_OVERLAP',
        `Clip "${clip.id}" would overlap clip "${overlap.id}" on track "${targetTrack.id}".`,
        {clipId: clip.id, trackId: targetTrack.id},
      ),
    ]);
  }

  const nextDocument: StudioDocumentContent = {
    ...document,
    clips: document.clips.map((candidate) =>
      candidate.id === clip.id
        ? {...candidate, trackId: targetTrack.id, startFrame: proposedStart}
        : candidate,
    ),
  };
  const editedErrors = validateEditedDocument(nextDocument);
  if (editedErrors.length > 0) {
    return failure(editedErrors);
  }
  return success(nextDocument);
};

export const trimClip = (
  document: StudioDocumentContent,
  input: TrimClipInput,
): TimelineResult<StudioDocumentContent> => {
  const validation = validateStudioDocumentContent(document);
  if (!validation.ok) {
    return failure(validation.errors);
  }

  const clip = findClip(document, input.clipId);
  if (clip === undefined) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${input.clipId}" was not found.`, {
        clipId: input.clipId,
      }),
    ]);
  }
  const track = findTrack(document, clip.trackId);
  if (track === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${clip.trackId}" was not found.`, {
        clipId: clip.id,
        trackId: clip.trackId,
      }),
    ]);
  }
  if (track.locked) {
    return failure([
      makeError('TRACK_LOCKED', `Track "${track.id}" is locked.`, {
        clipId: clip.id,
        trackId: track.id,
      }),
    ]);
  }
  if (input.edge !== 'start' && input.edge !== 'end') {
    return failure([
      makeError('INVALID_TRIM', 'Trim edge must be "start" or "end".', {
        clipId: clip.id,
      }),
    ]);
  }
  if (!isIntegerInRange(input.frame, 0, MAX_TIMELINE_FRAME)) {
    return failure([
      makeError(
        'INVALID_FRAME',
        'Trim boundary frame must be a non-negative integer within bounds.',
        {clipId: clip.id},
      ),
    ]);
  }

  const oldStart = clip.startFrame;
  const oldEnd = clip.startFrame + clip.durationInFrames;
  let boundary = input.frame;
  if (input.snap !== undefined) {
    if (input.edge === 'start') {
      const proposedDuration = oldEnd - input.frame;
      if (proposedDuration < 1) {
        return failure([
          makeError(
            'INVALID_TRIM',
            'Trimming must leave the clip with a positive duration.',
            {clipId: clip.id},
          ),
        ]);
      }
      const snapped = applySnap(
        document,
        input.frame,
        'start',
        proposedDuration,
        clip.id,
        track.id,
        input.snap,
      );
      if (!snapped.ok) {
        return failure(snapped.errors);
      }
      boundary = snapped.value.boundaryFrame;
    } else {
      const proposedDuration = input.frame - oldStart;
      if (proposedDuration < 1) {
        return failure([
          makeError(
            'INVALID_TRIM',
            'Trimming must leave the clip with a positive duration.',
            {clipId: clip.id},
          ),
        ]);
      }
      const snapped = applySnap(
        document,
        oldStart,
        'end',
        proposedDuration,
        clip.id,
        track.id,
        input.snap,
      );
      if (!snapped.ok) {
        return failure(snapped.errors);
      }
      boundary = snapped.value.boundaryFrame;
    }
  }

  let newStart = oldStart;
  let newEnd = oldEnd;
  let newSourceStart = clip.sourceStartFrame;
  if (input.edge === 'start') {
    newStart = boundary;
  } else {
    newEnd = boundary;
  }
  const newDuration = newEnd - newStart;
  if (newDuration < 1) {
    return failure([
      makeError(
        'INVALID_TRIM',
        'Trimming must leave the clip with a positive duration.',
        {clipId: clip.id},
      ),
    ]);
  }
  if (newStart < 0 || newEnd > document.durationInFrames) {
    return failure([
      makeError(
        'CLIP_OUT_OF_BOUNDS',
        'Trimmed clip must remain within timeline bounds.',
        {clipId: clip.id, trackId: track.id},
      ),
    ]);
  }
  if (input.edge === 'start') {
    newSourceStart = clip.sourceStartFrame + (newStart - oldStart);
  }
  const sourceDuration = definitionDuration(document, clip);
  if (
    sourceDuration === undefined ||
    newSourceStart < 0 ||
    newSourceStart + newDuration > sourceDuration
  ) {
    return failure([
      makeError(
        'SOURCE_OUT_OF_BOUNDS',
        'Trimmed clip source range is outside the referenced definition duration.',
        {clipId: clip.id},
      ),
    ]);
  }
  const overlap = findOverlap(
    document,
    track.id,
    newStart,
    newDuration,
    clip.id,
  );
  if (overlap !== undefined) {
    return failure([
      makeError(
        'CLIP_OVERLAP',
        `Trimming clip "${clip.id}" would overlap clip "${overlap.id}" on track "${track.id}".`,
        {clipId: clip.id, trackId: track.id},
      ),
    ]);
  }

  const nextDocument: StudioDocumentContent = {
    ...document,
    clips: document.clips.map((candidate) =>
      candidate.id === clip.id
        ? {
            ...candidate,
            startFrame: newStart,
            durationInFrames: newDuration,
            sourceStartFrame: newSourceStart,
          }
        : candidate,
    ),
  };
  const editedErrors = validateEditedDocument(nextDocument);
  if (editedErrors.length > 0) {
    return failure(editedErrors);
  }
  return success(nextDocument);
};

export const splitClip = (
  document: StudioDocumentContent,
  input: SplitClipInput,
): TimelineResult<StudioDocumentContent> => {
  const validation = validateStudioDocumentContent(document);
  if (!validation.ok) {
    return failure(validation.errors);
  }

  const clip = findClip(document, input.clipId);
  if (clip === undefined) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${input.clipId}" was not found.`, {
        clipId: input.clipId,
      }),
    ]);
  }
  const track = findTrack(document, clip.trackId);
  if (track === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${clip.trackId}" was not found.`, {
        clipId: clip.id,
        trackId: clip.trackId,
      }),
    ]);
  }
  if (track.locked) {
    return failure([
      makeError('TRACK_LOCKED', `Track "${track.id}" is locked.`, {
        clipId: clip.id,
        trackId: track.id,
      }),
    ]);
  }
  if (!isValidId(input.newClipId)) {
    return failure([
      makeError('INVALID_ID', 'newClipId is not a valid Studio ID.', {
        clipId: clip.id,
      }),
    ]);
  }
  if (findClip(document, input.newClipId) !== undefined) {
    return failure([
      makeError(
        'DUPLICATE_CLIP_ID',
        `Clip id "${input.newClipId}" already exists.`,
        {clipId: input.newClipId},
      ),
    ]);
  }
  if (!isIntegerInRange(input.atFrame, 0, MAX_TIMELINE_FRAME)) {
    return failure([
      makeError(
        'INVALID_FRAME',
        'Split frame must be a non-negative integer within bounds.',
        {clipId: clip.id},
      ),
    ]);
  }
  const oldEnd = clip.startFrame + clip.durationInFrames;
  if (input.atFrame <= clip.startFrame || input.atFrame >= oldEnd) {
    return failure([
      makeError(
        'INVALID_SPLIT',
        'Split frame must lie strictly inside the clip.',
        {clipId: clip.id},
      ),
    ]);
  }
  const leftDuration = input.atFrame - clip.startFrame;
  const rightDuration = oldEnd - input.atFrame;
  const rightSourceStart = clip.sourceStartFrame + leftDuration;
  const sourceDuration = definitionDuration(document, clip);
  if (
    sourceDuration === undefined ||
    clip.sourceStartFrame + leftDuration > sourceDuration ||
    rightSourceStart + rightDuration > sourceDuration
  ) {
    return failure([
      makeError(
        'SOURCE_OUT_OF_BOUNDS',
        'Split clip source ranges exceed the referenced definition duration.',
        {clipId: clip.id},
      ),
    ]);
  }

  const rightClip: StudioClip = {
    ...clip,
    id: input.newClipId,
    startFrame: input.atFrame,
    durationInFrames: rightDuration,
    sourceStartFrame: rightSourceStart,
  };
  const leftClip: StudioClip = {
    ...clip,
    durationInFrames: leftDuration,
  };
  const nextClips: StudioClip[] = [];
  for (const candidate of document.clips) {
    if (candidate.id === clip.id) {
      nextClips.push(leftClip, rightClip);
    } else {
      nextClips.push(candidate);
    }
  }
  const nextTransitions: StudioTransition[] = document.transitions.map(
    (transition) =>
      transition.clipId === clip.id && transition.edge === 'out'
        ? {...transition, clipId: input.newClipId}
        : transition,
  );
  const nextDocument: StudioDocumentContent = {
    ...document,
    clips: nextClips,
    transitions: nextTransitions,
  };
  const editedErrors = validateEditedDocument(nextDocument);
  if (editedErrors.length > 0) {
    return failure(editedErrors);
  }
  return success(nextDocument);
};

export const reorderClip = (
  document: StudioDocumentContent,
  input: ReorderClipInput,
): TimelineResult<StudioDocumentContent> => {
  const validation = validateStudioDocumentContent(document);
  if (!validation.ok) {
    return failure(validation.errors);
  }

  const track = findTrack(document, input.trackId);
  if (track === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${input.trackId}" was not found.`, {
        trackId: input.trackId,
      }),
    ]);
  }
  if (track.locked) {
    return failure([
      makeError('TRACK_LOCKED', `Track "${track.id}" is locked.`, {
        trackId: track.id,
      }),
    ]);
  }
  const clip = findClip(document, input.clipId);
  if (clip === undefined) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${input.clipId}" was not found.`, {
        clipId: input.clipId,
      }),
    ]);
  }
  if (clip.trackId !== track.id) {
    return failure([
      makeError(
        'INVALID_REORDER',
        `Clip "${clip.id}" is not on track "${track.id}".`,
        {clipId: clip.id, trackId: track.id},
      ),
    ]);
  }

  const trackClips = document.clips
    .filter((candidate) => candidate.trackId === track.id)
    .sort((a, b) => {
      const startDiff = a.startFrame - b.startFrame;
      return startDiff !== 0 ? startDiff : compareStrings(a.id, b.id);
    });
  if (
    !Number.isInteger(input.toIndex) ||
    input.toIndex < 0 ||
    input.toIndex >= trackClips.length
  ) {
    return failure([
      makeError(
        'INVALID_REORDER',
        'toIndex must refer to an existing clip index on the track.',
        {clipId: clip.id, trackId: track.id},
      ),
    ]);
  }
  const currentIndex = trackClips.findIndex(
    (candidate) => candidate.id === clip.id,
  );
  if (currentIndex === -1) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${clip.id}" was not found.`, {
        clipId: clip.id,
        trackId: track.id,
      }),
    ]);
  }
  if (currentIndex === input.toIndex) {
    return success(cloneDocumentContent(document));
  }

  const reordered = [...trackClips];
  const [moved] = reordered.splice(currentIndex, 1);
  if (moved === undefined) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${clip.id}" was not found.`, {
        clipId: clip.id,
        trackId: track.id,
      }),
    ]);
  }
  reordered.splice(input.toIndex, 0, moved);

  const anchor = trackClips[0]?.startFrame ?? 0;
  const nextStartById = new Map<string, number>();
  let cursor = anchor;
  for (const orderedClip of reordered) {
    const nextEnd = cursor + orderedClip.durationInFrames;
    // Defensive guard for invalid/corrupted input. A validated non-overlapping
    // track cannot overflow because its original span already fits inside the
    // document duration.
    if (nextEnd > document.durationInFrames) {
      return failure([
        makeError(
          'REORDER_BOUNDARY_OVERFLOW',
          `Reordering track "${track.id}" would end at frame ${nextEnd}, beyond document duration ${document.durationInFrames}.`,
          {clipId: orderedClip.id, trackId: track.id},
        ),
      ]);
    }
    nextStartById.set(orderedClip.id, cursor);
    cursor = nextEnd;
  }

  const nextClips = [...document.clips];
  const targetPositions: number[] = [];
  document.clips.forEach((candidate, index) => {
    if (candidate.trackId === track.id) {
      targetPositions.push(index);
    }
  });
  reordered.forEach((orderedClip, index) => {
    const arrayIndex = targetPositions[index];
    if (arrayIndex === undefined) {
      return;
    }
    nextClips[arrayIndex] = {
      ...orderedClip,
      startFrame: nextStartById.get(orderedClip.id) ?? orderedClip.startFrame,
    };
  });
  const nextDocument: StudioDocumentContent = {
    ...document,
    clips: nextClips,
  };
  const editedErrors = validateEditedDocument(nextDocument);
  if (editedErrors.length > 0) {
    return failure(editedErrors);
  }
  return success(nextDocument);
};

export const removeClip = (
  document: StudioDocumentContent,
  input: RemoveClipInput,
): TimelineResult<StudioDocumentContent> => {
  const validation = validateStudioDocumentContent(document);
  if (!validation.ok) {
    return failure(validation.errors);
  }
  const clip = findClip(document, input.clipId);
  if (clip === undefined) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${input.clipId}" was not found.`, {
        clipId: input.clipId,
      }),
    ]);
  }
  const track = findTrack(document, clip.trackId);
  if (track === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${clip.trackId}" was not found.`, {
        clipId: clip.id,
        trackId: clip.trackId,
      }),
    ]);
  }
  if (track.locked) {
    return failure([
      makeError('TRACK_LOCKED', `Track "${track.id}" is locked.`, {
        clipId: clip.id,
        trackId: track.id,
      }),
    ]);
  }
  const trackScenes = document.clips
    .filter(
      (candidate) =>
        candidate.trackId === clip.trackId && candidate.kind === 'scene',
    )
    .sort((left, right) => {
      const startDiff = left.startFrame - right.startFrame;
      return startDiff !== 0
        ? startDiff
        : compareStrings(left.id, right.id);
    });
  const removedSceneIndex = trackScenes.findIndex(
    (candidate) => candidate.id === clip.id,
  );
  const previousScene =
    clip.kind === 'scene' && removedSceneIndex > 0
      ? trackScenes[removedSceneIndex - 1]
      : undefined;
  const nextScene =
    clip.kind === 'scene' && removedSceneIndex >= 0
      ? trackScenes[removedSceneIndex + 1]
      : undefined;
  const nextDocument: StudioDocumentContent = {
    ...document,
    clips: document.clips.filter((candidate) => candidate.id !== clip.id),
    transitions: document.transitions.filter((transition) => {
      if (transition.clipId === clip.id) {
        return false;
      }
      const kind = resolveStudioTransitionKind(transition.kind);
      if (kind === null || !isInterSceneStudioTransitionKind(kind)) {
        return true;
      }
      if (transition.edge === 'out' && transition.clipId === previousScene?.id) {
        return false;
      }
      if (transition.edge === 'in' && transition.clipId === nextScene?.id) {
        return false;
      }
      return true;
    }),
  };
  const editedErrors = validateEditedDocument(nextDocument);
  if (editedErrors.length > 0) {
    return failure(editedErrors);
  }
  return success(nextDocument);
};

export const setClipTransition = (
  document: StudioDocumentContent,
  input: SetClipTransitionInput,
): TimelineResult<StudioDocumentContent> => {
  const validation = validateStudioDocumentContent(document);
  if (!validation.ok) {
    return failure(validation.errors);
  }
  const clip = findClip(document, input.clipId);
  if (clip === undefined) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${input.clipId}" was not found.`, {
        clipId: input.clipId,
      }),
    ]);
  }
  const track = findTrack(document, clip.trackId);
  if (track === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${clip.trackId}" was not found.`, {
        clipId: clip.id,
        trackId: clip.trackId,
      }),
    ]);
  }
  if (track.locked) {
    return failure([
      makeError('TRACK_LOCKED', `Track "${track.id}" is locked.`, {
        clipId: clip.id,
        trackId: track.id,
      }),
    ]);
  }
  if (input.edge !== 'in' && input.edge !== 'out') {
    return failure([
      makeError('INVALID_TRANSITION', 'Transition edge must be "in" or "out".', {
        clipId: clip.id,
        reason: 'INVALID_TRANSITION_EDGE',
      }),
    ]);
  }
  if (!isStudioTransitionKind(input.kind)) {
    return failure([
      makeError(
        'INVALID_TRANSITION',
        `Unsupported transition kind "${String(input.kind)}".`,
        {clipId: clip.id, reason: 'INVALID_TRANSITION_KIND'},
      ),
    ]);
  }
  const resolvedKind = resolveStudioTransitionKind(input.kind);
  if (resolvedKind === null) {
    return failure([
      makeError('INVALID_TRANSITION', 'Unsupported transition kind.', {
        clipId: clip.id,
        reason: 'INVALID_TRANSITION_KIND',
      }),
    ]);
  }
  if (resolvedKind === 'cut') {
    return removeClipTransition(document, {
      clipId: clip.id,
      edge: input.edge,
    });
  }
  if (!isIntegerInRange(input.durationInFrames, 1, MAX_TIMELINE_FRAME)) {
    return failure([
      makeError(
        'INVALID_TRANSITION',
        'Transition duration must be a positive integer within bounds.',
        {
          clipId: clip.id,
          edge: input.edge,
          reason: 'INVALID_TRANSITION_DURATION',
        },
      ),
    ]);
  }
  if (
    input.direction !== undefined &&
    !isStudioAnimationDirection(input.direction)
  ) {
    return failure([
      makeError('INVALID_TRANSITION', 'Transition direction is not valid.', {
        clipId: clip.id,
        edge: input.edge,
        reason: 'INVALID_TRANSITION_DIRECTION',
      }),
    ]);
  }
  if (
    input.easing !== undefined &&
    !isStudioAnimationEasing(input.easing)
  ) {
    return failure([
      makeError('INVALID_TRANSITION', 'Transition easing is not valid.', {
        clipId: clip.id,
        edge: input.edge,
        reason: 'INVALID_TRANSITION_EASING',
      }),
    ]);
  }
  const existing = document.transitions.find(
    (transition) =>
      transition.clipId === clip.id && transition.edge === input.edge,
  );
  const existingIds = new Set(
    document.transitions.map((transition) => transition.id),
  );
  let transitionId: string;
  if (input.transitionId !== undefined) {
    if (!isValidId(input.transitionId)) {
      return failure([
        makeError('INVALID_TRANSITION', 'transitionId is not a valid Studio ID.', {
          clipId: clip.id,
          edge: input.edge,
          reason: 'INVALID_TRANSITION_ID',
        }),
      ]);
    }
    const conflicting = document.transitions.find(
      (transition) =>
        transition.id === input.transitionId &&
        !(transition.clipId === clip.id && transition.edge === input.edge),
    );
    if (conflicting !== undefined) {
      return failure([
        makeError(
          'DUPLICATE_TRANSITION_ID',
          `Transition id "${input.transitionId}" already exists.`,
          {
            clipId: clip.id,
            edge: input.edge,
            transitionId: input.transitionId,
            reason: 'DUPLICATE_TRANSITION_ID',
          },
        ),
      ]);
    }
    transitionId = input.transitionId;
  } else if (existing !== undefined) {
    transitionId = existing.id;
  } else {
    transitionId = createUniqueTransitionId(clip.id, input.edge, existingIds);
  }
  const direction = input.direction ?? existing?.direction;
  const easing = input.easing ?? existing?.easing;
  const nextTransition: StudioTransition = {
    id: transitionId,
    clipId: clip.id,
    edge: input.edge,
    kind: resolvedKind,
    durationInFrames: input.durationInFrames,
    ...(direction !== undefined ? {direction} : {}),
    ...(easing !== undefined ? {easing} : {}),
  };
  const nextTransitions = existing === undefined
    ? [...document.transitions, nextTransition]
    : document.transitions.map((transition) =>
        transition.clipId === clip.id && transition.edge === input.edge
          ? nextTransition
          : transition,
      );
  const nextDocument: StudioDocumentContent = {
    ...document,
    transitions: nextTransitions,
  };
  const edited = validateStudioDocumentContent(nextDocument);
  if (!edited.ok) {
    return failure(edited.errors);
  }
  return success(nextDocument);
};

export const removeClipTransition = (
  document: StudioDocumentContent,
  input: RemoveClipTransitionInput,
): TimelineResult<StudioDocumentContent> => {
  const validation = validateStudioDocumentContent(document);
  if (!validation.ok) {
    return failure(validation.errors);
  }
  const clip = findClip(document, input.clipId);
  if (clip === undefined) {
    return failure([
      makeError('CLIP_NOT_FOUND', `Clip "${input.clipId}" was not found.`, {
        clipId: input.clipId,
      }),
    ]);
  }
  const track = findTrack(document, clip.trackId);
  if (track === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${clip.trackId}" was not found.`, {
        clipId: clip.id,
        trackId: clip.trackId,
      }),
    ]);
  }
  if (track.locked) {
    return failure([
      makeError('TRACK_LOCKED', `Track "${track.id}" is locked.`, {
        clipId: clip.id,
        trackId: track.id,
      }),
    ]);
  }
  const nextDocument: StudioDocumentContent = {
    ...document,
    transitions: document.transitions.filter(
      (transition) =>
        !(transition.clipId === clip.id && transition.edge === input.edge),
    ),
  };
  const edited = validateStudioDocumentContent(nextDocument);
  if (!edited.ok) {
    return failure(edited.errors);
  }
  return success(nextDocument);
};

export const updateTrackState = (
  document: StudioDocumentContent,
  input: UpdateTrackStateInput,
): TimelineResult<StudioDocumentContent> => {
  const validation = validateStudioDocumentContent(document);
  if (!validation.ok) {
    return failure(validation.errors);
  }
  const track = findTrack(document, input.trackId);
  if (track === undefined) {
    return failure([
      makeError('TRACK_NOT_FOUND', `Track "${input.trackId}" was not found.`, {
        trackId: input.trackId,
      }),
    ]);
  }
  if (
    input.locked === undefined &&
    input.hidden === undefined &&
    input.muted === undefined &&
    input.name === undefined
  ) {
    return failure([
      makeError('INVALID_TRACK', 'At least one track field must be provided.', {
        trackId: input.trackId,
      }),
    ]);
  }
  if (input.name !== undefined && !isNonEmptyString(input.name)) {
    return failure([
      makeError('INVALID_TRACK', 'Track name must be non-empty.', {
        trackId: input.trackId,
        path: 'name',
      }),
    ]);
  }
  const nextTrack: StudioTrack = {
    ...track,
    ...(input.locked !== undefined ? {locked: input.locked} : {}),
    ...(input.hidden !== undefined ? {hidden: input.hidden} : {}),
    ...(input.muted !== undefined ? {muted: input.muted} : {}),
    ...(input.name !== undefined ? {name: input.name} : {}),
  };
  const nextDocument: StudioDocumentContent = {
    ...document,
    tracks: document.tracks.map((candidate) =>
      candidate.id === track.id ? nextTrack : candidate,
    ),
  };
  const editedErrors = validateEditedDocument(nextDocument);
  if (editedErrors.length > 0) {
    return failure(editedErrors);
  }
  return success(nextDocument);
};
