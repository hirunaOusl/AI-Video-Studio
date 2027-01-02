import type {
  StudioAudio,
  StudioClip,
  StudioDocumentContent,
  StudioTrack,
  StudioVoiceover,
} from './studio-document';
import {resolveStudioPreview} from './studio-preview';

/**
 * Pure, browser-safe voiceover document operations. Validation of the final
 * document remains the responsibility of validateStudioDocumentContent.
 */

export const STUDIO_VOICEOVER_TEXT_MAX_LENGTH = 5000;
export const STUDIO_VOICEOVER_SPEED_MIN = 0.5;
export const STUDIO_VOICEOVER_SPEED_MAX = 2;
export const STUDIO_VOICEOVER_PITCH_MIN = -12;
export const STUDIO_VOICEOVER_PITCH_MAX = 12;
export const STUDIO_VOICEOVER_ERROR_MAX_LENGTH = 500;

const PROVIDER_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const VOICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,119}$/;
const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const TIMESTAMP_PATTERN =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?Z$/;
const UNSAFE_TEXT_CONTROL_PATTERN =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const isValidStudioVoiceoverProviderId = (
  value: unknown,
): value is string => typeof value === 'string' && PROVIDER_PATTERN.test(value);

export const isValidStudioVoiceoverVoiceId = (
  value: unknown,
): value is string => typeof value === 'string' && VOICE_ID_PATTERN.test(value);

export const isValidStudioVoiceoverLanguage = (
  value: unknown,
): value is string => typeof value === 'string' && LANGUAGE_PATTERN.test(value);

export const isValidStudioVoiceoverText = (
  value: unknown,
): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= STUDIO_VOICEOVER_TEXT_MAX_LENGTH &&
  !UNSAFE_TEXT_CONTROL_PATTERN.test(value);

export const isValidStudioVoiceoverSpeed = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= STUDIO_VOICEOVER_SPEED_MIN &&
  value <= STUDIO_VOICEOVER_SPEED_MAX;

export const isValidStudioVoiceoverPitch = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= STUDIO_VOICEOVER_PITCH_MIN &&
  value <= STUDIO_VOICEOVER_PITCH_MAX;

export const isValidStudioVoiceoverTimestamp = (
  value: unknown,
): value is string =>
  typeof value === 'string' &&
  TIMESTAMP_PATTERN.test(value) &&
  Number.isFinite(Date.parse(value));

/** Produces a short, printable, single-line safe error string for documents. */
export const toSafeStudioVoiceoverError = (
  message: unknown,
  fallback = 'Voiceover generation failed safely.',
): string => {
  const raw = typeof message === 'string' ? message : '';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const text = cleaned.length > 0 ? cleaned : fallback;
  return text.slice(0, STUDIO_VOICEOVER_ERROR_MAX_LENGTH);
};

const makeUniqueId = (
  prefix: string,
  existing: ReadonlySet<string>,
): string => {
  let index = 1;
  while (existing.has(`${prefix}_${index}`)) {
    index += 1;
  }
  return `${prefix}_${index}`;
};

export type StudioVoiceoverSettings = {
  readonly provider: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly pitch: number;
};

export type StudioVoiceoverMutationFailure = {
  readonly ok: false;
  readonly code:
    | 'VOICEOVER_NOT_FOUND'
    | 'VOICEOVER_INVALID'
    | 'VOICEOVER_SCENE_NOT_FOUND'
    | 'VOICEOVER_SCENE_OUT_OF_RANGE'
    | 'TRACK_LOCKED';
  readonly message: string;
};

export type StudioVoiceoverMutationResult =
  | {readonly ok: true; readonly document: StudioDocumentContent; readonly voiceover: StudioVoiceover}
  | StudioVoiceoverMutationFailure;

const mutationFailure = (
  code: StudioVoiceoverMutationFailure['code'],
  message: string,
): StudioVoiceoverMutationFailure => ({ok: false, code, message});

const withVoiceovers = (
  document: StudioDocumentContent,
  voiceovers: readonly StudioVoiceover[],
): StudioDocumentContent => {
  return {...document, voiceovers};
};

export const findStudioVoiceover = (
  document: StudioDocumentContent,
  voiceoverId: string,
): StudioVoiceover | undefined => {
  return (document.voiceovers ?? []).find(
    (voiceover) => voiceover.id === voiceoverId,
  );
};

