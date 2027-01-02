import type {
  StudioDocument,
  StudioDocumentContent,
} from '../shared/studio-document';
import type {
  StudioDocumentResponse,
  StudioDocumentWriteResponse,
} from '../shared/api';
import {isValidStudioSlug} from '../shared/slug';
import {validateStudioDocumentContent} from '../shared/studio-timeline';
import {
  getStudioEditorDraftFieldState,
  parseStudioJsonProperty,
  studioDocumentContentFromDocument,
  validateSceneTitle,
  type StudioEditorDocumentState,
  type StudioEditorDurationDraft,
  type StudioSaveResponseSnapshotApplication,
} from './studio-editor';
import {getStudioDocumentSaveFingerprint} from './studio-autosave';

export const STUDIO_RECOVERY_SCHEMA_VERSION = 1;
export const STUDIO_RECOVERY_STORAGE_KEY_PREFIX =
  'ai-video-studio:studio-recovery:v1:';

const MAX_STUDIO_RECOVERY_REVISION = 2147483647;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export type StudioRecoveryRecord = {
  readonly schemaVersion: 1;
  readonly projectSlug: string;
  readonly savedAt: number;
  readonly baseRevision: number;
  readonly baseHash: string;
  readonly documentContent: StudioDocumentContent;
  readonly jsonDrafts: Readonly<Record<string, string>>;
  readonly durationDraft: StudioEditorDurationDraft | null;
  readonly selectedSceneId: string | null;
};

export type StudioRecoveryStorage = {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
};

export type StudioRecoveryErrorCode =
  | 'INVALID_SLUG'
  | 'INVALID_RECORD'
  | 'STORAGE_UNAVAILABLE'
  | 'STORAGE_ERROR';

export type StudioRecoveryReadResult =
  | {readonly ok: true; readonly record: StudioRecoveryRecord | null}
  | {
      readonly ok: false;
      readonly code: StudioRecoveryErrorCode;
      readonly message: string;
    };

export type StudioRecoveryWriteResult =
  | {readonly ok: true}
  | {
      readonly ok: false;
      readonly code: StudioRecoveryErrorCode;
      readonly message: string;
    };

export type StudioRecoveryRemoveResult =
  | {readonly ok: true}
  | {
      readonly ok: false;
      readonly code: StudioRecoveryErrorCode;
      readonly message: string;
    };

export type StudioRecoveryAdapter = {
  readonly read: (slug: string) => StudioRecoveryReadResult;
  readonly write: (
    slug: string,
    record: StudioRecoveryRecord,
  ) => StudioRecoveryWriteResult;
  readonly remove: (slug: string) => StudioRecoveryRemoveResult;
};

export type StudioRecoveryInspection =
  | {readonly status: 'none'}
  | {
      readonly status: 'redundant' | 'available' | 'conflict';
      readonly record: StudioRecoveryRecord;
    };

export type StudioRecoveryRestoreResult = {
  readonly state: StudioEditorDocumentState;
  readonly jsonDrafts: Readonly<Record<string, string>>;
  readonly jsonErrors: Readonly<Record<string, string>>;
  readonly durationDraft: StudioEditorDurationDraft | null;
};

export type StudioRecoveryPromptState =
  | {readonly status: 'available'; readonly record: StudioRecoveryRecord}
  | {readonly status: 'conflict'; readonly record: StudioRecoveryRecord};

export type StudioRecoveryRevalidationResult =
  | {
      readonly status: 'valid';
      readonly record: StudioRecoveryRecord;
      readonly server: StudioDocumentResponse;
    }
  | {
      readonly status: 'conflict';
      readonly record: StudioRecoveryRecord;
      readonly server: StudioDocumentResponse;
    }
  | {readonly status: 'stale'}
  | {readonly status: 'error'; readonly message: string};

