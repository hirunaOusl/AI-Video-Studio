import type {
  StudioDocument,
  StudioDocumentContent,
  StudioScene,
  StudioSceneAnimation,
} from '../shared/studio-document';
import type {
  StudioDocumentResponse,
  StudioDocumentWriteRequest,
  StudioDocumentWriteResponse,
} from '../shared/api';
import {
  validateStudioDocumentContent,
} from '../shared/studio-timeline';
import {validateStudioSceneAnimation} from '../shared/studio-motion';
import {
  addSceneToStudioDocument,
  type AddSceneFailureCode,
} from './studio-add-scene';
import {getStudioScenePropValidationIssues} from './studio-scene-props';

export type EditableScenePropertyKind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'json';

export type EditableSceneProperty = {
  readonly name: string;
  readonly value: unknown;
  readonly kind: EditableScenePropertyKind;
  readonly isBackground: boolean;
  readonly isColor: boolean;
};

export type StudioEditorScenePatch = {
  readonly title?: string;
  readonly durationInFrames?: number;
  readonly notes?: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly removeProps?: readonly string[];
  readonly animation?: StudioSceneAnimation | null;
};

export type StudioEditorSceneAddResult =
  | {
      readonly ok: true;
      readonly state: StudioEditorDocumentState;
      readonly sceneId: string;
      readonly clipId: string;
      readonly startFrame: number;
    }
  | {
      readonly ok: false;
      readonly code: AddSceneFailureCode;
      readonly message: string;
    };

export type StudioSceneValidationField =
  | 'title'
  | 'durationInFrames'
  | 'notes'
  | 'props'
  | 'animation'
  | 'transition';

export type StudioSceneValidationIssue = {
  readonly sceneId: string;
  readonly field: StudioSceneValidationField;
  readonly message: string;
  readonly propertyPath?: string;
};

export type StudioJsonPropertyParseResult =
  | {readonly ok: true; readonly value: unknown}
  | {readonly ok: false; readonly message: string};

export type StudioEditorSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export type StudioEditorSaveState = {
  readonly status: StudioEditorSaveStatus;
  readonly message: string | null;
  readonly conflict: boolean;
};

export type StudioSaveResponseApplication = {
  readonly state: StudioEditorDocumentState;
  readonly applied: boolean;
  readonly preservedNewerEdits: boolean;
};

export type StudioEditorDraftSnapshot = {
  readonly jsonDrafts: Readonly<Record<string, string>>;
  readonly jsonErrors: Readonly<Record<string, string>>;
  readonly durationDraft: StudioEditorDurationDraft | null;
};

export type StudioEditorSaveSnapshot = {
  readonly editor: StudioEditorDocumentState;
  readonly drafts: StudioEditorDraftSnapshot;
};

export type StudioSaveResponseSnapshotApplication = {
  readonly editor: StudioEditorDocumentState;
  readonly drafts: StudioEditorDraftSnapshot;
  readonly applied: boolean;
  readonly preservedNewerEdits: boolean;
  readonly preservedNewerDrafts: boolean;
};

export const STUDIO_SCENE_TITLE_MAX_LENGTH = 100;
export const STUDIO_SCENE_NOTES_MAX_LENGTH = 500;
export const STUDIO_SCENE_DURATION_MIN = 1;
export const STUDIO_SCENE_DURATION_MAX = 2147483647;

export const IDLE_STUDIO_EDITOR_SAVE_STATE: StudioEditorSaveState = {
  status: 'idle',
  message: null,
  conflict: false,
};

export type StudioEditorDocumentState = {
  readonly document: StudioDocument;
  readonly savedRevision: number;
  readonly savedHash: string;
  readonly selectedSceneId: string | null;
  readonly dirty: boolean;
};

export type StudioEditorDurationDraft = {
  readonly sceneId: string;
  readonly rawValue: string;
};

export type StudioEditorDraftFieldState = {
  readonly hasJsonDrafts: boolean;
  readonly hasDurationDraft: boolean;
  readonly hasDraftFieldEdits: boolean;
  readonly isDirty: boolean;
};

export type StudioSaveFailure =
  | {readonly kind: 'conflict'; readonly message: string}
  | {readonly kind: 'error'; readonly message: string};

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const COLOR_PROPERTY_PATTERN = /(?:^|_)(?:color|background)$|(?:Color|Background)$/i;

