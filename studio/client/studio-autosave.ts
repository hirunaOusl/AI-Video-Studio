import type {
  StudioDocument,
  StudioDocumentContent,
} from '../shared/studio-document';
import {
  getStudioEditorValidationIssues,
  type StudioEditorDocumentState,
  type StudioEditorSaveState,
} from './studio-editor';

export const STUDIO_AUTOSAVE_DEBOUNCE_MS = 1500;
export const STUDIO_RECOVERY_DEBOUNCE_MS = 500;

export type StudioAutosaveBlockedReason =
  | 'not-ready'
  | 'conflict'
  | 'save-in-flight'
  | 'reload-confirmation'
  | 'autosave-paused'
  | 'pending-field-drafts'
  | 'validation-errors'
  | 'clean'
  | 'no-op';

export type StudioAutosaveEligibility =
  | {
      readonly eligible: true;
      readonly delayMs: number;
      readonly contentFingerprint: string;
    }
  | {
      readonly eligible: false;
      readonly reason: StudioAutosaveBlockedReason;
    };

export type StudioAutosaveEligibilityInput = {
  readonly state: StudioEditorDocumentState | null;
  readonly hasDraftFieldEdits: boolean;
  readonly hasInvalidJson: boolean;
  readonly hasInvalidDurationDraft: boolean;
  readonly saveInFlight: boolean;
  readonly conflict: boolean;
  readonly autosavePaused: boolean;
  readonly reloadConfirmationOpen: boolean;
  readonly lastSavedContentFingerprint: string | null;
};

export type StudioAutosavePhase =
  | 'idle'
  | 'scheduled'
  | 'saving'
  | 'saved'
  | 'blocked'
  | 'paused'
  | 'conflict';

export type StudioAutosaveStatus = {
  readonly phase: StudioAutosavePhase;
  readonly label: string;
};

export const getStudioDocumentSaveFingerprint = (
  document: StudioDocument | StudioDocumentContent,
): string => {
  return JSON.stringify({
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
  });
};

export const getStudioAutosaveEligibility = (
  input: StudioAutosaveEligibilityInput,
): StudioAutosaveEligibility => {
  if (input.state === null) {
    return {eligible: false, reason: 'not-ready'};
  }
  if (input.conflict) {
    return {eligible: false, reason: 'conflict'};
  }
  if (input.saveInFlight) {
    return {eligible: false, reason: 'save-in-flight'};
  }
  if (input.reloadConfirmationOpen) {
    return {eligible: false, reason: 'reload-confirmation'};
  }
  if (input.autosavePaused) {
    return {eligible: false, reason: 'autosave-paused'};
  }
  if (
    input.hasInvalidJson ||
    input.hasInvalidDurationDraft ||
    input.hasDraftFieldEdits
  ) {
    return {eligible: false, reason: 'pending-field-drafts'};
  }
  if (getStudioEditorValidationIssues(input.state.document).length > 0) {
    return {eligible: false, reason: 'validation-errors'};
  }
  if (!input.state.dirty) {
    return {eligible: false, reason: 'clean'};
  }

  const contentFingerprint = getStudioDocumentSaveFingerprint(
    input.state.document,
  );
  if (
    input.lastSavedContentFingerprint !== null &&
    contentFingerprint === input.lastSavedContentFingerprint
  ) {
    return {eligible: false, reason: 'no-op'};
  }
  return {
    eligible: true,
    delayMs: STUDIO_AUTOSAVE_DEBOUNCE_MS,
    contentFingerprint,
  };
};

export const getStudioAutosaveStatus = (
  eligibility: StudioAutosaveEligibility,
  saveState: Pick<StudioEditorSaveState, 'status' | 'conflict'>,
): StudioAutosaveStatus => {
  if (
    saveState.conflict ||
    (!eligibility.eligible && eligibility.reason === 'conflict')
  ) {
    return {phase: 'conflict', label: 'Conflict'};
  }
  if (
    saveState.status === 'saving' ||
    (!eligibility.eligible && eligibility.reason === 'save-in-flight')
  ) {
    return {phase: 'saving', label: 'Saving…'};
  }
  if (
    saveState.status === 'error' ||
    (!eligibility.eligible && eligibility.reason === 'autosave-paused')
  ) {
    return {phase: 'paused', label: 'Autosave paused'};
  }
  if (eligibility.eligible) {
    return {phase: 'scheduled', label: 'Autosave scheduled'};
  }
  switch (eligibility.reason) {
    case 'clean':
    case 'no-op':
      return {phase: 'saved', label: 'Saved'};
    case 'pending-field-drafts':
    case 'validation-errors':
      return {phase: 'blocked', label: 'Unsaved changes'};
    case 'reload-confirmation':
      return {phase: 'blocked', label: 'Reload confirmation open'};
    case 'not-ready':
      return {phase: 'idle', label: 'Idle'};
    case 'conflict':
    case 'save-in-flight':
    case 'autosave-paused':
      return {phase: 'idle', label: 'Idle'};
  }
};