export const findPrimaryVoiceoverForScene = (
  document: StudioDocumentContent,
  sceneId: string,
): StudioVoiceover | undefined => {
  const voiceovers = document.voiceovers ?? [];
  return (
    voiceovers.find((voiceover) => voiceover.sceneIds[0] === sceneId) ??
    voiceovers.find((voiceover) => voiceover.sceneIds.includes(sceneId))
  );
};

export const getVoiceoverSceneTitle = (
  document: StudioDocumentContent,
  voiceover: StudioVoiceover,
): string => {
  const primaryScene = document.scenes.find(
    (scene) => scene.id === voiceover.sceneIds[0],
  );
  return primaryScene?.title ?? 'Narration';
};

export const createStudioVoiceoverDraft = (
  document: StudioDocumentContent,
  input: StudioVoiceoverSettings & {
    readonly sceneIds: readonly string[];
    readonly text: string;
    readonly now: string;
    readonly id?: string;
  },
): StudioVoiceoverMutationResult => {
  if (!isValidStudioVoiceoverText(input.text)) {
    return mutationFailure(
      'VOICEOVER_INVALID',
      'Narration text must be non-empty and within the supported length.',
    );
  }
  if (
    !isValidStudioVoiceoverProviderId(input.provider) ||
    !isValidStudioVoiceoverVoiceId(input.voiceId) ||
    !isValidStudioVoiceoverLanguage(input.language) ||
    !isValidStudioVoiceoverSpeed(input.speed) ||
    !isValidStudioVoiceoverPitch(input.pitch)
  ) {
    return mutationFailure(
      'VOICEOVER_INVALID',
      'Narration provider, voice, language, speed, or pitch is not valid.',
    );
  }
  if (!isValidStudioVoiceoverTimestamp(input.now)) {
    return mutationFailure('VOICEOVER_INVALID', 'Timestamp is not valid.');
  }
  const sceneIds = [...new Set(input.sceneIds)];
  if (sceneIds.length === 0) {
    return mutationFailure(
      'VOICEOVER_INVALID',
      'Narration must be associated with at least one scene.',
    );
  }
  const knownSceneIds = new Set(document.scenes.map((scene) => scene.id));
  for (const sceneId of sceneIds) {
    if (!knownSceneIds.has(sceneId)) {
      return mutationFailure(
        'VOICEOVER_SCENE_NOT_FOUND',
        `Scene "${sceneId}" was not found.`,
      );
    }
  }
  const existingIds = new Set(
    (document.voiceovers ?? []).map((voiceover) => voiceover.id),
  );
  if (input.id !== undefined) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(input.id)) {
      return mutationFailure('VOICEOVER_INVALID', 'Narration id is not valid.');
    }
    if (existingIds.has(input.id)) {
      return mutationFailure(
        'VOICEOVER_INVALID',
        `Narration id "${input.id}" already exists.`,
      );
    }
  }
  const id = input.id ?? makeUniqueId('vo', existingIds);
  const voiceover: StudioVoiceover = {
    id,
    text: input.text,
    provider: input.provider,
    voiceId: input.voiceId,
    language: input.language,
    speed: input.speed,
    pitch: input.pitch,
    sceneIds,
    status: 'draft',
    createdAt: input.now,
    updatedAt: input.now,
  };
  return {
    ok: true,
    document: withVoiceovers(document, [...(document.voiceovers ?? []), voiceover]),
    voiceover,
  };
};

export type StudioVoiceoverDraftPatch = {
  readonly text?: string;
  readonly provider?: string;
  readonly voiceId?: string;
  readonly language?: string;
  readonly speed?: number;
  readonly pitch?: number;
  readonly now: string;
};