const compareStrings = (a: string, b: string): number => {
  return a < b ? -1 : a > b ? 1 : 0;
};

const isColorPropertyName = (name: string): boolean => {
  return COLOR_PROPERTY_PATTERN.test(name);
};

const isHexColor = (value: unknown): value is string => {
  return typeof value === 'string' && HEX_COLOR_PATTERN.test(value);
};

export const isHexColorValue = isHexColor;

export const selectStudioScene = (
  document: StudioDocumentContent,
  sceneId: string,
): StudioScene | null => {
  const scene = document.scenes.find((candidate) => candidate.id === sceneId);
  return scene ?? null;
};

export const getSceneMinimumDurationInFrames = (
  document: StudioDocumentContent,
  sceneId: string,
): number => {
  let minimum = STUDIO_SCENE_DURATION_MIN;
  for (const clip of document.clips) {
    if (clip.kind !== 'scene' || clip.refId !== sceneId) {
      continue;
    }
    minimum = Math.max(
      minimum,
      clip.sourceStartFrame + clip.durationInFrames,
    );
  }
  return minimum;
};

export const validateSceneTitle = (title: string): string | null => {
  if (title.trim().length === 0) {
    return 'Scene title must not be empty.';
  }
  if (title.length > STUDIO_SCENE_TITLE_MAX_LENGTH) {
    return `Scene title must be ${STUDIO_SCENE_TITLE_MAX_LENGTH} characters or fewer.`;
  }
  return null;
};

export const validateSceneNotes = (
  notes: string | undefined,
): string | null => {
  if (
    notes !== undefined &&
    notes.length > STUDIO_SCENE_NOTES_MAX_LENGTH
  ) {
    return `Notes must be ${STUDIO_SCENE_NOTES_MAX_LENGTH} characters or fewer.`;
  }
  return null;
};

export const validateSceneDurationInFrames = (
  document: StudioDocumentContent,
  sceneId: string,
  durationInFrames: number,
): string | null => {
  if (
    !Number.isInteger(durationInFrames) ||
    durationInFrames < STUDIO_SCENE_DURATION_MIN ||
    durationInFrames > STUDIO_SCENE_DURATION_MAX
  ) {
    return `Duration must be an integer between ${STUDIO_SCENE_DURATION_MIN} and ${STUDIO_SCENE_DURATION_MAX} frames.`;
  }
  const minimum = getSceneMinimumDurationInFrames(document, sceneId);
  if (durationInFrames < minimum) {
    return `Duration must be at least ${minimum} frames for existing scene clips.`;
  }
  return null;
};

export const getSceneValidationIssues = (
  document: StudioDocumentContent,
  sceneId: string,
): readonly StudioSceneValidationIssue[] => {
  const scene = selectStudioScene(document, sceneId);
  if (scene === null) {
    return [];
  }
  const issues: StudioSceneValidationIssue[] = [];
  const titleError = validateSceneTitle(scene.title);
  if (titleError !== null) {
    issues.push({sceneId: scene.id, field: 'title', message: titleError});
  }
  const durationError = validateSceneDurationInFrames(
    document,
    scene.id,
    scene.durationInFrames,
  );
  if (durationError !== null) {
    issues.push({
      sceneId: scene.id,
      field: 'durationInFrames',
      message: durationError,
    });
  }
  const notesError = validateSceneNotes(scene.notes);
  if (notesError !== null) {
    issues.push({sceneId: scene.id, field: 'notes', message: notesError});
  }
  for (const propIssue of getStudioScenePropValidationIssues(
    scene,
    document.projectSlug,
  )) {
    issues.push({
      sceneId: scene.id,
      field: 'props',
      message: propIssue.message,
      propertyPath: propIssue.path,
    });
  }
  let effectiveDuration = scene.durationInFrames;
  for (const clip of document.clips) {
    if (clip.kind === 'scene' && clip.refId === scene.id) {
      effectiveDuration = Math.min(effectiveDuration, clip.durationInFrames);
    }
  }
  for (const animationIssue of validateStudioSceneAnimation(
    scene.animation,
    Math.max(1, effectiveDuration),
    'animation',
  )) {
    issues.push({
      sceneId: scene.id,
      field: 'animation',
      message: animationIssue.message,
      propertyPath: animationIssue.path,
    });
  }
  return issues;
};