const INVALID_SLUG_MESSAGE = 'The project slug is not valid.';
const INVALID_RECORD_MESSAGE = 'Stored Studio recovery data is invalid.';
const STORAGE_UNAVAILABLE_MESSAGE =
  'Local recovery storage is unavailable.';
const STORAGE_READ_ERROR_MESSAGE =
  'Local recovery storage could not be read safely.';
const STORAGE_WRITE_ERROR_MESSAGE =
  'Local recovery storage could not be written safely.';
const STORAGE_REMOVE_ERROR_MESSAGE =
  'Local recovery storage could not be removed safely.';

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const isPlainRecord = (
  value: unknown,
): value is Record<string, unknown> => {
  if (!isRecord(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const hasExactKeys = (
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
};

const isStringRecord = (value: unknown): value is Record<string, string> => {
  if (!isPlainRecord(value)) {
    return false;
  }
  return Object.entries(value).every(
    ([key, entryValue]) =>
      key.length > 0 && typeof entryValue === 'string',
  );
};

const hasOnlyAllowedKeys = (
  value: Record<string, unknown>,
  allowedKeys: readonly string[],
): boolean => {
  return Object.keys(value).every((key) => allowedKeys.includes(key));
};

const isDurationDraft = (
  value: unknown,
): value is StudioEditorDurationDraft => {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['sceneId', 'rawValue'])) {
    return false;
  }
  return (
    typeof value.sceneId === 'string' &&
    value.sceneId.length > 0 &&
    typeof value.rawValue === 'string'
  );
};

const DOCUMENT_CONTENT_KEYS = [
  'schemaVersion',
  'kind',
  'projectSlug',
  'durationInFrames',
  'scenes',
  'tracks',
  'clips',
  'overlays',
  'transitions',
  'audio',
] as const;

const SCENE_KEYS = [
  'id',
  'component',
  'slot',
  'title',
  'durationInFrames',
  'props',
  'notes',
  'sourceSceneId',
  'animation',
] as const;

const SCENE_ANIMATION_KEYS = [
  'entrance',
  'exit',
  'durationInFrames',
  'easing',
  'direction',
  'delayInFrames',
] as const;

const TRACK_KEYS = [
  'id',
  'kind',
  'name',
  'order',
  'locked',
  'hidden',
  'muted',
] as const;

const CLIP_KEYS = [
  'id',
  'trackId',
  'kind',
  'refId',
  'startFrame',
  'durationInFrames',
  'sourceStartFrame',
] as const;

const OVERLAY_BASE_KEYS = [
  'id',
  'kind',
  'durationInFrames',
  'position',
  'opacity',
] as const;

const TRANSITION_KEYS = [
  'id',
  'clipId',
  'edge',
  'kind',
  'durationInFrames',
  'direction',
  'easing',
] as const;

const AUDIO_KEYS = [
  'id',
  'src',
  'durationInFrames',
  'title',
  'volume',
  'fadeInFrames',
  'fadeOutFrames',
  'loop',
] as const;

const isAllowedSceneRecord = (value: unknown): boolean => {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, SCENE_KEYS)) {
    return false;
  }
  if (
    value.animation !== undefined &&
    (!isPlainRecord(value.animation) ||
      !hasOnlyAllowedKeys(value.animation, SCENE_ANIMATION_KEYS))
  ) {
    return false;
  }
  return true;
};

const isAllowedTrackRecord = (value: unknown): boolean => {
  return isPlainRecord(value) && hasOnlyAllowedKeys(value, TRACK_KEYS);
};

const isAllowedClipRecord = (value: unknown): boolean => {
  return isPlainRecord(value) && hasOnlyAllowedKeys(value, CLIP_KEYS);
};

