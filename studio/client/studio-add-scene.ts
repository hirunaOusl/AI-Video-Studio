import type {
  StudioClip,
  StudioDocumentContent,
  StudioScene,
  StudioTrack,
} from '../shared/studio-document';
import {isValidStudioImageAssetPath} from '../shared/assets';
import {isValidStudioSlug} from '../shared/slug';
import {validateStudioDocumentContent} from '../shared/studio-timeline';
import {
  getStudioScenePropMetadata,
  validateStudioScenePropsAgainstMetadata,
} from './studio-scene-props';

export const ADDABLE_SCENE_IDS = [
  'hook',
  'title',
  'text',
  'image',
  'split-screen',
  'comparison',
  'timeline',
  'quote',
  'statistics',
  'cta',
] as const;

export type AddableSceneId = (typeof ADDABLE_SCENE_IDS)[number];

export type AddableSceneDefinition = {
  readonly id: AddableSceneId;
  readonly label: string;
  readonly description: string;
  readonly slot: string;
  readonly defaultTitle: string;
  readonly durationInFrames: number;
  readonly props: Readonly<Record<string, unknown>>;
};

const MAX_SCENES = 1000;
const MAX_TRACKS = 64;
const MAX_CLIPS = 10000;
const MAX_FRAME = 2147483647;

const defaultDefinitions: Readonly<
  Record<AddableSceneId, AddableSceneDefinition>
> = {
  hook: {
    id: 'hook',
    label: 'Hook',
    description: 'Opening statement with eyebrow, headline, and supporting line.',
    slot: 'hook',
    defaultTitle: 'Hook',
    durationInFrames: 150,
    props: {
      eyebrow: 'NEW SCENE',
      headline: 'Add your hook headline',
      support: 'Support the hook with one clear, concise line.',
    },
  },
  title: {
    id: 'title',
    label: 'Title',
    description: 'Centered title card with optional eyebrow and subtitle.',
    slot: 'hook',
    defaultTitle: 'Title Card',
    durationInFrames: 120,
    props: {
      eyebrow: 'NEW SCENE',
      title: 'Add a title',
      subtitle: 'Add optional supporting context.',
    },
  },
  text: {
    id: 'text',
    label: 'Text',
    description: 'Editorial heading, body copy, and bullets.',
    slot: 'problem',
    defaultTitle: 'Text',
    durationInFrames: 180,
    props: {
      eyebrow: 'NEW SCENE',
      heading: 'Add a heading',
      body: 'Write a concise explanation for this scene.',
      bullets: ['First point', 'Second point'],
    },
  },
  image: {
    id: 'image',
    label: 'Image',
    description: 'Local project image panel with optional title and caption.',
    slot: 'proof',
    defaultTitle: 'Image',
    durationInFrames: 150,
    props: {
      alt: 'Add an image',
      eyebrow: 'NEW SCENE',
      title: 'Add a title',
      caption: 'Describe this image.',
      fit: 'cover',
      positionX: 50,
      positionY: 50,
      scale: 1,
      cropTop: 0,
      cropRight: 0,
      cropBottom: 0,
      cropLeft: 0,
    },
  },
  'split-screen': {
    id: 'split-screen',
    label: 'Split screen',
    description: 'Two side-by-side panels for parallel ideas.',
    slot: 'solution',
    defaultTitle: 'Split Screen',
    durationInFrames: 180,
    props: {
      eyebrow: 'NEW SCENE',
      heading: 'Compare two ideas',
      left: {title: 'Left panel', body: 'Describe the first option.'},
      right: {title: 'Right panel', body: 'Describe the second option.'},
    },
  },
  comparison: {
    id: 'comparison',
    label: 'Comparison',
    description: 'Two labeled option columns with bullet points.',
    slot: 'solution',
    defaultTitle: 'Comparison',
    durationInFrames: 180,
    props: {
      eyebrow: 'NEW SCENE',
      heading: 'Compare the options',
      left: {
        label: 'OPTION A',
        title: 'First option',
        points: ['First point', 'Second point'],
      },
      right: {
        label: 'OPTION B',
        title: 'Second option',
        points: ['First point', 'Second point'],
      },
    },
  },
  timeline: {
    id: 'timeline',
    label: 'Timeline',
    description: 'Horizontal sequence of steps with connecting line.',
    slot: 'solution',
    defaultTitle: 'Timeline',
    durationInFrames: 180,
    props: {
      eyebrow: 'NEW SCENE',
      heading: 'Show a sequence',
      steps: [
        {
          label: 'STEP 1',
          title: 'First step',
          description: 'Describe the first step.',
        },
        {
          label: 'STEP 2',
          title: 'Second step',
          description: 'Describe the second step.',
        },
      ],
    },
  },
  quote: {
    id: 'quote',
    label: 'Quote',
    description: 'Centered pull quote with attribution and optional role.',
    slot: 'proof',
    defaultTitle: 'Quote',
    durationInFrames: 150,
    props: {
      eyebrow: 'NEW SCENE',
      quote: 'Add a memorable quote here.',
      attribution: 'Attribution',
      role: 'Role',
    },
  },
  statistics: {
    id: 'statistics',
    label: 'Statistics',
    description: 'One to three metric cards with values and labels.',
    slot: 'proof',
    defaultTitle: 'Statistics',
    durationInFrames: 180,
    props: {
      eyebrow: 'NEW SCENE',
      heading: 'Show key numbers',
      stats: [
        {value: '100%', label: 'First metric'},
        {value: '2x', label: 'Second metric'},
      ],
    },
  },
  cta: {
    id: 'cta',
    label: 'Call to action',
    description: 'Centered call to action with support text and action label.',
    slot: 'cta',
    defaultTitle: 'Call to Action',
    durationInFrames: 150,
    props: {
      eyebrow: 'NEW SCENE',
      headline: 'Add your call to action',
      support: 'Tell the viewer exactly what to do next.',
      action: 'Take action',
    },
  },
};