export const getStudioEditorValidationIssues = (
  document: StudioDocumentContent,
): readonly StudioSceneValidationIssue[] => {
  const issues = document.scenes.flatMap((scene) =>
    getSceneValidationIssues(document, scene.id),
  );
  const timelineValidation = validateStudioDocumentContent(document);
  if (!timelineValidation.ok) {
    for (const error of timelineValidation.errors) {
      if (
        error.code !== 'INVALID_TRANSITION' &&
        error.code !== 'TRANSITION_INVALIDATED_BY_EDIT'
      ) {
        continue;
      }
      const clip =
        error.clipId === undefined
          ? undefined
          : document.clips.find((candidate) => candidate.id === error.clipId);
      const sceneId =
        clip?.refId !== undefined &&
        document.scenes.some((scene) => scene.id === clip.refId)
          ? clip.refId
          : document.scenes[0]?.id ?? '';
      issues.push({
        sceneId,
        field: 'transition',
        message: error.message,
        ...(error.path !== undefined ? {propertyPath: error.path} : {}),
      });
    }
  }
  return issues;
};

export const parseStudioJsonProperty = (
  rawValue: string,
): StudioJsonPropertyParseResult => {
  try {
    return {ok: true, value: JSON.parse(rawValue) as unknown};
  } catch {
    return {
      ok: false,
      message: 'Enter valid JSON before this value can be applied.',
    };
  }
};

export const getEditableSceneProperties = (
  scene: StudioScene,
): readonly EditableSceneProperty[] => {
  return Object.entries(scene.props)
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([name, value]) => {
      const kind: EditableScenePropertyKind =
        typeof value === 'string'
          ? 'string'
          : typeof value === 'number'
            ? 'number'
            : typeof value === 'boolean'
              ? 'boolean'
              : 'json';
      return {
        name,
        value,
        kind,
        isBackground:
          name === 'background' || name === 'backgroundColor',
        isColor: kind === 'string' && isColorPropertyName(name),
      };
    });
};

export const formatScenePropertyLabel = (name: string): string => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) {
    return name;
  }
  return words
    .map(
      (word) =>
        `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}`,
    )
    .join(' ');
};

export const updateStudioScene = (
  document: StudioDocument,
  sceneId: string,
  patch: StudioEditorScenePatch,
): StudioDocument => {
  const index = document.scenes.findIndex((scene) => scene.id === sceneId);
  if (index === -1) {
    return document;
  }
  const current = document.scenes[index];
  if (current === undefined) {
    return document;
  }

  let nextProps = current.props;
  if (patch.removeProps !== undefined || patch.props !== undefined) {
    const props: Record<string, unknown> = {...current.props};
    for (const propertyName of patch.removeProps ?? []) {
      delete props[propertyName];
    }
    if (patch.props !== undefined) {
      Object.assign(props, patch.props);
    }
    nextProps = props;
  }
  const nextSceneBase: StudioScene = {
    ...current,
    ...(patch.title !== undefined ? {title: patch.title} : {}),
    ...(patch.durationInFrames !== undefined
      ? {durationInFrames: patch.durationInFrames}
      : {}),
    ...(patch.notes !== undefined ? {notes: patch.notes} : {}),
    ...(nextProps !== current.props ? {props: nextProps} : {}),
  };
  const nextScene: StudioScene =
    patch.animation === undefined
      ? nextSceneBase
      : patch.animation === null
        ? (() => {
            const {animation: _removed, ...withoutAnimation} = nextSceneBase;
            return withoutAnimation;
          })()
        : {...nextSceneBase, animation: patch.animation};
  const nextScenes = [...document.scenes];
  nextScenes[index] = nextScene;
  return {...document, scenes: nextScenes};
};