const isAllowedOverlayRecord = (value: unknown): boolean => {
  if (!isPlainRecord(value)) {
    return false;
  }
  let allowedKeys: readonly string[];
  if (value.kind === 'text') {
    allowedKeys = [...OVERLAY_BASE_KEYS, 'text', 'style'];
  } else if (value.kind === 'image') {
    allowedKeys = [...OVERLAY_BASE_KEYS, 'src', 'alt'];
  } else if (value.kind === 'shape') {
    allowedKeys = [...OVERLAY_BASE_KEYS, 'shape', 'color'];
  } else {
    return false;
  }
  if (!hasOnlyAllowedKeys(value, allowedKeys)) {
    return false;
  }
  if (value.position !== undefined) {
    if (
      !isPlainRecord(value.position) ||
      !hasExactKeys(value.position, ['x', 'y', 'width', 'height'])
    ) {
      return false;
    }
  }
  if (value.style !== undefined) {
    if (
      !isPlainRecord(value.style) ||
      !hasOnlyAllowedKeys(value.style, ['color', 'fontSize', 'align'])
    ) {
      return false;
    }
  }
  return true;
};

const isAllowedTransitionRecord = (value: unknown): boolean => {
  return (
    isPlainRecord(value) && hasOnlyAllowedKeys(value, TRANSITION_KEYS)
  );
};

const VOICEOVER_KEYS = [
  'id',
  'text',
  'provider',
  'voiceId',
  'language',
  'speed',
  'pitch',
  'sceneIds',
  'status',
  'audioId',
  'audioAssetPath',
  'durationInFrames',
  'error',
  'createdAt',
  'updatedAt',
  'generatedAt',
] as const;

const IMAGE_ALTERNATIVE_KEYS = [
  'id',
  'assetPath',
  'prompt',
  'width',
  'height',
  'format',
  'provider',
  'status',
  'createdAt',
] as const;

const IMAGE_PLAN_KEYS = [
  'id',
  'sceneId',
  'prompt',
  'promptVariants',
  'style',
  'aspectRatio',
  'width',
  'height',
  'status',
  'alternatives',
  'approvedAlternativeId',
  'error',
  'createdAt',
  'updatedAt',
] as const;

const isAllowedAudioRecord = (value: unknown): boolean => {
  return isPlainRecord(value) && hasOnlyAllowedKeys(value, AUDIO_KEYS);
};

const isAllowedVoiceoverRecord = (value: unknown): boolean => {
  return isPlainRecord(value) && hasOnlyAllowedKeys(value, VOICEOVER_KEYS);
};

const isAllowedImagePlanRecord = (value: unknown): boolean => {
  return (
    isPlainRecord(value) &&
    hasOnlyAllowedKeys(value, IMAGE_PLAN_KEYS) &&
    Array.isArray(value.alternatives) &&
    value.alternatives.every(
      (alternative) =>
        isPlainRecord(alternative) &&
        hasOnlyAllowedKeys(alternative, IMAGE_ALTERNATIVE_KEYS),
    )
  );
};

const hasRecoverableDocumentKeys = (
  value: Record<string, unknown>,
): boolean => {
  const allowedKeys: readonly string[] = [
    ...DOCUMENT_CONTENT_KEYS,
    'voiceovers',
    'imagePlans',
  ];
  return (
    DOCUMENT_CONTENT_KEYS.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => allowedKeys.includes(key))
  );
};