export const updateStudioVoiceoverDraft = (
  document: StudioDocumentContent,
  voiceoverId: string,
  patch: StudioVoiceoverDraftPatch,
): StudioVoiceoverMutationResult => {
  const voiceovers = document.voiceovers ?? [];
  const existing = voiceovers.find((voiceover) => voiceover.id === voiceoverId);
  if (existing === undefined) {
    return mutationFailure(
      'VOICEOVER_NOT_FOUND',
      `Narration "${voiceoverId}" was not found.`,
    );
  }
  if (!isValidStudioVoiceoverTimestamp(patch.now)) {
    return mutationFailure('VOICEOVER_INVALID', 'Timestamp is not valid.');
  }
  const nextText = patch.text ?? existing.text;
  if (!isValidStudioVoiceoverText(nextText)) {
    return mutationFailure(
      'VOICEOVER_INVALID',
      'Narration text must be non-empty and within the supported length.',
    );
  }
  let next: StudioVoiceover;
  if (existing.status === 'ready') {
    // Keep the existing generated audio linked until the user regenerates.
    next = {
      ...existing,
      text: nextText,
      updatedAt: patch.now,
    };
  } else {
    const candidate: StudioVoiceover = {
      ...existing,
      text: nextText,
      provider: patch.provider ?? existing.provider,
      voiceId: patch.voiceId ?? existing.voiceId,
      language: patch.language ?? existing.language,
      speed: patch.speed ?? existing.speed,
      pitch: patch.pitch ?? existing.pitch,
      status: 'draft',
      updatedAt: patch.now,
    };
    const {error: _error, ...withoutError} = candidate;
    next = withoutError;
  }
  if (
    !isValidStudioVoiceoverProviderId(next.provider) ||
    !isValidStudioVoiceoverVoiceId(next.voiceId) ||
    !isValidStudioVoiceoverLanguage(next.language) ||
    !isValidStudioVoiceoverSpeed(next.speed) ||
    !isValidStudioVoiceoverPitch(next.pitch)
  ) {
    return mutationFailure(
      'VOICEOVER_INVALID',
      'Narration provider, voice, language, speed, or pitch is not valid.',
    );
  }
  const nextVoiceovers = voiceovers.map((voiceover) =>
    voiceover.id === voiceoverId ? next : voiceover,
  );
  return {
    ok: true,
    document: withVoiceovers(document, nextVoiceovers),
    voiceover: next,
  };
};

export const deleteStudioVoiceover = (
  document: StudioDocumentContent,
  voiceoverId: string,
): StudioVoiceoverMutationResult => {
  const voiceovers = document.voiceovers ?? [];
  const existing = voiceovers.find((voiceover) => voiceover.id === voiceoverId);
  if (existing === undefined) {
    return mutationFailure(
      'VOICEOVER_NOT_FOUND',
      `Narration "${voiceoverId}" was not found.`,
    );
  }
  const audioId = existing.audioId;
  const relatedClips =
    audioId === undefined
      ? []
      : document.clips.filter(
          (clip) => clip.kind === 'audio' && clip.refId === audioId,
        );
  const relatedTrackIds = new Set(relatedClips.map((clip) => clip.trackId));
  const lockedTrack = document.tracks.find(
    (track) => relatedTrackIds.has(track.id) && track.locked,
  );
  if (lockedTrack !== undefined) {
    return mutationFailure(
      'TRACK_LOCKED',
      `Track "${lockedTrack.name}" is locked. Unlock it before deleting this narration.`,
    );
  }
  const removedClipIds = new Set(relatedClips.map((clip) => clip.id));
  const removedAudioId = audioId;
  const nextAudio =
    removedAudioId === undefined
      ? document.audio
      : document.audio.filter((audio) => audio.id !== removedAudioId);
  const nextClips = document.clips.filter(
    (clip) => !removedClipIds.has(clip.id),
  );
  const usedTrackIds = new Set(nextClips.map((clip) => clip.trackId));
  const nextTracks = document.tracks.filter((track) => {
    if (track.kind !== 'audio' || usedTrackIds.has(track.id)) {
      return true;
    }
    // Only remove empty audio tracks that belonged to the deleted narration.
    return !relatedTrackIds.has(track.id) || track.locked;
  });
  const nextTransitions =
    removedClipIds.size === 0
      ? document.transitions
      : document.transitions.filter(
          (transition) => !removedClipIds.has(transition.clipId),
        );
  const nextVoiceovers = voiceovers.filter(
    (voiceover) => voiceover.id !== voiceoverId,
  );
  const nextDocument: StudioDocumentContent = {
    ...document,
    audio: nextAudio,
    tracks: nextTracks,
    clips: nextClips,
    transitions: nextTransitions,
    ...(nextVoiceovers.length > 0 || document.voiceovers !== undefined
      ? {voiceovers: nextVoiceovers}
      : {}),
  };
  return {
    ok: true,
    document: nextDocument,
    voiceover: existing,
  };
};

export type StudioVoiceoverGeneratedAsset = {
  readonly path: string;
  readonly relativePath: string;
  readonly name: string;
  readonly sizeBytes?: number;
};