export const studioDocumentContentFromDocument = (
  document: StudioDocument,
): StudioDocumentContent => {
  return {
    schemaVersion: document.schemaVersion,
    kind: document.kind,
    projectSlug: document.projectSlug,
    durationInFrames: document.durationInFrames,
    scenes: document.scenes,
    tracks: document.tracks,
    clips: document.clips,
    overlays: document.overlays,
    transitions: document.transitions,
    audio: document.audio,
    ...(document.voiceovers !== undefined
      ? {voiceovers: document.voiceovers}
      : {}),
    ...(document.imagePlans !== undefined
      ? {imagePlans: document.imagePlans}
      : {}),
  };
};

export const createStudioEditorState = (
  response: StudioDocumentResponse,
): StudioEditorDocumentState => {
  return {
    document: response.document,
    savedRevision: response.revision,
    savedHash: response.hash,
    selectedSceneId: response.document.scenes[0]?.id ?? null,
    dirty: false,
  };
};

export const selectStudioEditorScene = (
  state: StudioEditorDocumentState,
  sceneId: string,
): StudioEditorDocumentState => {
  if (
    state.selectedSceneId === sceneId ||
    selectStudioScene(state.document, sceneId) === null
  ) {
    return state;
  }
  return {...state, selectedSceneId: sceneId};
};

export const applyStudioEditorDocumentContent = (
  state: StudioEditorDocumentState,
  content: StudioDocumentContent,
  dirty: boolean,
): StudioEditorDocumentState => {
  const document: StudioDocument = {
    schemaVersion: content.schemaVersion,
    kind: content.kind,
    projectSlug: content.projectSlug,
    durationInFrames: content.durationInFrames,
    scenes: content.scenes,
    tracks: content.tracks,
    clips: content.clips,
    overlays: content.overlays,
    transitions: content.transitions,
    audio: content.audio,
    ...(content.voiceovers !== undefined
      ? {voiceovers: content.voiceovers}
      : {}),
    ...(content.imagePlans !== undefined
      ? {imagePlans: content.imagePlans}
      : {}),
    revision: state.document.revision,
  };
  const selectedSceneId =
    state.selectedSceneId !== null &&
    document.scenes.some((scene) => scene.id === state.selectedSceneId)
      ? state.selectedSceneId
      : document.scenes[0]?.id ?? null;
  return {
    ...state,
    document,
    selectedSceneId,
    dirty,
  };
};

export const updateStudioEditorScene = (
  state: StudioEditorDocumentState,
  sceneId: string,
  patch: StudioEditorScenePatch,
): StudioEditorDocumentState => {
  const nextDocument = updateStudioScene(
    state.document,
    sceneId,
    patch,
  );
  if (nextDocument === state.document) {
    return state;
  }
  return {
    ...state,
    document: nextDocument,
    dirty: true,
  };
};

export const updateStudioEditorSceneProperty = (
  state: StudioEditorDocumentState,
  sceneId: string,
  propertyName: string,
  value: unknown,
): StudioEditorDocumentState => {
  return updateStudioEditorScene(state, sceneId, {
    props: {[propertyName]: value},
  });
};

export const removeStudioEditorSceneProperty = (
  state: StudioEditorDocumentState,
  sceneId: string,
  propertyName: string,
): StudioEditorDocumentState => {
  const scene = selectStudioScene(state.document, sceneId);
  if (scene === null || !Object.hasOwn(scene.props, propertyName)) {
    return state;
  }
  return updateStudioEditorScene(state, sceneId, {
    removeProps: [propertyName],
  });
};

export const addStudioEditorScene = (
  state: StudioEditorDocumentState,
  input: unknown,
): StudioEditorSceneAddResult => {
  const result = addSceneToStudioDocument(state.document, input);
  if (!result.ok) {
    return result;
  }
  const applied = applyStudioEditorDocumentContent(
    state,
    result.document,
    true,
  );
  return {
    ok: true,
    state: {...applied, selectedSceneId: result.sceneId},
    sceneId: result.sceneId,
    clipId: result.clipId,
    startFrame: result.startFrame,
  };
};

export const buildStudioDocumentWriteRequest = (
  state: StudioEditorDocumentState,
): StudioDocumentWriteRequest => {
  return {
    content: studioDocumentContentFromDocument(state.document),
    expectedRevision: state.savedRevision,
    expectedHash: state.savedHash,
  };
};