export const ADDABLE_SCENE_DEFINITIONS: readonly AddableSceneDefinition[] =
  ADDABLE_SCENE_IDS.map((id) => defaultDefinitions[id]);

export const getAddableSceneDefinition = (
  sceneType: unknown,
): AddableSceneDefinition | null => {
  if (typeof sceneType !== 'string') {
    return null;
  }
  return Object.hasOwn(defaultDefinitions, sceneType)
    ? defaultDefinitions[sceneType as AddableSceneId]
    : null;
};

export type AddSceneInsertionMode = 'append' | 'playhead';

export type AddSceneInput = {
  readonly sceneType: string;
  readonly title?: string;
  readonly durationInFrames?: number;
  readonly imageSrc?: string;
  readonly insertionMode?: AddSceneInsertionMode;
  readonly playheadFrame?: number;
};

export type AddSceneFailureCode =
  | 'INVALID_SCENE_INPUT'
  | 'INVALID_SCENE_TYPE'
  | 'INVALID_SCENE_DATA'
  | 'INVALID_PROJECT_SLUG'
  | 'IMAGE_ASSET_REQUIRED'
  | 'INSERTION_CONFLICT'
  | 'SCENE_LIMIT_REACHED'
  | 'TRACK_LIMIT_REACHED'
  | 'CLIP_LIMIT_REACHED'
  | 'TIMELINE_FRAME_LIMIT'
  | 'INVALID_SCENE_DOCUMENT';

export type AddSceneResult =
  | {
      readonly ok: true;
      readonly document: StudioDocumentContent;
      readonly scene: StudioScene;
      readonly clip: StudioClip;
      readonly sceneId: string;
      readonly clipId: string;
      readonly trackId: string;
      readonly startFrame: number;
      readonly documentDurationInFrames: number;
    }
  | {
      readonly ok: false;
      readonly code: AddSceneFailureCode;
      readonly message: string;
    };

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const cloneValue = <T>(value: T): T => {
  return JSON.parse(JSON.stringify(value)) as T;
};