const isRecoverableDocumentContent = (
  value: unknown,
  slug: string,
): value is StudioDocumentContent => {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (!hasRecoverableDocumentKeys(value)) {
    return false;
  }
  if (
    value.schemaVersion !== 1 ||
    value.kind !== 'studio-document' ||
    value.projectSlug !== slug ||
    !Array.isArray(value.scenes) ||
    value.scenes.length === 0 ||
    !value.scenes.every(isAllowedSceneRecord) ||
    !Array.isArray(value.tracks) ||
    !value.tracks.every(isAllowedTrackRecord) ||
    !Array.isArray(value.clips) ||
    !value.clips.every(isAllowedClipRecord) ||
    !Array.isArray(value.overlays) ||
    !value.overlays.every(isAllowedOverlayRecord) ||
    !Array.isArray(value.transitions) ||
    !value.transitions.every(isAllowedTransitionRecord) ||
    !Array.isArray(value.audio) ||
    !value.audio.every(isAllowedAudioRecord) ||
    (value.voiceovers !== undefined &&
      (!Array.isArray(value.voiceovers) ||
        !value.voiceovers.every(isAllowedVoiceoverRecord))) ||
    (value.imagePlans !== undefined &&
      (!Array.isArray(value.imagePlans) ||
        !value.imagePlans.every(isAllowedImagePlanRecord)))
  ) {
    return false;
  }

  const normalizedScenes = value.scenes.map((scene) => {
    if (
      isPlainRecord(scene) &&
      typeof scene.title === 'string' &&
      validateSceneTitle(scene.title) !== null
    ) {
      return {...scene, title: 'Recovered title'};
    }
    return scene;
  });
  try {
    return validateStudioDocumentContent({
      ...value,
      scenes: normalizedScenes,
    } as unknown as StudioDocumentContent).ok;
  } catch {
    return false;
  }
};

const hasValidRecoveryDraftReferences = (
  content: StudioDocumentContent,
  jsonDrafts: Readonly<Record<string, string>>,
  durationDraft: StudioEditorDurationDraft | null,
  selectedSceneId: string | null,
): boolean => {
  const scenesById = new Map(
    content.scenes.map((scene) => [scene.id, scene] as const),
  );
  if (selectedSceneId !== null && !scenesById.has(selectedSceneId)) {
    return false;
  }
  if (
    durationDraft !== null &&
    !scenesById.has(durationDraft.sceneId)
  ) {
    return false;
  }
  for (const key of Object.keys(jsonDrafts)) {
    const separator = key.indexOf(':');
    if (separator <= 0 || separator === key.length - 1) {
      return false;
    }
    const scene = scenesById.get(key.slice(0, separator));
    if (scene === undefined) {
      return false;
    }
    const propertyName = key.slice(separator + 1);
    if (!Object.hasOwn(scene.props, propertyName)) {
      return false;
    }
  }
  return true;
};

export const isStudioRecoveryRecord = (
  value: unknown,
  expectedSlug?: string,
): value is StudioRecoveryRecord => {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (
    !hasExactKeys(value, [
      'schemaVersion',
      'projectSlug',
      'savedAt',
      'baseRevision',
      'baseHash',
      'documentContent',
      'jsonDrafts',
      'durationDraft',
      'selectedSceneId',
    ])
  ) {
    return false;
  }
  if (value.schemaVersion !== STUDIO_RECOVERY_SCHEMA_VERSION) {
    return false;
  }
  if (typeof value.projectSlug !== 'string' || !isValidStudioSlug(value.projectSlug)) {
    return false;
  }
  if (
    expectedSlug !== undefined &&
    (!isValidStudioSlug(expectedSlug) || value.projectSlug !== expectedSlug)
  ) {
    return false;
  }
  if (
    typeof value.savedAt !== 'number' ||
    !Number.isFinite(value.savedAt) ||
    value.savedAt < 0
  ) {
    return false;
  }
  if (
    typeof value.baseRevision !== 'number' ||
    !Number.isInteger(value.baseRevision) ||
    value.baseRevision < 1 ||
    value.baseRevision > MAX_STUDIO_RECOVERY_REVISION
  ) {
    return false;
  }
  if (
    typeof value.baseHash !== 'string' ||
    !SHA256_HEX_PATTERN.test(value.baseHash)
  ) {
    return false;
  }
  if (
    value.selectedSceneId !== null &&
    (typeof value.selectedSceneId !== 'string' ||
      value.selectedSceneId.length === 0)
  ) {
    return false;
  }
  if (!isStringRecord(value.jsonDrafts)) {
    return false;
  }
  if (value.durationDraft !== null && !isDurationDraft(value.durationDraft)) {
    return false;
  }
  const documentContent = value.documentContent;
  if (!isRecoverableDocumentContent(documentContent, value.projectSlug)) {
    return false;
  }
  const durationDraft =
    value.durationDraft === null ? null : value.durationDraft;
  return hasValidRecoveryDraftReferences(
    documentContent,
    value.jsonDrafts,
    durationDraft,
    value.selectedSceneId,
  );
};