export const applyStudioDocumentSaveResponse = (
  state: StudioEditorDocumentState,
  response: StudioDocumentWriteResponse,
): StudioEditorDocumentState => {
  const selectedSceneId =
    state.selectedSceneId !== null &&
    response.document.scenes.some(
      (scene) => scene.id === state.selectedSceneId,
    )
      ? state.selectedSceneId
      : response.document.scenes[0]?.id ?? null;
  return {
    document: response.document,
    savedRevision: response.revision,
    savedHash: response.hash,
    selectedSceneId,
    dirty: false,
  };
};

export const getStudioEditorDraftFieldState = (
  state: StudioEditorDocumentState | null,
  jsonDrafts: Readonly<Record<string, string>>,
  durationDraft: StudioEditorDurationDraft | null,
): StudioEditorDraftFieldState => {
  const hasJsonDrafts = Object.keys(jsonDrafts).length > 0;
  let hasDurationDraft = false;
  if (durationDraft !== null) {
    const scene =
      state === null
        ? null
        : selectStudioScene(state.document, durationDraft.sceneId);
    hasDurationDraft =
      scene === null
        ? durationDraft.rawValue.length > 0
        : durationDraft.rawValue !== String(scene.durationInFrames);
  }
  const hasDraftFieldEdits = hasJsonDrafts || hasDurationDraft;
  return {
    hasJsonDrafts,
    hasDurationDraft,
    hasDraftFieldEdits,
    isDirty: hasDraftFieldEdits || (state !== null && state.dirty),
  };
};

export const requiresStudioEditorReloadConfirmation = (
  state: StudioEditorDocumentState | null,
  hasDraftFieldEdits = false,
): boolean => {
  return hasDraftFieldEdits || (state !== null && state.dirty);
};

export const applyStudioDocumentSaveResponseIfCurrent = (
  current: StudioEditorDocumentState,
  submitted: StudioEditorDocumentState,
  response: StudioDocumentWriteResponse,
): StudioSaveResponseApplication => {
  const matchesSubmittedDraft =
    current.document === submitted.document &&
    current.savedRevision === submitted.savedRevision &&
    current.savedHash === submitted.savedHash;
  if (matchesSubmittedDraft) {
    return {
      state: applyStudioDocumentSaveResponse(current, response),
      applied: true,
      preservedNewerEdits: false,
    };
  }

  // Newer local edits exist. Preserve their document content, but advance the
  // concurrency markers because the submitted snapshot was persisted.
  const nextDocument =
    current.document.revision === response.revision
      ? current.document
      : {...current.document, revision: response.revision};
  return {
    state: {
      ...current,
      document: nextDocument,
      savedRevision: response.revision,
      savedHash: response.hash,
      dirty: true,
    },
    applied: false,
    preservedNewerEdits: true,
  };
};

const areStudioEditorStringRecordsEqual = (
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean => {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) {
    return false;
  }
  return leftKeys.every(
    (key) => Object.hasOwn(right, key) && left[key] === right[key],
  );
};

const areStudioEditorDurationDraftsEqual = (
  left: StudioEditorDurationDraft | null,
  right: StudioEditorDurationDraft | null,
): boolean => {
  if (left === right) {
    return true;
  }
  if (left === null || right === null) {
    return false;
  }
  return left.sceneId === right.sceneId && left.rawValue === right.rawValue;
};

export const areStudioEditorDraftSnapshotsEqual = (
  left: StudioEditorDraftSnapshot,
  right: StudioEditorDraftSnapshot,
): boolean => {
  return (
    areStudioEditorStringRecordsEqual(left.jsonDrafts, right.jsonDrafts) &&
    areStudioEditorStringRecordsEqual(left.jsonErrors, right.jsonErrors) &&
    areStudioEditorDurationDraftsEqual(
      left.durationDraft,
      right.durationDraft,
    )
  );
};

export const createStudioEditorSaveSnapshot = (
  editor: StudioEditorDocumentState,
  jsonDrafts: Readonly<Record<string, string>>,
  jsonErrors: Readonly<Record<string, string>>,
  durationDraft: StudioEditorDurationDraft | null,
): StudioEditorSaveSnapshot => {
  return {
    editor: {...editor},
    drafts: {
      jsonDrafts: {...jsonDrafts},
      jsonErrors: {...jsonErrors},
      durationDraft: durationDraft === null ? null : {...durationDraft},
    },
  };
};