const compareStrings = (left: string, right: string): number => {
  return left < right ? -1 : left > right ? 1 : 0;
};

export const createUniqueStudioId = (
  base: string,
  existingIds: ReadonlySet<string>,
): string => {
  const safeBase = base.replace(/[^A-Za-z0-9_-]/g, '_');
  const candidateBase = /^[A-Za-z]/.test(safeBase) ? safeBase : `id_${safeBase}`;
  const firstCandidate = candidateBase.slice(0, 100);
  if (!existingIds.has(firstCandidate)) {
    return firstCandidate;
  }
  let suffix = 2;
  while (true) {
    const suffixText = `_${suffix}`;
    const candidate = `${candidateBase.slice(0, 100 - suffixText.length)}${suffixText}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
    suffix += 1;
  }
};

const parseAddInput = (
  input: unknown,
):
  | {
      readonly ok: true;
      readonly definition: AddableSceneDefinition;
      readonly title: string;
      readonly durationInFrames: number;
      readonly imageSrc?: string;
      readonly insertionMode: AddSceneInsertionMode;
      readonly playheadFrame?: number;
    }
  | {readonly ok: false; readonly code: AddSceneFailureCode; readonly message: string} => {
  let sceneType: unknown;
  let titleOverride: unknown;
  let durationOverride: unknown;
  let imageSrcOverride: unknown;
  let insertionModeOverride: unknown;
  let playheadOverride: unknown;
  if (typeof input === 'string') {
    sceneType = input;
  } else if (isRecord(input)) {
    const allowedKeys = new Set([
      'sceneType',
      'title',
      'durationInFrames',
      'imageSrc',
      'insertionMode',
      'playheadFrame',
    ]);
    if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
      return {
        ok: false,
        code: 'INVALID_SCENE_INPUT',
        message: 'Add scene request contains an unexpected field.',
      };
    }
    sceneType = input.sceneType;
    titleOverride = input.title;
    durationOverride = input.durationInFrames;
    imageSrcOverride = input.imageSrc;
    insertionModeOverride = input.insertionMode;
    playheadOverride = input.playheadFrame;
  } else {
    return {
      ok: false,
      code: 'INVALID_SCENE_INPUT',
      message: 'Add scene request must be a scene type or input object.',
    };
  }

  const definition = getAddableSceneDefinition(sceneType);
  if (definition === null) {
    return {
      ok: false,
      code: 'INVALID_SCENE_TYPE',
      message: `Unsupported reusable scene type "${String(sceneType)}".`,
    };
  }

  let title = definition.defaultTitle;
  if (titleOverride !== undefined) {
    if (typeof titleOverride !== 'string') {
      return {
        ok: false,
        code: 'INVALID_SCENE_DATA',
        message: 'Scene title must be a string.',
      };
    }
    const trimmed = titleOverride.trim();
    if (trimmed.length === 0 || trimmed.length > 100) {
      return {
        ok: false,
        code: 'INVALID_SCENE_DATA',
        message: 'Scene title must be non-empty and 100 characters or fewer.',
      };
    }
    title = trimmed;
  }

  let durationInFrames = definition.durationInFrames;
  if (durationOverride !== undefined) {
    if (
      typeof durationOverride !== 'number' ||
      !Number.isInteger(durationOverride) ||
      durationOverride < 1 ||
      durationOverride > MAX_FRAME
    ) {
      return {
        ok: false,
        code: 'INVALID_SCENE_DATA',
        message: 'Scene duration must be a positive integer within bounds.',
      };
    }
    durationInFrames = durationOverride;
  }

  let imageSrc: string | undefined;
  if (imageSrcOverride !== undefined) {
    if (typeof imageSrcOverride !== 'string') {
      return {
        ok: false,
        code: 'INVALID_SCENE_DATA',
        message: 'Scene image source must be a local project image path string.',
      };
    }
    if (definition.id !== 'image') {
      return {
        ok: false,
        code: 'INVALID_SCENE_DATA',
        message: 'imageSrc can only be supplied for image scenes.',
      };
    }
    imageSrc = imageSrcOverride;
  }

  let insertionMode: AddSceneInsertionMode = 'append';
  if (insertionModeOverride !== undefined) {
    if (
      insertionModeOverride !== 'append' &&
      insertionModeOverride !== 'playhead'
    ) {
      return {
        ok: false,
        code: 'INVALID_SCENE_DATA',
        message: 'Scene insertion mode must be "append" or "playhead".',
      };
    }
    insertionMode = insertionModeOverride;
  }
  let playheadFrame: number | undefined;
  if (playheadOverride !== undefined) {
    if (
      typeof playheadOverride !== 'number' ||
      !Number.isInteger(playheadOverride) ||
      playheadOverride < 0 ||
      playheadOverride > MAX_FRAME
    ) {
      return {
        ok: false,
        code: 'INVALID_SCENE_DATA',
        message: 'Playhead frame must be a non-negative integer within bounds.',
      };
    }
    playheadFrame = playheadOverride;
  }
  if (insertionMode === 'playhead' && playheadFrame === undefined) {
    return {
      ok: false,
      code: 'INVALID_SCENE_DATA',
      message: 'Playhead insertion requires a valid playhead frame.',
    };
  }

  return {
    ok: true,
    definition,
    title,
    durationInFrames,
    ...(imageSrc !== undefined ? {imageSrc} : {}),
    insertionMode,
    ...(playheadFrame !== undefined ? {playheadFrame} : {}),
  };
};

export const addSceneToStudioDocument = (
  document: StudioDocumentContent,
  input: unknown,
): AddSceneResult => {
  const parsed = parseAddInput(input);
  if (!parsed.ok) {
    return parsed;
  }
  if (!isValidStudioSlug(document.projectSlug)) {
    return {
      ok: false,
      code: 'INVALID_PROJECT_SLUG',
      message: 'The Studio document project slug is not valid.',
    };
  }
  if (document.scenes.length >= MAX_SCENES) {
    return {
      ok: false,
      code: 'SCENE_LIMIT_REACHED',
      message: `Studio documents can contain at most ${MAX_SCENES} scenes.`,
    };
  }
  if (document.clips.length >= MAX_CLIPS) {
    return {
      ok: false,
      code: 'CLIP_LIMIT_REACHED',
      message: `Studio documents can contain at most ${MAX_CLIPS} clips.`,
    };
  }

  const existingSceneIds = new Set(document.scenes.map((scene) => scene.id));
  const existingClipIds = new Set(document.clips.map((clip) => clip.id));
  const existingTrackIds = new Set(document.tracks.map((track) => track.id));
  const comparisonBase = `scene_${parsed.definition.id.replace(/[^A-Za-z0-9]+/g, '_')}`;
  const sceneId = createUniqueStudioId(comparisonBase, existingSceneIds);
  const clipId = createUniqueStudioId(`clip_${sceneId}`, existingClipIds);

  const sortedTracks = [...document.tracks].sort((left, right) => {
    const orderDiff = left.order - right.order;
    return orderDiff !== 0 ? orderDiff : compareStrings(left.id, right.id);
  });
  const videoTracks = sortedTracks.filter((track) => track.kind === 'video');
  let targetTrack: StudioTrack | null =
    videoTracks.find((track) => !track.locked && !track.hidden) ??
    videoTracks.find((track) => !track.locked) ??
    null;
  let nextTracks = [...document.tracks];
  if (targetTrack === null) {
    if (document.tracks.length >= MAX_TRACKS) {
      return {
        ok: false,
        code: 'TRACK_LIMIT_REACHED',
        message: `Studio documents can contain at most ${MAX_TRACKS} tracks.`,
      };
    }
    const trackId = createUniqueStudioId('track_video', existingTrackIds);
    const nextOrder =
      document.tracks.reduce((maximum, track) => Math.max(maximum, track.order), -1) + 1;
    targetTrack = {
      id: trackId,
      kind: 'video',
      name:
        videoTracks.length === 0
          ? 'Main video'
          : `Video ${videoTracks.length + 1}`,
      order: nextOrder,
      locked: false,
      hidden: false,
      muted: false,
    };
    nextTracks.push(targetTrack);
  }

  const trackClips = document.clips.filter(
    (clip) => clip.trackId === targetTrack.id,
  );
  const playheadFrame = parsed.playheadFrame ?? 0;
  let startFrame: number;
  let nextClips = [...document.clips];
  let sceneInsertIndex = document.scenes.length;
  if (parsed.insertionMode === 'playhead') {
    if (targetTrack.kind !== 'video' || targetTrack.locked) {
      return {
        ok: false,
        code: 'INSERTION_CONFLICT',
        message: 'The selected video track is locked or unavailable for insertion.',
      };
    }
    startFrame = playheadFrame;
    const insertionEnd = startFrame + parsed.durationInFrames;
    if (!Number.isSafeInteger(insertionEnd) || insertionEnd > MAX_FRAME) {
      return {
        ok: false,
        code: 'TIMELINE_FRAME_LIMIT',
        message: 'Adding this scene would exceed the maximum timeline frame limit.',
      };
    }
    const spansPlayhead = trackClips.find(
      (clip) =>
        clip.startFrame < startFrame &&
        clip.startFrame + clip.durationInFrames > startFrame,
    );
    if (spansPlayhead !== undefined) {
      return {
        ok: false,
        code: 'INSERTION_CONFLICT',
        message: `Playhead frame ${startFrame} falls inside clip "${spansPlayhead.id}". Move the playhead to a clip boundary or append the scene to the end.`,
      };
    }
    const overlaps = trackClips.filter(
      (clip) =>
        startFrame < clip.startFrame + clip.durationInFrames &&
        clip.startFrame < insertionEnd,
    );
    if (overlaps.length > 0) {
      const clipsToShift = document.clips.filter(
        (clip) => clip.startFrame >= startFrame,
      );
      const lockedTrackIds = new Set(
        document.tracks
          .filter((track) => track.locked)
          .map((track) => track.id),
      );
      const lockedClip = clipsToShift.find((clip) =>
        lockedTrackIds.has(clip.trackId),
      );
      if (lockedClip !== undefined) {
        return {
          ok: false,
          code: 'INSERTION_CONFLICT',
          message: `Cannot insert at the playhead because shifting clips on locked track "${lockedClip.trackId}" is not allowed. Unlock the track or append the scene to the end.`,
        };
      }
      nextClips = document.clips.map((clip) =>
        clip.startFrame >= startFrame
          ? {
              ...clip,
              startFrame: clip.startFrame + parsed.durationInFrames,
            }
          : clip,
      );
    }
    const nextClipOnTrack = [...trackClips]
      .filter((clip) => clip.kind === 'scene' && clip.startFrame >= startFrame)
      .sort((left, right) => {
        const startDiff = left.startFrame - right.startFrame;
        return startDiff !== 0 ? startDiff : compareStrings(left.id, right.id);
      })[0];
    if (nextClipOnTrack !== undefined) {
      const nextSceneIndex = document.scenes.findIndex(
        (scene) => scene.id === nextClipOnTrack.refId,
      );
      if (nextSceneIndex >= 0) {
        sceneInsertIndex = nextSceneIndex;
      }
    }
  } else {
    startFrame = trackClips.reduce(
      (maximum, clip) =>
        Math.max(maximum, clip.startFrame + clip.durationInFrames),
      0,
    );
  }
  const endFrame = startFrame + parsed.durationInFrames;
  if (!Number.isSafeInteger(endFrame) || endFrame > MAX_FRAME) {
    return {
      ok: false,
      code: 'TIMELINE_FRAME_LIMIT',
      message: 'Adding this scene would exceed the maximum timeline frame limit.',
    };
  }
  const documentDurationInFrames = Math.max(
    document.durationInFrames,
    endFrame,
    ...nextClips.map((clip) => clip.startFrame + clip.durationInFrames),
  );
  if (documentDurationInFrames > MAX_FRAME) {
    return {
      ok: false,
      code: 'TIMELINE_FRAME_LIMIT',
      message: 'Adding this scene would exceed the maximum document duration.',
    };
  }

  const props = cloneValue(parsed.definition.props) as Record<string, unknown>;
  if (parsed.definition.id === 'image') {
    if (
      parsed.imageSrc !== undefined &&
      !isValidStudioImageAssetPath(parsed.imageSrc, document.projectSlug)
    ) {
      return {
        ok: false,
        code: 'INVALID_SCENE_DATA',
        message: `Image scene source must be a local project image path under projects/${document.projectSlug}/.`,
      };
    }
    const existingImageSrc = document.scenes
      .map((scene) => scene.props.src)
      .find(
        (value): value is string =>
          typeof value === 'string' &&
          isValidStudioImageAssetPath(value, document.projectSlug),
      );
    const chosenSrc = parsed.imageSrc ?? existingImageSrc;
    if (chosenSrc === undefined) {
      return {
        ok: false,
        code: 'IMAGE_ASSET_REQUIRED',
        message: `Image scenes require an existing local project image asset. Import or select an image in the Asset Manager first (under projects/${document.projectSlug}/), then add the image scene.`,
      };
    }
    props.src = chosenSrc;
  }

  const metadata = getStudioScenePropMetadata(parsed.definition.id);
  if (metadata === null) {
    return {
      ok: false,
      code: 'INVALID_SCENE_TYPE',
      message: `Scene type "${parsed.definition.id}" has no props metadata.`,
    };
  }
  const propIssues = validateStudioScenePropsAgainstMetadata(
    metadata,
    props,
    document.projectSlug,
  );
  if (propIssues.length > 0) {
    return {
      ok: false,
      code: 'INVALID_SCENE_DATA',
      message: propIssues[0]?.message ?? 'Default scene props are invalid.',
    };
  }

  const scene: StudioScene = {
    id: sceneId,
    component: parsed.definition.id,
    slot: parsed.definition.slot,
    title: parsed.title,
    durationInFrames: parsed.durationInFrames,
    props,
  };
  const clip: StudioClip = {
    id: clipId,
    trackId: targetTrack.id,
    kind: 'scene',
    refId: sceneId,
    startFrame,
    durationInFrames: parsed.durationInFrames,
    sourceStartFrame: 0,
  };
  const nextScenes = [...document.scenes];
  nextScenes.splice(sceneInsertIndex, 0, scene);
  const nextDocument: StudioDocumentContent = {
    ...document,
    durationInFrames: documentDurationInFrames,
    scenes: nextScenes,
    tracks: nextTracks,
    clips: [...nextClips, clip],
  };
  const validation = validateStudioDocumentContent(nextDocument);
  if (!validation.ok) {
    return {
      ok: false,
      code: 'INVALID_SCENE_DOCUMENT',
      message:
        validation.errors[0]?.message ?? 'Added scene document is invalid.',
    };
  }
  return {
    ok: true,
    document: nextDocument,
    scene,
    clip,
    sceneId,
    clipId,
    trackId: targetTrack.id,
    startFrame,
    documentDurationInFrames,
  };
};