export const createStudioRecoveryRecord = (
  state: StudioEditorDocumentState,
  jsonDrafts: Readonly<Record<string, string>>,
  durationDraft: StudioEditorDurationDraft | null,
  savedAt = Date.now(),
): StudioRecoveryRecord => {
  return {
    schemaVersion: STUDIO_RECOVERY_SCHEMA_VERSION,
    projectSlug: state.document.projectSlug,
    savedAt,
    baseRevision: state.savedRevision,
    baseHash: state.savedHash,
    documentContent: studioDocumentContentFromDocument(state.document),
    jsonDrafts: {...jsonDrafts},
    durationDraft:
      durationDraft === null ? null : {...durationDraft},
    selectedSceneId: state.selectedSceneId,
  };
};

const sortedStudioRecoveryStringEntries = (
  value: Readonly<Record<string, string>>,
): readonly (readonly [string, string])[] => {
  return Object.entries(value).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
};

export const getStudioRecoveryRecordFingerprint = (
  record: StudioRecoveryRecord,
): string => {
  return JSON.stringify({
    schemaVersion: record.schemaVersion,
    projectSlug: record.projectSlug,
    baseRevision: record.baseRevision,
    baseHash: record.baseHash,
    documentContent: getStudioDocumentSaveFingerprint(
      record.documentContent,
    ),
    jsonDrafts: sortedStudioRecoveryStringEntries(record.jsonDrafts),
    durationDraft:
      record.durationDraft === null
        ? null
        : [record.durationDraft.sceneId, record.durationDraft.rawValue],
    selectedSceneId: record.selectedSceneId,
  });
};

export const restoreStudioRecoveryIntoEditor = (
  record: StudioRecoveryRecord,
  server: StudioDocumentResponse,
): StudioRecoveryRestoreResult => {
  const document: StudioDocument = {
    ...record.documentContent,
    revision: server.document.revision,
  };
  const selectedSceneId =
    record.selectedSceneId !== null &&
    document.scenes.some((scene) => scene.id === record.selectedSceneId)
      ? record.selectedSceneId
      : document.scenes[0]?.id ?? null;
  const jsonErrors: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(record.jsonDrafts)) {
    const parsed = parseStudioJsonProperty(rawValue);
    if (!parsed.ok) {
      jsonErrors[key] = parsed.message;
    }
  }
  return {
    state: {
      document,
      savedRevision: server.revision,
      savedHash: server.hash,
      selectedSceneId,
      dirty: true,
    },
    jsonDrafts: {...record.jsonDrafts},
    jsonErrors,
    durationDraft:
      record.durationDraft === null ? null : {...record.durationDraft},
  };
};

export const canClearStudioRecoveryAfterSave = (
  application: StudioSaveResponseSnapshotApplication,
  response: StudioDocumentWriteResponse,
): boolean => {
  const draftState = getStudioEditorDraftFieldState(
    application.editor,
    application.drafts.jsonDrafts,
    application.drafts.durationDraft,
  );
  return (
    application.applied &&
    !application.preservedNewerEdits &&
    !application.preservedNewerDrafts &&
    !draftState.hasDraftFieldEdits &&
    !draftState.isDirty &&
    !application.editor.dirty &&
    application.editor.savedRevision === response.revision &&
    application.editor.savedHash === response.hash &&
    application.editor.document === response.document
  );
};

export const convertStudioRecoveryPromptToConflict = (
  prompt: StudioRecoveryPromptState | null,
): StudioRecoveryPromptState | null => {
  if (prompt === null || prompt.status === 'conflict') {
    return prompt;
  }
  return {status: 'conflict', record: prompt.record};
};