export type StudioVoiceoverApplyGenerationInput = {
  readonly voiceoverId: string;
  readonly asset: StudioVoiceoverGeneratedAsset;
  readonly durationInFrames: number;
  readonly provider: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly pitch: number;
  readonly generatedAt: string;
  readonly now: string;
};

export const applyStudioVoiceoverGeneration = (
  document: StudioDocumentContent,
  input: StudioVoiceoverApplyGenerationInput,
): StudioVoiceoverMutationResult => {
  const voiceovers = document.voiceovers ?? [];
  const existing = voiceovers.find(
    (voiceover) => voiceover.id === input.voiceoverId,
  );
  if (existing === undefined) {
    return mutationFailure(
      'VOICEOVER_NOT_FOUND',
      `Narration "${input.voiceoverId}" was not found.`,
    );
  }
  if (
    !isValidStudioVoiceoverTimestamp(input.generatedAt) ||
    !isValidStudioVoiceoverTimestamp(input.now) ||
    !Number.isInteger(input.durationInFrames) ||
    input.durationInFrames < 1 ||
    !isValidStudioVoiceoverProviderId(input.provider) ||
    !isValidStudioVoiceoverVoiceId(input.voiceId) ||
    !isValidStudioVoiceoverLanguage(input.language) ||
    !isValidStudioVoiceoverSpeed(input.speed) ||
    !isValidStudioVoiceoverPitch(input.pitch)
  ) {
    return mutationFailure(
      'VOICEOVER_INVALID',
      'Generated narration metadata is not valid.',
    );
  }
  const preview = resolveStudioPreview(document);
  const placements = existing.sceneIds.map((sceneId) =>
    preview.scenes.find((placement) => placement.scene.id === sceneId),
  );
  if (placements.some((placement) => placement === undefined)) {
    return mutationFailure(
      'VOICEOVER_SCENE_NOT_FOUND',
      'One or more narration scenes are not placed in the timeline.',
    );
  }
  const startFrame = Math.min(
    ...placements.map((placement) => placement?.startFrame ?? 0),
  );
  if (startFrame >= document.durationInFrames) {
    return mutationFailure(
      'VOICEOVER_SCENE_OUT_OF_RANGE',
      'Narration scene starts beyond the document duration.',
    );
  }
  const sceneTitle = getVoiceoverSceneTitle(document, existing);
  const audioTitle = `Voiceover · ${sceneTitle}`.slice(0, 120);
  const trackName = `Voiceover · ${sceneTitle}`.slice(0, 80);

  let nextAudio: readonly StudioAudio[];
  let nextTracks: readonly StudioTrack[];
  let nextClips: readonly StudioClip[];
  let audioId: string;

  const existingAudio =
    existing.audioId === undefined
      ? undefined
      : document.audio.find((audio) => audio.id === existing.audioId);

  if (existingAudio !== undefined && existing.audioId !== undefined) {
    audioId = existing.audioId;
    const relatedClips = document.clips.filter(
      (clip) => clip.kind === 'audio' && clip.refId === audioId,
    );
    const relatedTrackIds = new Set(relatedClips.map((clip) => clip.trackId));
    const lockedTrack = document.tracks.find(
      (track) => relatedTrackIds.has(track.id) && track.locked,
    );
    if (lockedTrack !== undefined) {
      return mutationFailure(
        'TRACK_LOCKED',
        `Track "${lockedTrack.name}" is locked. Unlock it before regenerating this narration.`,
      );
    }
    nextAudio = document.audio.map((audio) =>
      audio.id === audioId
        ? {
            ...audio,
            src: input.asset.path,
            durationInFrames: input.durationInFrames,
            title: audioTitle,
          }
        : audio,
    );
    nextTracks = document.tracks;
    nextClips = document.clips.map((clip) => {
      if (clip.kind !== 'audio' || clip.refId !== audioId) {
        return clip;
      }
      const remainingAudio =
        input.durationInFrames - clip.sourceStartFrame;
      const remainingDocument =
        document.durationInFrames - clip.startFrame;
      const duration = Math.max(
        1,
        Math.min(clip.durationInFrames, remainingAudio, remainingDocument),
      );
      return {...clip, durationInFrames: duration};
    });
  } else {
    const audioIds = new Set(document.audio.map((audio) => audio.id));
    const trackIds = new Set(document.tracks.map((track) => track.id));
    const clipIds = new Set(document.clips.map((clip) => clip.id));
    audioId = makeUniqueId('voaudio', audioIds);
    const trackId = makeUniqueId('track_vo', trackIds);
    const clipId = makeUniqueId('clip_vo', clipIds);
    const nextOrder =
      document.tracks.reduce(
        (maximum, track) => Math.max(maximum, track.order),
        -1,
      ) + 1;
    const audio: StudioAudio = {
      id: audioId,
      src: input.asset.path,
      durationInFrames: input.durationInFrames,
      title: audioTitle,
      volume: 1,
      fadeInFrames: 0,
      fadeOutFrames: 0,
      loop: false,
    };
    const track: StudioTrack = {
      id: trackId,
      kind: 'audio',
      name: trackName.length > 0 ? trackName : 'Voiceover',
      order: nextOrder,
      locked: false,
      hidden: false,
      muted: false,
    };
    const clipDuration = Math.max(
      1,
      Math.min(
        input.durationInFrames,
        document.durationInFrames - startFrame,
      ),
    );
    const clip: StudioClip = {
      id: clipId,
      trackId,
      kind: 'audio',
      refId: audioId,
      startFrame,
      durationInFrames: clipDuration,
      sourceStartFrame: 0,
    };
    nextAudio = [...document.audio, audio];
    nextTracks = [...document.tracks, track];
    nextClips = [...document.clips, clip];
  }

  const nextVoiceover: StudioVoiceover = {
    ...existing,
    provider: input.provider,
    voiceId: input.voiceId,
    language: input.language,
    speed: input.speed,
    pitch: input.pitch,
    status: 'ready',
    audioId,
    audioAssetPath: input.asset.path,
    durationInFrames: input.durationInFrames,
    generatedAt: input.generatedAt,
    updatedAt: input.now,
  };
  const nextVoiceovers = voiceovers.map((voiceover) =>
    voiceover.id === input.voiceoverId ? nextVoiceover : voiceover,
  );
  const nextDocument: StudioDocumentContent = {
    ...document,
    audio: nextAudio,
    tracks: nextTracks,
    clips: nextClips,
    voiceovers: nextVoiceovers,
  };
  return {ok: true, document: nextDocument, voiceover: nextVoiceover};
};