export const applyStudioDocumentSaveResponseWithDrafts = (
  current: StudioEditorSaveSnapshot,
  submitted: StudioEditorSaveSnapshot,
  response: StudioDocumentWriteResponse,
): StudioSaveResponseSnapshotApplication => {
  const documentApplication = applyStudioDocumentSaveResponseIfCurrent(
    current.editor,
    submitted.editor,
    response,
  );
  const preservedNewerDrafts = !areStudioEditorDraftSnapshotsEqual(
    current.drafts,
    submitted.drafts,
  );
  const nextState = documentApplication.state;
  const editorChanged =
    nextState.document !== current.editor.document ||
    nextState.savedRevision !== current.editor.savedRevision ||
    nextState.savedHash !== current.editor.savedHash ||
    nextState.selectedSceneId !== current.editor.selectedSceneId ||
    nextState.dirty !== current.editor.dirty;

  // Pending drafts are not part of the write payload. Always preserve the
  // latest exact draft snapshot, including invalid JSON text and errors.
  return {
    editor: editorChanged ? nextState : current.editor,
    drafts: current.drafts,
    applied: documentApplication.applied,
    preservedNewerEdits:
      documentApplication.preservedNewerEdits || preservedNewerDrafts,
    preservedNewerDrafts,
  };
};

export const createStudioEditorSavingState = (): StudioEditorSaveState => {
  return {status: 'saving', message: null, conflict: false};
};

export const createStudioEditorSavedState = (
  response: StudioDocumentWriteResponse,
  preservedNewerEdits = false,
): StudioEditorSaveState => {
  return {
    status: 'saved',
    message: preservedNewerEdits
      ? `Saved revision ${response.revision}; newer local edits remain unsaved.`
      : `Saved revision ${response.revision}.`,
    conflict: false,
  };
};

export const createStudioEditorSaveErrorState = (
  error: unknown,
): StudioEditorSaveState => {
  const failure = describeStudioSaveFailure(error);
  return {
    status: 'error',
    message: failure.message,
    conflict: failure.kind === 'conflict',
  };
};

export type StudioEditorSaveBlockers = {
  readonly invalidJson?: boolean;
  readonly invalidDurationDraft?: boolean;
  readonly draftFieldEdits?: boolean;
  readonly saving?: boolean;
  readonly conflict?: boolean;
};

export const canSaveStudioEditorDocument = (
  state: StudioEditorDocumentState,
  blockers: StudioEditorSaveBlockers = {},
): boolean => {
  if (
    !state.dirty ||
    blockers.invalidJson === true ||
    blockers.invalidDurationDraft === true ||
    blockers.draftFieldEdits === true ||
    blockers.saving === true ||
    blockers.conflict === true
  ) {
    return false;
  }
  return getStudioEditorValidationIssues(state.document).length === 0;
};

export const isStudioDocumentNotFoundError = (
  error: unknown,
): boolean => {
  if (error === null || typeof error !== 'object') {
    return false;
  }
  const code = (error as {readonly code?: unknown}).code;
  return code === 'STUDIO_DOCUMENT_NOT_FOUND';
};

export const describeStudioSaveFailure = (
  error: unknown,
): StudioSaveFailure => {
  const status =
    error !== null && typeof error === 'object'
      ? (error as {readonly status?: unknown}).status
      : undefined;
  const code =
    error !== null && typeof error === 'object'
      ? (error as {readonly code?: unknown}).code
      : undefined;
  const conflict =
    code === 'REVISION_CONFLICT' ||
    code === 'HASH_CONFLICT' ||
    (code === undefined && status === 409);
  if (conflict) {
    return {
      kind: 'conflict',
      message:
        'This Studio document was changed elsewhere after it was loaded. Reload the latest version before saving again.',
    };
  }

  const message =
    error !== null &&
    typeof error === 'object' &&
    typeof (error as {readonly message?: unknown}).message === 'string' &&
    (error as {readonly message: string}).message.trim().length > 0
      ? (error as {readonly message: string}).message
      : 'The Studio document could not be saved. Your local changes are still here; try again.';
  return {kind: 'error', message};
};