export const revalidateStudioRecoveryForRestore = async (
  record: StudioRecoveryRecord,
  fetchServer: () => Promise<StudioDocumentResponse>,
  isStillCurrent: () => boolean,
): Promise<StudioRecoveryRevalidationResult> => {
  if (!isStillCurrent()) {
    return {status: 'stale'};
  }
  let server: StudioDocumentResponse;
  try {
    server = await fetchServer();
  } catch (caught: unknown) {
    if (!isStillCurrent()) {
      return {status: 'stale'};
    }
    const message =
      caught instanceof Error && caught.message.trim().length > 0
        ? caught.message
        : 'The server Studio document could not be rechecked safely.';
    return {status: 'error', message};
  }
  if (!isStillCurrent()) {
    return {status: 'stale'};
  }
  if (
    server.document.projectSlug !== record.projectSlug ||
    server.revision !== record.baseRevision ||
    server.hash !== record.baseHash
  ) {
    return {status: 'conflict', record, server};
  }
  return {status: 'valid', record, server};
};

export const getStudioRecoveryStorageKey = (
  slug: string,
): string | null => {
  if (!isValidStudioSlug(slug)) {
    return null;
  }
  return `${STUDIO_RECOVERY_STORAGE_KEY_PREFIX}${slug}`;
};

const failure = (
  code: StudioRecoveryErrorCode,
  message: string,
): {
  readonly ok: false;
  readonly code: StudioRecoveryErrorCode;
  readonly message: string;
} => {
  return {ok: false, code, message};
};

const discardInvalidRecord = (
  storage: StudioRecoveryStorage | null,
  key: string,
): void => {
  if (storage === null) {
    return;
  }
  try {
    storage.removeItem(key);
  } catch {
    // Best-effort cleanup of invalid local recovery data.
  }
};

export const createStudioRecoveryAdapter = (
  storage: StudioRecoveryStorage | null,
): StudioRecoveryAdapter => {
  return {
    read: (slug: string): StudioRecoveryReadResult => {
      if (!isValidStudioSlug(slug)) {
        return failure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
      }
      if (storage === null) {
        return failure('STORAGE_UNAVAILABLE', STORAGE_UNAVAILABLE_MESSAGE);
      }
      const key = `${STUDIO_RECOVERY_STORAGE_KEY_PREFIX}${slug}`;
      let raw: string | null;
      try {
        raw = storage.getItem(key);
      } catch {
        return failure('STORAGE_ERROR', STORAGE_READ_ERROR_MESSAGE);
      }
      if (raw === null) {
        return {ok: true, record: null};
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch {
        discardInvalidRecord(storage, key);
        return failure(
          'INVALID_RECORD',
          'Stored Studio recovery data is malformed and was ignored.',
        );
      }
      if (!isStudioRecoveryRecord(parsed, slug)) {
        discardInvalidRecord(storage, key);
        return failure('INVALID_RECORD', INVALID_RECORD_MESSAGE);
      }
      return {ok: true, record: parsed};
    },

    write: (
      slug: string,
      record: StudioRecoveryRecord,
    ): StudioRecoveryWriteResult => {
      if (!isValidStudioSlug(slug)) {
        return failure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
      }
      if (!isStudioRecoveryRecord(record, slug)) {
        return failure(
          'INVALID_RECORD',
          'Studio recovery record is invalid and was not saved.',
        );
      }
      if (storage === null) {
        return failure('STORAGE_UNAVAILABLE', STORAGE_UNAVAILABLE_MESSAGE);
      }
      const key = `${STUDIO_RECOVERY_STORAGE_KEY_PREFIX}${slug}`;
      let serialized: string;
      try {
        serialized = JSON.stringify(record);
      } catch {
        return failure(
          'INVALID_RECORD',
          'Studio recovery record could not be serialized.',
        );
      }
      try {
        storage.setItem(key, serialized);
      } catch {
        return failure('STORAGE_ERROR', STORAGE_WRITE_ERROR_MESSAGE);
      }
      return {ok: true};
    },

    remove: (slug: string): StudioRecoveryRemoveResult => {
      if (!isValidStudioSlug(slug)) {
        return failure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
      }
      if (storage === null) {
        return failure('STORAGE_UNAVAILABLE', STORAGE_UNAVAILABLE_MESSAGE);
      }
      const key = `${STUDIO_RECOVERY_STORAGE_KEY_PREFIX}${slug}`;
      try {
        storage.removeItem(key);
      } catch {
        return failure('STORAGE_ERROR', STORAGE_REMOVE_ERROR_MESSAGE);
      }
      return {ok: true};
    },
  };
};

export const createBrowserStudioRecoveryAdapter =
  (): StudioRecoveryAdapter => {
    let storage: StudioRecoveryStorage | null = null;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        storage = window.localStorage;
      }
    } catch {
      storage = null;
    }
    return createStudioRecoveryAdapter(storage);
  };

const areJsonValuesEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) {
    return true;
  }
  if (left === null || right === null) {
    return false;
  }
  if (typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((entry, index) =>
        areJsonValuesEqual(entry, right[index]),
      )
    );
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  if (leftKeys.length !== Object.keys(rightRecord).length) {
    return false;
  }
  return leftKeys.every(
    (key) =>
      Object.hasOwn(rightRecord, key) &&
      areJsonValuesEqual(leftRecord[key], rightRecord[key]),
  );
};

const hasMeaningfulJsonDrafts = (
  record: StudioRecoveryRecord,
  content: StudioDocumentContent,
): boolean => {
  const scenesById = new Map(
    content.scenes.map((scene) => [scene.id, scene] as const),
  );
  return Object.entries(record.jsonDrafts).some(([key, rawValue]) => {
    const separator = key.indexOf(':');
    if (separator <= 0 || separator === key.length - 1) {
      return true;
    }
    const scene = scenesById.get(key.slice(0, separator));
    if (scene === undefined) {
      return true;
    }
    const propertyName = key.slice(separator + 1);
    if (!Object.hasOwn(scene.props, propertyName)) {
      return true;
    }
    const parsed = parseStudioJsonProperty(rawValue);
    if (!parsed.ok) {
      return true;
    }
    return !areJsonValuesEqual(parsed.value, scene.props[propertyName]);
  });
};

const isDurationDraftMeaningful = (
  record: StudioRecoveryRecord,
  content: StudioDocumentContent,
): boolean => {
  const draft = record.durationDraft;
  if (draft === null) {
    return false;
  }
  const scene = content.scenes.find(
    (candidate) => candidate.id === draft.sceneId,
  );
  if (scene === undefined) {
    return true;
  }
  return draft.rawValue !== String(scene.durationInFrames);
};

export const inspectStudioRecovery = (
  record: StudioRecoveryRecord | null,
  server: StudioDocumentResponse,
): StudioRecoveryInspection => {
  if (record === null) {
    return {status: 'none'};
  }
  if (server.document.projectSlug !== record.projectSlug) {
    return {status: 'conflict', record};
  }

  const serverContent = studioDocumentContentFromDocument(server.document);
  const contentMatches =
    getStudioDocumentSaveFingerprint(record.documentContent) ===
    getStudioDocumentSaveFingerprint(serverContent);
  if (contentMatches) {
    const hasMeaningfulDrafts =
      hasMeaningfulJsonDrafts(record, serverContent) ||
      isDurationDraftMeaningful(record, serverContent);
    if (!hasMeaningfulDrafts) {
      return {status: 'redundant', record};
    }
  }
  if (
    record.baseRevision === server.revision &&
    record.baseHash === server.hash
  ) {
    return {status: 'available', record};
  }
  return {status: 'conflict', record};
};