export const markStudioVoiceoverGenerationFailed = (
  document: StudioDocumentContent,
  voiceoverId: string,
  message: unknown,
  now: string,
): StudioVoiceoverMutationResult => {
  const voiceovers = document.voiceovers ?? [];
  const existing = voiceovers.find((voiceover) => voiceover.id === voiceoverId);
  if (existing === undefined) {
    return mutationFailure(
      'VOICEOVER_NOT_FOUND',
      `Narration "${voiceoverId}" was not found.`,
    );
  }
  if (!isValidStudioVoiceoverTimestamp(now)) {
    return mutationFailure('VOICEOVER_INVALID', 'Timestamp is not valid.');
  }
  if (existing.status === 'ready') {
    // Keep previously generated audio intact and let the UI surface the error.
    return {ok: true, document, voiceover: existing};
  }
  const failed: StudioVoiceover = {
    ...existing,
    status: 'failed',
    error: toSafeStudioVoiceoverError(message),
    updatedAt: now,
  };
  const nextVoiceovers = voiceovers.map((voiceover) =>
    voiceover.id === voiceoverId ? failed : voiceover,
  );
  return {
    ok: true,
    document: withVoiceovers(document, nextVoiceovers),
    voiceover: failed,
  };
};

export const getVoiceoverSettingsFromRecord = (
  voiceover: StudioVoiceover,
): StudioVoiceoverSettings => ({
  provider: voiceover.provider,
  voiceId: voiceover.voiceId,
  language: voiceover.language,
  speed: voiceover.speed,
  pitch: voiceover.pitch,
});

export const isStudioVoiceoverLocked = (
  document: StudioDocumentContent,
  voiceover: StudioVoiceover,
): StudioTrack | undefined => {
  if (voiceover.audioId === undefined) {
    return undefined;
  }
  const audioId = voiceover.audioId;
  const trackIds = new Set(
    document.clips
      .filter((clip) => clip.kind === 'audio' && clip.refId === audioId)
      .map((clip) => clip.trackId),
  );
  return document.tracks.find(
    (track) => trackIds.has(track.id) && track.locked,
  );
};
