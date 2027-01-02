import {useEffect, useId, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import type {
  StudioDocumentResponse,
  StudioDocumentWriteResponse,
  StudioImageAsset,
} from '../../shared/api';
import type {StudioDocumentContent} from '../../shared/studio-document';
import {
  fetchProjectAssets,
  fetchStudioDocument,
  initializeStudioDocument,
  publishStudioDocument,
  saveStudioDocument,
} from '../api';
import {formatDurationSeconds, formatTimecode} from '../format';
import {registerUnsavedChangesGuard} from '../router';
import {
  getStudioAutosaveEligibility,
  getStudioAutosaveStatus,
  getStudioDocumentSaveFingerprint,
  STUDIO_RECOVERY_DEBOUNCE_MS,
} from '../studio-autosave';
import {
  canClearStudioRecoveryAfterSave,
  convertStudioRecoveryPromptToConflict,
  createBrowserStudioRecoveryAdapter,
  createStudioRecoveryRecord,
  getStudioRecoveryRecordFingerprint,
  inspectStudioRecovery,
  restoreStudioRecoveryIntoEditor,
  revalidateStudioRecoveryForRestore,
  type StudioRecoveryAdapter,
  type StudioRecoveryPromptState,
  type StudioRecoveryRecord,
} from '../studio-recovery';
import {
  getStudioScenePropMetadata,
  type StudioScenePropFieldMetadata,
  type StudioScenePropValidationIssue,
  type StudioScenePropValueMetadata,
} from '../studio-scene-props';
import {
  getSafeStudioImageAssets,
  isStudioImageSrcProperty,
} from '../studio-image-assets';
import {
  canRedoStudioHistory,
  canUndoStudioHistory,
  EMPTY_STUDIO_EDITOR_HISTORY,
  recordStudioHistoryEdit,
  redoStudioHistory,
  undoStudioHistory,
  type StudioEditorHistory,
} from '../studio-history';
import {
  applyStudioDocumentSaveResponseWithDrafts,
  applyStudioEditorDocumentContent,
  addStudioEditorScene,
  buildStudioDocumentWriteRequest,
  canSaveStudioEditorDocument,
  createStudioEditorSaveErrorState,
  createStudioEditorSavedState,
  createStudioEditorSaveSnapshot,
  createStudioEditorSavingState,
  createStudioEditorState,
  formatScenePropertyLabel,
  getEditableSceneProperties,
  getSceneMinimumDurationInFrames,
  getSceneValidationIssues,
  getStudioEditorDraftFieldState,
  getStudioEditorValidationIssues,
  IDLE_STUDIO_EDITOR_SAVE_STATE,
  isHexColorValue,
  isStudioDocumentNotFoundError,
  parseStudioJsonProperty,
  removeStudioEditorSceneProperty,
  requiresStudioEditorReloadConfirmation,
  selectStudioEditorScene,
  selectStudioScene,
  STUDIO_SCENE_DURATION_MAX,
  STUDIO_SCENE_DURATION_MIN,
  STUDIO_SCENE_NOTES_MAX_LENGTH,
  STUDIO_SCENE_TITLE_MAX_LENGTH,
  studioDocumentContentFromDocument,
  updateStudioEditorScene,
  updateStudioEditorSceneProperty,
  validateSceneDurationInFrames,
  type EditableSceneProperty,
  type StudioEditorDocumentState,
  type StudioEditorDurationDraft,
  type StudioEditorSaveState,
  type StudioEditorScenePatch,
  type StudioSceneValidationField,
} from '../studio-editor';
import type {AddableSceneId} from '../studio-add-scene';
import {AddSceneDialog} from './AddSceneDialog';
import {
  StudioSceneAnimationEditor,
  StudioSceneTransitionEditor,
} from './StudioSceneMotionEditor';
import {
  ImageAssetPicker,
  type ImageAssetPickerStatus,
} from './ImageAssetPicker';
import {
  IMAGE_VISUAL_PROPERTY_NAMES,
  ImageVisualControls,
} from './ImageVisualControls';
import {StudioAssetManager} from './StudioAssetManager';
import {StudioAudioEditor} from './StudioAudioEditor';
import {StudioExportPanel} from './StudioExportPanel';
import {StudioVoiceoverEditor} from './StudioVoiceoverEditor';
import {StudioImageGenerationPanel} from './StudioImageGenerationPanel';
import {StudioOverlayEditor} from './StudioOverlayEditor';
import {StudioTimelineEditor} from './StudioTimelineEditor';
import {AlertIcon, CheckIcon, FilmIcon, LayersIcon} from './Icons';

const IMAGE_VISUAL_PROPERTY_SET = new Set<string>(
  IMAGE_VISUAL_PROPERTY_NAMES,
);

type LoadStatus = 'loading' | 'ready' | 'not-found' | 'error';

type PendingRecoverySnapshot = {
  readonly slug: string;
  readonly record: StudioRecoveryRecord;
  readonly fingerprint: string;
  readonly generation: number;
};

const formatRecoveryStorageWarning = (message: string): string => {
  return `Recovery storage warning: ${message} Editing and server saves are unaffected.`;
};

const stringifyJsonProperty = (value: unknown): string => {
  const serialized = JSON.stringify(value, null, 2);
  return serialized ?? 'null';
};

const isMetadataRecord = (
  value: unknown,
): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const getDefaultMetadataValue = (
  metadata: StudioScenePropValueMetadata,
): unknown => {
  if (metadata.kind === 'string') {
    return '';
  }
  if (metadata.kind === 'number') {
    return metadata.min ?? 0;
  }
  if (metadata.kind === 'boolean') {
    return false;
  }
  if (metadata.kind === 'array') {
    return [];
  }
  const value: Record<string, unknown> = {};
  for (const field of metadata.fields ?? []) {
    if (field.required === true) {
      value[field.name] = getDefaultMetadataValue(field);
    }
  }
  return value;
};

const MetadataValueEditor = ({
  metadata,
  value,
  path,
  label,
  errors,
  disabled,
  projectSlug,
  assetPicker,
  onChange,
}: {
  readonly metadata: StudioScenePropValueMetadata;
  readonly value: unknown;
  readonly path: string;
  readonly label: string;
  readonly errors: readonly StudioScenePropValidationIssue[];
  readonly disabled: boolean;
  readonly projectSlug: string;
  readonly assetPicker?: ReactNode;
  readonly onChange: (value: unknown) => void;
}) => {
  const inputId = useId();
  const errorFor = (targetPath: string): string | null => {
    return (
      errors.find((issue) => issue.path === targetPath)?.message ?? null
    );
  };
  const requiredMark = metadata.required === true ? ' *' : '';

  if (metadata.kind === 'string' && metadata.enum !== undefined) {
    const enumValue = typeof value === 'string' ? value : '';
    const error = errorFor(path);
    return (
      <div className="editor-field">
        <label htmlFor={inputId}>
          {label}
          {requiredMark}
        </label>
        <select
          id={inputId}
          className="editor-input"
          value={enumValue}
          disabled={disabled}
          aria-invalid={error !== null}
          onChange={(event) => onChange(event.target.value)}
        >
          {enumValue.length === 0 ? (
            <option value="">Select…</option>
          ) : null}
          {metadata.enum.map((option) => (
            <option key={option} value={option}>
              {formatScenePropertyLabel(option)}
            </option>
          ))}
        </select>
        {error !== null ? (
          <p className="editor-field__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  if (metadata.kind === 'string') {
    const stringValue = typeof value === 'string' ? value : '';
    const error = errorFor(path);
    const isColorField = metadata.pattern === 'hex-color';
    const hasHexColor = isColorField && isHexColorValue(stringValue);
    const useTextarea =
      !isColorField &&
      metadata.maxLength !== undefined &&
      metadata.maxLength > 140;
    return (
      <div
        className={`editor-field ${
          isColorField ? 'editor-field--wide' : ''
        }`}
      >
        <label htmlFor={inputId}>
          {label}
          {requiredMark}
        </label>
        {isColorField ? (
          <div className="editor-color-row">
            {hasHexColor ? (
              <input
                className="editor-color-input"
                type="color"
                aria-label={`${label} color`}
                value={stringValue.toLowerCase()}
                disabled={disabled}
                onChange={(event) => onChange(event.target.value)}
              />
            ) : null}
            <input
              id={inputId}
              className="editor-input"
              type="text"
              value={stringValue}
              disabled={disabled}
              aria-invalid={error !== null}
              placeholder="#07090D"
              onChange={(event) => onChange(event.target.value)}
            />
          </div>
        ) : useTextarea ? (
          <textarea
            id={inputId}
            className="editor-textarea"
            rows={Math.min(4, Math.max(2, Math.ceil(stringValue.length / 70)))}
            value={stringValue}
            {...(metadata.maxLength !== undefined
              ? {maxLength: metadata.maxLength}
              : {})}
            disabled={disabled}
            aria-invalid={error !== null}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <input
            id={inputId}
            className="editor-input"
            type="text"
            value={stringValue}
            {...(metadata.maxLength !== undefined
              ? {maxLength: metadata.maxLength}
              : {})}
            disabled={disabled}
            aria-invalid={error !== null}
            placeholder={
              metadata.pattern === 'local-image-path'
                ? `projects/${projectSlug}/...`
                : undefined
            }
            onChange={(event) => onChange(event.target.value)}
          />
        )}
        {error !== null ? (
          <p className="editor-field__error" role="alert">
            {error}
          </p>
        ) : metadata.pattern === 'local-image-path' ? (
          <p className="editor-field__hint">
            Local project image path only (.png, .jpg, .jpeg, or .webp). Remote
            URLs are not allowed.
          </p>
        ) : isColorField ? (
          <p className="editor-field__hint">
            Six-digit hex color, for example #07090D.
          </p>
        ) : null}
        {assetPicker}
      </div>
    );
  }

  if (metadata.kind === 'number') {
    const numericValue =
      typeof value === 'number' && Number.isFinite(value) ? value : '';
    const error = errorFor(path);
    return (
      <div className="editor-field">
        <label htmlFor={inputId}>
          {label}
          {requiredMark}
        </label>
        <input
          id={inputId}
          className="editor-input"
          type="number"
          step={metadata.integer === true ? 1 : 'any'}
          {...(metadata.min !== undefined ? {min: metadata.min} : {})}
          {...(metadata.max !== undefined ? {max: metadata.max} : {})}
          value={numericValue}
          disabled={disabled}
          aria-invalid={error !== null}
          onChange={(event) => {
            const nextValue = Number(event.target.value);
            if (event.target.value !== '' && Number.isFinite(nextValue)) {
              onChange(nextValue);
            }
          }}
        />
        {error !== null ? (
          <p className="editor-field__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  if (metadata.kind === 'boolean') {
    const error = errorFor(path);
    return (
      <div className="editor-field">
        <span className="editor-field__label">
          {label}
          {requiredMark}
        </span>
        <label className="editor-checkbox" htmlFor={inputId}>
          <input
            id={inputId}
            type="checkbox"
            checked={value === true}
            disabled={disabled}
            aria-invalid={error !== null}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>{value === true ? 'Enabled' : 'Disabled'}</span>
        </label>
        {error !== null ? (
          <p className="editor-field__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  if (metadata.kind === 'array') {
    const items = Array.isArray(value) ? value : [];
    const itemMetadata = metadata.items;
    const topError = errorFor(path);
    const canRemove =
      !disabled && items.length > (metadata.minItems ?? 0);
    const canAdd =
      !disabled &&
      (metadata.maxItems === undefined || items.length < metadata.maxItems);
    return (
      <div className="editor-field editor-field--wide">
        <span className="editor-field__label">
          {label}
          {requiredMark}
        </span>
        {topError !== null ? (
          <p className="editor-field__error" role="alert">
            {topError}
          </p>
        ) : null}
        {items.map((item, index) => {
          const itemPath = `${path}[${index}]`;
          return (
            <div key={`${itemPath}-${index}`} className="editor-field">
              <div className="badge-row">
                <span className="count-pill mono">{index + 1}</span>
                <button
                  type="button"
                  className="button button--ghost editor-banner__action"
                  disabled={!canRemove}
                  onClick={() => {
                    if (!canRemove) {
                      return;
                    }
                    onChange(items.filter((_, itemIndex) => itemIndex !== index));
                  }}
                >
                  Remove
                </button>
              </div>
              {itemMetadata !== undefined ? (
                <MetadataValueEditor
                  metadata={itemMetadata}
                  value={item}
                  path={itemPath}
                  label={`${label} ${index + 1}`}
                  errors={errors}
                  disabled={disabled}
                  projectSlug={projectSlug}
                  onChange={(nextValue) => {
                    const next = [...items];
                    next[index] = nextValue;
                    onChange(next);
                  }}
                />
              ) : null}
            </div>
          );
        })}
        {itemMetadata !== undefined ? (
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={!canAdd}
            onClick={() => {
              if (!canAdd) {
                return;
              }
              onChange([...items, getDefaultMetadataValue(itemMetadata)]);
            }}
          >
            Add {formatScenePropertyLabel(label)} item
          </button>
        ) : null}
      </div>
    );
  }

  const objectValue = isMetadataRecord(value) ? value : {};
  const fields = metadata.fields ?? [];
  const topError = errorFor(path);
  const descendantUnknownErrors = errors.filter((issue) => {
    if (issue.path === path) {
      return false;
    }
    if (!issue.path.startsWith(`${path}.`)) {
      return false;
    }
    return !fields.some(
      (field) =>
        issue.path === `${path}.${field.name}` ||
        issue.path.startsWith(`${path}.${field.name}.`) ||
        issue.path.startsWith(`${path}.${field.name}[`),
    );
  });
  return (
    <div className="editor-field editor-field--wide">
      <span className="editor-field__label">
        {label}
        {requiredMark}
      </span>
      {topError !== null ? (
        <p className="editor-field__error" role="alert">
          {topError}
        </p>
      ) : null}
      {descendantUnknownErrors.map((issue) => (
        <p
          key={`${issue.path}-${issue.message}`}
          className="editor-field__error"
          role="alert"
        >
          {issue.message}
        </p>
      ))}
      <div className="editor-form-grid">
        {fields.map((field) => (
          <MetadataValueEditor
            key={field.name}
            metadata={field}
            value={objectValue[field.name]}
            path={`${path}.${field.name}`}
            label={formatScenePropertyLabel(field.name)}
            errors={errors}
            disabled={disabled}
            projectSlug={projectSlug}
            onChange={(nextValue) =>
              onChange({...objectValue, [field.name]: nextValue})
            }
          />
        ))}
      </div>
    </div>
  );
};

const JsonPropertyField = ({
  property,
  rawValue,
  error,
  disabled,
  onChangeRaw,
}: {
  readonly property: EditableSceneProperty;
  readonly rawValue: string;
  readonly error: string | null;
  readonly disabled: boolean;
  readonly onChangeRaw: (value: string) => void;
}) => {
  const inputId = useId();
  return (
    <div className="editor-field editor-field--wide">
      <label htmlFor={inputId}>
        {formatScenePropertyLabel(property.name)}
      </label>
      <textarea
        id={inputId}
        className="editor-textarea editor-textarea--code"
        rows={Math.min(6, Math.max(2, rawValue.split('\n').length))}
        value={rawValue}
        disabled={disabled}
        aria-invalid={error !== null}
        onChange={(event) => onChangeRaw(event.target.value)}
      />
      {error !== null ? (
        <p className="editor-field__error" role="alert">
          {error}
        </p>
      ) : (
        <p className="editor-field__hint">
          Valid JSON values are applied immediately.
        </p>
      )}
    </div>
  );
};

const ScenePropertyField = ({
  property,
  disabled,
  jsonRawValue,
  jsonError,
  onJsonChange,
  onChange,
  metadataField,
  validationErrors = [],
  projectSlug,
  assetPicker,
  forceJsonEditor = false,
}: {
  readonly property: EditableSceneProperty;
  readonly disabled: boolean;
  readonly jsonRawValue?: string;
  readonly jsonError?: string | null;
  readonly onJsonChange?: (value: string) => void;
  readonly onChange: (value: unknown) => void;
  readonly metadataField?: StudioScenePropFieldMetadata | null;
  readonly validationErrors?: readonly StudioScenePropValidationIssue[];
  readonly projectSlug?: string;
  readonly assetPicker?: ReactNode;
  readonly forceJsonEditor?: boolean;
}) => {
  const inputId = useId();
  const label = formatScenePropertyLabel(property.name);
  const fieldError =
    validationErrors.find((issue) => issue.path === property.name)?.message ??
    null;

  if (forceJsonEditor || (property.kind === 'json' && metadataField == null)) {
    return (
      <JsonPropertyField
        property={property}
        rawValue={jsonRawValue ?? stringifyJsonProperty(property.value)}
        error={jsonError ?? fieldError}
        disabled={disabled}
        onChangeRaw={onJsonChange ?? (() => undefined)}
      />
    );
  }

  if (metadataField != null) {
    return (
      <MetadataValueEditor
        metadata={metadataField}
        value={property.value}
        path={property.name}
        label={label}
        errors={validationErrors}
        disabled={disabled}
        projectSlug={projectSlug ?? ''}
        assetPicker={assetPicker}
        onChange={onChange}
      />
    );
  }

  if (property.kind === 'boolean') {
    return (
      <div className="editor-field">
        <span className="editor-field__label">{label}</span>
        <label className="editor-checkbox" htmlFor={inputId}>
          <input
            id={inputId}
            type="checkbox"
            checked={property.value === true}
            disabled={disabled}
            aria-invalid={fieldError !== null}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>{property.value === true ? 'Enabled' : 'Disabled'}</span>
        </label>
        {fieldError !== null ? (
          <p className="editor-field__error" role="alert">
            {fieldError}
          </p>
        ) : null}
      </div>
    );
  }

  if (property.kind === 'number') {
    const numericValue =
      typeof property.value === 'number' && Number.isFinite(property.value)
        ? property.value
        : '';
    return (
      <div className="editor-field">
        <label htmlFor={inputId}>{label}</label>
        <input
          id={inputId}
          className="editor-input"
          type="number"
          step="any"
          value={numericValue}
          disabled={disabled}
          aria-invalid={fieldError !== null}
          onChange={(event) => {
            const value = Number(event.target.value);
            if (event.target.value !== '' && Number.isFinite(value)) {
              onChange(value);
            }
          }}
        />
        {fieldError !== null ? (
          <p className="editor-field__error" role="alert">
            {fieldError}
          </p>
        ) : null}
      </div>
    );
  }

  const stringValue =
    typeof property.value === 'string' ? property.value : '';
  const isColorField = property.isBackground || property.isColor;
  const hasHexColor = isHexColorValue(stringValue);

  return (
    <div
      className={`editor-field ${
        property.isBackground ? 'editor-field--wide' : ''
      }`}
    >
      <label htmlFor={inputId}>{label}</label>
      {isColorField ? (
        <div className="editor-color-row">
          {hasHexColor ? (
            <input
              className="editor-color-input"
              type="color"
              aria-label={`${label} color`}
              value={stringValue.toLowerCase()}
              disabled={disabled}
              onChange={(event) => onChange(event.target.value)}
            />
          ) : null}
          <input
            id={inputId}
            className="editor-input"
            type="text"
            value={stringValue}
            disabled={disabled}
            aria-invalid={fieldError !== null}
            placeholder={property.isBackground ? '#0b0f16' : undefined}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      ) : (
        <textarea
          id={inputId}
          className="editor-textarea"
          rows={Math.min(4, Math.max(2, Math.ceil(stringValue.length / 70)))}
          value={stringValue}
          disabled={disabled}
          aria-invalid={fieldError !== null}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {fieldError !== null ? (
        <p className="editor-field__error" role="alert">
          {fieldError}
        </p>
      ) : property.isBackground ? (
        <p className="editor-field__hint">
          Background is stored in scene props when the component contract
          supports it.
        </p>
      ) : null}
    </div>
  );
};

const DEFAULT_SCENE_BACKGROUND_COLOR = '#07090D';

const SceneBackgroundColorField = ({
  value,
  hasValue,
  error,
  disabled,
  onChange,
  onReset,
}: {
  readonly value: string;
  readonly hasValue: boolean;
  readonly error: string | null;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
  readonly onReset: () => void;
}) => {
  const inputId = useId();
  const pickerValue = isHexColorValue(value)
    ? value.toLowerCase()
    : DEFAULT_SCENE_BACKGROUND_COLOR.toLowerCase();
  return (
    <div className="editor-field editor-field--wide scene-background-field">
      <label htmlFor={inputId}>Background color</label>
      <div className="editor-color-row">
        <input
          className="editor-color-input"
          type="color"
          aria-label="Background color picker"
          value={pickerValue}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        <input
          id={inputId}
          className="editor-input"
          type="text"
          value={value}
          disabled={disabled}
          aria-invalid={error !== null}
          placeholder={DEFAULT_SCENE_BACKGROUND_COLOR}
          onChange={(event) => onChange(event.target.value)}
        />
        {hasValue ? (
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            onClick={onReset}
            disabled={disabled}
          >
            Reset background
          </button>
        ) : null}
      </div>
      {error !== null ? (
        <p className="editor-field__error" role="alert">
          {error}
        </p>
      ) : (
        <p className="editor-field__hint">
          {hasValue
            ? 'Stored in scene props and rendered in Studio preview and exported MP4 videos.'
            : 'The default cinematic-dark theme background is used. Pick a color or enter a six-digit hex value to override it.'}
        </p>
      )}
    </div>
  );
};

const EditorLoadingState = () => (
  <div className="editor-state" aria-busy="true">
    <div className="skeleton skeleton--line" />
    <div className="editor-loading-grid">
      <div className="skeleton skeleton--card" />
      <div className="skeleton skeleton--card" />
    </div>
  </div>
);

const EditorMessageState = ({
  title,
  message,
  actionLabel,
  onAction,
  actionDisabled = false,
  secondaryActionLabel,
  onSecondaryAction,
  secondaryActionDisabled = false,
}: {
  readonly title: string;
  readonly message: string;
  readonly actionLabel: string;
  readonly onAction: () => void;
  readonly actionDisabled?: boolean;
  readonly secondaryActionLabel?: string;
  readonly onSecondaryAction?: () => void;
  readonly secondaryActionDisabled?: boolean;
}) => (
  <div className="editor-state editor-state--empty" role="alert">
    <AlertIcon className="empty-state__icon" />
    <div>
      <h3>{title}</h3>
      <p>{message}</p>
    </div>
    <div className="badge-row">
      <button
        type="button"
        className="button button--ghost"
        onClick={onAction}
        disabled={actionDisabled}
      >
        {actionLabel}
      </button>
      {secondaryActionLabel !== undefined && onSecondaryAction !== undefined ? (
        <button
          type="button"
          className="button"
          onClick={onSecondaryAction}
          disabled={secondaryActionDisabled}
        >
          {secondaryActionLabel}
        </button>
      ) : null}
    </div>
  </div>
);

const parseDurationDraft = (rawValue: string): number | null => {
  if (!/^\d+$/.test(rawValue)) {
    return null;
  }
  const parsed = Number(rawValue);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

export const StudioDocumentEditor = ({
  slug,
  fps,
  onDocumentChange,
  playheadFrame = 0,
  onPlayheadChange,
}: {
  readonly slug: string;
  readonly fps: number;
  readonly onDocumentChange?: (document: StudioDocumentContent | null) => void;
  readonly playheadFrame?: number;
  readonly onPlayheadChange?: (frame: number) => void;
}) => {
  const titleId = useId();
  const durationId = useId();
  const notesId = useId();
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editor, setEditor] = useState<StudioEditorDocumentState | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [reloadConfirmOpen, setReloadConfirmOpen] = useState(false);
  const [saveState, setSaveState] = useState<StudioEditorSaveState>(
    IDLE_STUDIO_EDITOR_SAVE_STATE,
  );
  const [jsonDrafts, setJsonDrafts] = useState<
    Readonly<Record<string, string>>
  >({});
  const [jsonErrors, setJsonErrors] = useState<
    Readonly<Record<string, string>>
  >({});
  const [durationDraft, setDurationDraft] =
    useState<StudioEditorDurationDraft | null>(null);
  const [recoveryPrompt, setRecoveryPrompt] =
    useState<StudioRecoveryPromptState | null>(null);
  const [recoveryWarning, setRecoveryWarning] = useState<string | null>(null);
  const [recoveryRestorePending, setRecoveryRestorePending] = useState(false);
  const [autosavePaused, setAutosavePaused] = useState(false);
  const [history, setHistory] = useState<StudioEditorHistory>(
    EMPTY_STUDIO_EDITOR_HISTORY,
  );
  const [imageAssets, setImageAssets] = useState<readonly StudioImageAsset[]>(
    [],
  );
  const [imageAssetStatus, setImageAssetStatus] =
    useState<ImageAssetPickerStatus>('idle');
  const [imageAssetError, setImageAssetError] = useState<string | null>(null);
  const [imageAssetReloadKey, setImageAssetReloadKey] = useState(0);
  const [initializing, setInitializing] = useState(false);
  const [initializeError, setInitializeError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishMessage, setPublishMessage] = useState<{
    readonly kind: 'success' | 'error';
    readonly message: string;
  } | null>(null);
  const [addSceneOpen, setAddSceneOpen] = useState(false);
  const [addSceneError, setAddSceneError] = useState<string | null>(null);
  const [audioAssetReloadKey, setAudioAssetReloadKey] = useState(0);
  const [assetManagerReloadKey, setAssetManagerReloadKey] = useState(0);
  const [recoveryAdapter] = useState<StudioRecoveryAdapter>(
    createBrowserStudioRecoveryAdapter,
  );
  const draftFieldState = getStudioEditorDraftFieldState(
    editor,
    jsonDrafts,
    durationDraft,
  );
  const hasDraftFieldEdits = draftFieldState.hasDraftFieldEdits;
  const isEditorDirty = draftFieldState.isDirty;
  const editorRef = useRef<StudioEditorDocumentState | null>(null);
  const jsonDraftsRef = useRef<Readonly<Record<string, string>>>({});
  const jsonErrorsRef = useRef<Readonly<Record<string, string>>>({});
  const durationDraftRef = useRef<StudioEditorDurationDraft | null>(null);
  const recoveryTimerRef = useRef<number | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const pendingRecoveryRef = useRef<PendingRecoverySnapshot | null>(null);
  const lastRecoveryFingerprintRef = useRef<string | null>(null);
  const lastSavedContentFingerprintRef = useRef<string | null>(null);
  const autosaveFingerprintRef = useRef<string | null>(null);
  const saveRef = useRef<
    (trigger?: 'manual' | 'autosave') => Promise<void>
  >(async () => undefined);
  const recoveryPromptRef = useRef<StudioRecoveryPromptState | null>(null);
  const recoveryRestoreRequestRef = useRef(0);
  const recoveryRestorePendingRef = useRef(false);
  const saveStateRef = useRef<StudioEditorSaveState>(
    IDLE_STUDIO_EDITOR_SAVE_STATE,
  );
  const activeSlugRef = useRef(slug);
  const loadGenerationRef = useRef(0);
  const loadedServerResponseRef = useRef<StudioDocumentResponse | null>(null);
  const lastSavedServerResponseRef = useRef<StudioDocumentResponse | null>(
    null,
  );
  const mountedRef = useRef(true);
  const saveInFlightRef = useRef(false);
  const dirtyRef = useRef(false);
  editorRef.current = editor;
  jsonDraftsRef.current = jsonDrafts;
  jsonErrorsRef.current = jsonErrors;
  durationDraftRef.current = durationDraft;
  recoveryPromptRef.current = recoveryPrompt;
  saveStateRef.current = saveState;
  activeSlugRef.current = slug;
  dirtyRef.current = isEditorDirty;

  const cancelRecoveryTimer = (): void => {
    if (recoveryTimerRef.current !== null) {
      window.clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
  };

  const cancelAutosaveTimer = (): void => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  };

  const cancelRecoveryRestoreRequest = (): void => {
    recoveryRestoreRequestRef.current += 1;
    recoveryRestorePendingRef.current = false;
    if (mountedRef.current) {
      setRecoveryRestorePending((current) =>
        current === false ? current : false,
      );
    }
  };

  const persistRecoverySnapshot = (
    pending: PendingRecoverySnapshot,
  ): boolean => {
    const result = recoveryAdapter.write(pending.slug, pending.record);
    if (!result.ok) {
      if (mountedRef.current) {
        setRecoveryWarning(formatRecoveryStorageWarning(result.message));
      }
      return false;
    }
    if (activeSlugRef.current === pending.slug) {
      lastRecoveryFingerprintRef.current = pending.fingerprint;
    }
    if (mountedRef.current) {
      setRecoveryWarning((current) => (current === null ? current : null));
      setRecoveryPrompt((current) => (current === null ? current : null));
    }
    return true;
  };

  const clearRecoveryRecord = (slugToClear: string): boolean => {
    cancelRecoveryTimer();
    cancelRecoveryRestoreRequest();
    pendingRecoveryRef.current = null;
    const result = recoveryAdapter.remove(slugToClear);
    if (!result.ok) {
      if (mountedRef.current) {
        setRecoveryWarning(formatRecoveryStorageWarning(result.message));
      }
      return false;
    }
    lastRecoveryFingerprintRef.current = null;
    if (mountedRef.current) {
      setRecoveryPrompt((current) => (current === null ? current : null));
      setRecoveryWarning((current) => (current === null ? current : null));
    }
    return true;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelRecoveryTimer();
      cancelAutosaveTimer();
      const pending = pendingRecoveryRef.current;
      pendingRecoveryRef.current = null;
      if (pending !== null) {
        // Keep the latest recovery snapshot when leaving or unmounting.
        recoveryAdapter.write(pending.slug, pending.record);
      }
    };
  }, [recoveryAdapter]);

  useEffect(() => {
    let cancelled = false;
    const generation = ++loadGenerationRef.current;
    const previousLoadedSlug =
      loadedServerResponseRef.current?.document.projectSlug ?? null;
    cancelRecoveryRestoreRequest();
    const pending = pendingRecoveryRef.current;
    if (pending !== null && pending.slug !== slug) {
      pendingRecoveryRef.current = null;
      persistRecoverySnapshot(pending);
    }
    cancelRecoveryTimer();
    cancelAutosaveTimer();
    pendingRecoveryRef.current = null;
    lastRecoveryFingerprintRef.current = null;
    lastSavedContentFingerprintRef.current = null;
    loadedServerResponseRef.current = null;
    lastSavedServerResponseRef.current = null;
    setAutosavePaused(false);
    setLoadStatus('loading');
    setLoadError(null);
    setEditor(null);
    setReloadConfirmOpen(false);
    setSaveState(IDLE_STUDIO_EDITOR_SAVE_STATE);
    setJsonDrafts({});
    setJsonErrors({});
    setDurationDraft(null);
    setRecoveryPrompt(null);
    setHistory(EMPTY_STUDIO_EDITOR_HISTORY);
    setImageAssets([]);
    setImageAssetStatus('idle');
    setImageAssetError(null);
    setInitializeError(null);
    setPublishMessage(null);
    setAddSceneOpen(false);
    setAddSceneError(null);
    if (previousLoadedSlug !== slug) {
      setRecoveryWarning(null);
    }

    fetchStudioDocument(slug)
      .then((response: StudioDocumentResponse) => {
        if (cancelled || loadGenerationRef.current !== generation) {
          return;
        }
        loadedServerResponseRef.current = response;
        lastSavedServerResponseRef.current = response;
        lastSavedContentFingerprintRef.current =
          getStudioDocumentSaveFingerprint(response.document);
        setEditor(createStudioEditorState(response));
        setLoadStatus('ready');
        const readResult = recoveryAdapter.read(slug);
        if (cancelled || loadGenerationRef.current !== generation) {
          return;
        }
        if (!readResult.ok) {
          lastRecoveryFingerprintRef.current = null;
          setRecoveryPrompt(null);
          setRecoveryWarning(
            formatRecoveryStorageWarning(readResult.message),
          );
          return;
        }
        if (readResult.record === null) {
          lastRecoveryFingerprintRef.current = null;
          setRecoveryPrompt(null);
          return;
        }
        lastRecoveryFingerprintRef.current =
          getStudioRecoveryRecordFingerprint(readResult.record);
        const inspection = inspectStudioRecovery(
          readResult.record,
          response,
        );
        if (inspection.status === 'available') {
          setRecoveryPrompt({status: 'available', record: inspection.record});
        } else if (inspection.status === 'conflict') {
          setRecoveryPrompt({status: 'conflict', record: inspection.record});
        } else {
          setRecoveryPrompt(null);
        }
      })
      .catch((caught: unknown) => {
        if (cancelled || loadGenerationRef.current !== generation) {
          return;
        }
        if (isStudioDocumentNotFoundError(caught)) {
          setLoadStatus('not-found');
          return;
        }
        setLoadError(
          caught instanceof Error
            ? caught.message
            : 'Could not load the Studio document.',
        );
        setLoadStatus('error');
      });

    return () => {
      cancelled = true;
    };
  }, [slug, reloadKey, recoveryAdapter]);

  useEffect(() => {
    onDocumentChange?.(
      loadStatus === 'ready' &&
        editor !== null &&
        editor.document.projectSlug === slug
        ? editor.document
        : null,
    );
  }, [editor?.document, loadStatus, onDocumentChange, slug]);

  useEffect(() => {
    if (
      loadStatus !== 'ready' ||
      editorRef.current?.document.projectSlug !== slug
    ) {
      return;
    }
    let cancelled = false;
    setImageAssetStatus('loading');
    setImageAssetError(null);
    fetchProjectAssets(slug)
      .then((response: unknown) => {
        if (cancelled) {
          return;
        }
        const assets = getSafeStudioImageAssets(slug, response);
        if (assets === null) {
          setImageAssets([]);
          setImageAssetStatus('error');
          setImageAssetError(
            'The local Studio API returned an unexpected asset list.',
          );
          return;
        }
        setImageAssets(assets);
        setImageAssetStatus('ready');
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return;
        }
        setImageAssets([]);
        setImageAssetStatus('error');
        setImageAssetError(
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Could not load local image assets.',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [slug, loadStatus, imageAssetReloadKey]);

  useEffect(() => {
    const loadedServer = loadedServerResponseRef.current;
    if (
      loadStatus !== 'ready' ||
      editor === null ||
      !isEditorDirty ||
      recoveryPrompt !== null ||
      loadedServer === null ||
      loadedServer.document.projectSlug !== slug ||
      editor.document.projectSlug !== slug
    ) {
      pendingRecoveryRef.current = null;
      return;
    }
    const record = createStudioRecoveryRecord(
      editor,
      jsonDrafts,
      durationDraft,
      Date.now(),
    );
    const savedResponse = lastSavedServerResponseRef.current;
    if (savedResponse !== null) {
      const savedDocument = {
        ...savedResponse.document,
        revision: editor.savedRevision,
      };
      const inspection = inspectStudioRecovery(record, {
        document: savedDocument,
        revision: editor.savedRevision,
        hash: editor.savedHash,
      });
      if (inspection.status === 'redundant') {
        pendingRecoveryRef.current = null;
        return;
      }
    }
    const fingerprint = getStudioRecoveryRecordFingerprint(record);
    if (fingerprint === lastRecoveryFingerprintRef.current) {
      pendingRecoveryRef.current = null;
      return;
    }
    const pending: PendingRecoverySnapshot = {
      slug,
      record,
      fingerprint,
      generation: loadGenerationRef.current,
    };
    pendingRecoveryRef.current = pending;
    const timer = window.setTimeout(() => {
      if (recoveryTimerRef.current === timer) {
        recoveryTimerRef.current = null;
      }
      if (pendingRecoveryRef.current === pending) {
        pendingRecoveryRef.current = null;
      }
      if (
        activeSlugRef.current !== pending.slug ||
        loadGenerationRef.current !== pending.generation
      ) {
        return;
      }
      persistRecoverySnapshot(pending);
    }, STUDIO_RECOVERY_DEBOUNCE_MS);
    recoveryTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (recoveryTimerRef.current === timer) {
        recoveryTimerRef.current = null;
      }
    };
  }, [
    slug,
    loadStatus,
    editor,
    jsonDrafts,
    durationDraft,
    recoveryPrompt,
    recoveryAdapter,
  ]);

  useEffect(() => {
    const unregister = registerUnsavedChangesGuard(() => {
      if (!dirtyRef.current) {
        return true;
      }
      return window.confirm(
        'Discard unsaved Studio document changes and leave this page?',
      );
    });
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!dirtyRef.current) {
        return;
      }
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  const performReload = (discardRecovery: boolean): void => {
    if (discardRecovery) {
      clearRecoveryRecord(slug);
    }
    setReloadConfirmOpen(false);
    setReloadKey((value) => value + 1);
  };

  const requestReload = (): void => {
    if (saveState.status === 'saving') {
      return;
    }
    if (
      requiresStudioEditorReloadConfirmation(editor, hasDraftFieldEdits)
    ) {
      setReloadConfirmOpen(true);
      return;
    }
    performReload(false);
  };

  const cancelReload = (): void => {
    setReloadConfirmOpen(false);
  };

  const restoreRecovery = async (): Promise<void> => {
    if (
      recoveryPrompt === null ||
      recoveryPrompt.status !== 'available' ||
      saveInFlightRef.current ||
      recoveryRestorePendingRef.current
    ) {
      return;
    }
    if (saveState.conflict || saveStateRef.current.conflict) {
      setRecoveryPrompt((current) =>
        convertStudioRecoveryPromptToConflict(current),
      );
      return;
    }
    const record = recoveryPrompt.record;
    if (record.projectSlug !== slug) {
      setRecoveryPrompt(null);
      return;
    }
    const restoreSlug = slug;
    const generation = loadGenerationRef.current;
    const requestId = ++recoveryRestoreRequestRef.current;
    cancelAutosaveTimer();
    recoveryRestorePendingRef.current = true;
    setRecoveryRestorePending(true);
    const isStillCurrent = (): boolean => {
      return (
        mountedRef.current &&
        activeSlugRef.current === restoreSlug &&
        loadGenerationRef.current === generation &&
        recoveryRestoreRequestRef.current === requestId &&
        recoveryPromptRef.current !== null &&
        recoveryPromptRef.current.status === 'available' &&
        recoveryPromptRef.current.record === record &&
        !saveStateRef.current.conflict
      );
    };
    try {
      const result = await revalidateStudioRecoveryForRestore(
        record,
        () => fetchStudioDocument(restoreSlug),
        isStillCurrent,
      );
      if (result.status === 'stale' || !isStillCurrent()) {
        return;
      }
      if (result.status === 'conflict') {
        setRecoveryPrompt({status: 'conflict', record});
        return;
      }
      if (result.status === 'error') {
        setRecoveryWarning(
          `Recovery restore check failed: ${result.message} The recovery record was kept and nothing was restored.`,
        );
        return;
      }
      const restored = restoreStudioRecoveryIntoEditor(
        record,
        result.server,
      );
      loadedServerResponseRef.current = result.server;
      lastSavedServerResponseRef.current = result.server;
      lastSavedContentFingerprintRef.current =
        getStudioDocumentSaveFingerprint(result.server.document);
      cancelRecoveryTimer();
      cancelAutosaveTimer();
      pendingRecoveryRef.current = null;
      setAutosavePaused(false);
      setEditor(restored.state);
      setJsonDrafts(restored.jsonDrafts);
      setJsonErrors(restored.jsonErrors);
      setDurationDraft(restored.durationDraft);
      setReloadConfirmOpen(false);
      setSaveState(IDLE_STUDIO_EDITOR_SAVE_STATE);
      setRecoveryPrompt(null);
      setHistory(EMPTY_STUDIO_EDITOR_HISTORY);
    } finally {
      if (
        mountedRef.current &&
        recoveryRestoreRequestRef.current === requestId
      ) {
        recoveryRestorePendingRef.current = false;
        setRecoveryRestorePending(false);
      }
    }
  };

  const discardRecovery = (): void => {
    if (recoveryPrompt === null || saveInFlightRef.current) {
      return;
    }
    if (recoveryPrompt.record.projectSlug !== slug) {
      setRecoveryPrompt(null);
      return;
    }
    clearRecoveryRecord(slug);
  };

  const selectedScene =
    editor === null
      ? null
      : selectStudioScene(
          editor.document,
          editor.selectedSceneId ?? editor.document.scenes[0]?.id ?? '',
        );
  const selectedSceneIndex =
    editor === null || selectedScene === null
      ? -1
      : editor.document.scenes.findIndex(
          (scene) => scene.id === selectedScene.id,
        );
  const saveStatus = saveState.status;
  const saveMessage = saveState.message;
  const saveConflict = saveState.conflict;
  const isSaving = saveStatus === 'saving';
  const safeFps = fps > 0 ? fps : 30;
  const properties =
    selectedScene === null ? [] : getEditableSceneProperties(selectedScene);
  const scenePropMetadata =
    selectedScene === null
      ? null
      : getStudioScenePropMetadata(selectedScene.component);
  const backgroundColorField =
    scenePropMetadata?.fields.find(
      (field) => field.name === 'backgroundColor',
    ) ?? null;
  const supportsSceneBackground = backgroundColorField !== null;
  const visibleProperties = properties.filter((property) => {
    if (property.name === 'backgroundColor' && supportsSceneBackground) {
      return false;
    }
    return !(
      selectedScene?.component === 'image' &&
      IMAGE_VISUAL_PROPERTY_SET.has(property.name)
    );
  });
  const minimumDuration =
    editor === null || selectedScene === null
      ? 1
      : getSceneMinimumDurationInFrames(editor.document, selectedScene.id);
  const validationIssues =
    editor === null ? [] : getStudioEditorValidationIssues(editor.document);
  const selectedSceneIssues =
    editor === null || selectedScene === null
      ? []
      : getSceneValidationIssues(editor.document, selectedScene.id);
  const selectedAnimationError =
    selectedSceneIssues.find((issue) => issue.field === 'animation')
      ?.message ?? null;
  const selectedSceneClip =
    editor === null || selectedScene === null
      ? null
      : [...editor.document.clips]
          .filter(
            (clip) =>
              clip.kind === 'scene' && clip.refId === selectedScene.id,
          )
          .sort((left, right) => {
            const startDiff = left.startFrame - right.startFrame;
            return startDiff !== 0
              ? startDiff
              : left.id.localeCompare(right.id);
          })[0] ?? null;
  const propValidationIssues: readonly StudioScenePropValidationIssue[] =
    selectedSceneIssues
      .filter((issue) => issue.field === 'props')
      .map((issue) => ({
        path: issue.propertyPath ?? '',
        message: issue.message,
      }));
  const backgroundError =
    propValidationIssues.find((issue) => issue.path === 'backgroundColor')
      ?.message ?? null;
  const selectedBackgroundValue =
    selectedScene !== null &&
    typeof selectedScene.props.backgroundColor === 'string'
      ? selectedScene.props.backgroundColor
      : '';
  const hasSelectedBackground =
    selectedScene !== null &&
    Object.hasOwn(selectedScene.props, 'backgroundColor');
  const unattachedPropIssues = propValidationIssues.filter((issue) => {
    return !properties.some(
      (property) =>
        issue.path === property.name ||
        issue.path.startsWith(`${property.name}.`) ||
        issue.path.startsWith(`${property.name}[`),
    );
  });
  const fieldError = (
    field: StudioSceneValidationField,
  ): string | null => {
    return (
      selectedSceneIssues.find((issue) => issue.field === field)?.message ??
      null
    );
  };
  const titleError = fieldError('title');
  const notesError = fieldError('notes');
  const durationRawValue =
    selectedScene === null
      ? ''
      : durationDraft?.sceneId === selectedScene.id
        ? durationDraft.rawValue
        : String(selectedScene.durationInFrames);
  const parsedDurationDraft = parseDurationDraft(durationRawValue);
  const durationError =
    editor === null || selectedScene === null
      ? null
      : parsedDurationDraft === null
        ? `Duration must be an integer between ${STUDIO_SCENE_DURATION_MIN} and ${STUDIO_SCENE_DURATION_MAX} frames.`
        : validateSceneDurationInFrames(
            editor.document,
            selectedScene.id,
            parsedDurationDraft,
          );
  const hasInvalidJson = Object.keys(jsonErrors).length > 0;
  const hasValidationBlocking =
    validationIssues.length > 0 ||
    hasInvalidJson ||
    durationError !== null;
  const canSave =
    editor !== null &&
    canSaveStudioEditorDocument(editor, {
      invalidJson: hasInvalidJson,
      invalidDurationDraft: durationError !== null,
      draftFieldEdits: hasDraftFieldEdits,
      saving: isSaving || recoveryRestorePending,
      conflict: saveConflict || recoveryPrompt?.status === 'conflict',
    });
  const canPublish =
    editor !== null &&
    !isEditorDirty &&
    !isSaving &&
    !recoveryRestorePending &&
    !publishing &&
    validationIssues.length === 0 &&
    !hasInvalidJson &&
    durationError === null &&
    !saveConflict &&
    recoveryPrompt?.status !== 'conflict';
  const exportBlocked =
    editor === null ||
    isEditorDirty ||
    isSaving ||
    recoveryRestorePending ||
    publishing ||
    validationIssues.length > 0 ||
    hasInvalidJson ||
    durationError !== null ||
    saveConflict ||
    recoveryPrompt?.status === 'conflict';

  const autosaveEligibility = getStudioAutosaveEligibility({
    state: editor,
    hasDraftFieldEdits,
    hasInvalidJson,
    hasInvalidDurationDraft: durationError !== null,
    saveInFlight: isSaving,
    conflict: saveConflict || recoveryPrompt?.status === 'conflict',
    autosavePaused:
      autosavePaused || recoveryPrompt !== null || recoveryRestorePending,
    reloadConfirmationOpen: reloadConfirmOpen,
    lastSavedContentFingerprint: lastSavedContentFingerprintRef.current,
  });
  const autosaveStatus = getStudioAutosaveStatus(
    autosaveEligibility,
    saveState,
  );
  const autosaveInvalidChanges =
    !autosaveEligibility.eligible &&
    (autosaveEligibility.reason === 'pending-field-drafts' ||
      autosaveEligibility.reason === 'validation-errors');
  const autosaveBadgeLabel =
    autosaveStatus.phase === 'conflict'
      ? 'Conflict'
      : autosaveStatus.phase === 'saving'
        ? 'Saving…'
        : autosaveStatus.phase === 'paused'
          ? 'Autosave paused'
          : autosaveInvalidChanges
            ? 'Invalid changes'
            : autosaveStatus.phase === 'saved'
              ? 'Saved'
              : isEditorDirty ||
                  autosaveEligibility.eligible ||
                  autosaveStatus.phase === 'blocked'
                ? 'Unsaved changes'
                : 'Saved';
  const autosaveBadgeInvalid =
    autosaveBadgeLabel === 'Conflict' ||
    autosaveBadgeLabel === 'Invalid changes';
  autosaveFingerprintRef.current = autosaveEligibility.eligible
    ? autosaveEligibility.contentFingerprint
    : null;

  const historyBlocked =
    editor === null ||
    loadStatus !== 'ready' ||
    isSaving ||
    saveInFlightRef.current ||
    recoveryRestorePending ||
    hasDraftFieldEdits ||
    durationDraft !== null ||
    hasInvalidJson ||
    saveConflict ||
    recoveryPrompt !== null ||
    reloadConfirmOpen;
  const canUndoHistoryAction =
    !historyBlocked && canUndoStudioHistory(history);
  const canRedoHistoryAction =
    !historyBlocked && canRedoStudioHistory(history);

  const resetAutosaveAfterValidEdit = (): void => {
    setAutosavePaused((current) => (current ? false : current));
    setSaveState((current) => {
      if (current.conflict) {
        return current;
      }
      if (current.status === 'error' || current.status === 'saved') {
        return IDLE_STUDIO_EDITOR_SAVE_STATE;
      }
      return current;
    });
  };

  const changeEditor = (
    updater: (
      current: StudioEditorDocumentState,
    ) => StudioEditorDocumentState,
    mergeKey: string | null = null,
  ): void => {
    if (editor === null || recoveryRestorePending) {
      return;
    }
    const next = updater(editor);
    if (next === editor) {
      return;
    }
    if (next.document !== editor.document) {
      setHistory((currentHistory) =>
        recordStudioHistoryEdit(currentHistory, {
          previousContent: studioDocumentContentFromDocument(editor.document),
          nextContent: studioDocumentContentFromDocument(next.document),
          mergeKey,
          now: Date.now(),
        }),
      );
    }
    setEditor(next);
    setReloadConfirmOpen(false);
    if (next.document !== editor.document) {
      resetAutosaveAfterValidEdit();
    } else if (saveState.status === 'saved') {
      setSaveState(IDLE_STUDIO_EDITOR_SAVE_STATE);
    }
  };

  const updateScene = (patch: StudioEditorScenePatch): void => {
    if (selectedScene === null) {
      return;
    }
    const fields: string[] = [];
    if (patch.title !== undefined) {
      fields.push('title');
    }
    if (patch.notes !== undefined) {
      fields.push('notes');
    }
    if (patch.durationInFrames !== undefined) {
      fields.push('durationInFrames');
    }
    if (patch.animation !== undefined) {
      fields.push('animation');
    }
    if (patch.props !== undefined) {
      for (const propertyName of Object.keys(patch.props).sort()) {
        fields.push(`prop:${propertyName}`);
      }
    }
    const mergeKey =
      fields.length > 0
        ? `scene:${selectedScene.id}:${fields.join('+')}`
        : null;
    changeEditor(
      (current) =>
        updateStudioEditorScene(current, selectedScene.id, patch),
      mergeKey,
    );
  };

  const updateProperty = (propertyName: string, value: unknown): void => {
    if (selectedScene === null) {
      return;
    }
    changeEditor(
      (current) =>
        updateStudioEditorSceneProperty(
          current,
          selectedScene.id,
          propertyName,
          value,
        ),
      `scene:${selectedScene.id}:prop:${propertyName}`,
    );
  };

  const removeProperty = (propertyName: string): void => {
    if (selectedScene === null) {
      return;
    }
    changeEditor(
      (current) =>
        removeStudioEditorSceneProperty(current, selectedScene.id, propertyName),
      `scene:${selectedScene.id}:prop:${propertyName}`,
    );
  };

  const updateBackgroundColor = (value: string): void => {
    if (value === '') {
      removeProperty('backgroundColor');
      return;
    }
    updateProperty('backgroundColor', value);
  };

  const handleAddScene = (
    sceneType: AddableSceneId,
    insertAtPlayhead: boolean,
  ): void => {
    if (editor === null || recoveryRestorePending) {
      return;
    }
    const input = {
      sceneType,
      insertionMode: insertAtPlayhead ? 'playhead' : 'append',
      ...(insertAtPlayhead ? {playheadFrame} : {}),
      ...(sceneType === 'image' && imageAssets.length > 0
        ? {imageSrc: imageAssets[0]?.path}
        : {}),
    };
    const result = addStudioEditorScene(editor, input);
    if (!result.ok) {
      setAddSceneError(result.message);
      return;
    }
    changeEditor(() => result.state, null);
    setAddSceneError(null);
    setAddSceneOpen(false);
    onPlayheadChange?.(result.startFrame);
  };

  const applyDocumentContentEdit = (
    nextContent: StudioDocumentContent,
    mergeKey: string,
  ): void => {
    if (editor === null || recoveryRestorePending) {
      return;
    }
    changeEditor((current) => {
      if (
        getStudioDocumentSaveFingerprint(current.document) ===
        getStudioDocumentSaveFingerprint(nextContent)
      ) {
        return current;
      }
      return applyStudioEditorDocumentContent(current, nextContent, true);
    }, mergeKey);
  };

  const updateDurationRawValue = (rawValue: string): void => {
    if (
      editor === null ||
      selectedScene === null ||
      recoveryRestorePending
    ) {
      return;
    }
    if (saveState.status === 'saved') {
      setSaveState(IDLE_STUDIO_EDITOR_SAVE_STATE);
    }
    setDurationDraft({sceneId: selectedScene.id, rawValue});
    const parsed = parseDurationDraft(rawValue);
    if (
      parsed === null ||
      validateSceneDurationInFrames(
        editor.document,
        selectedScene.id,
        parsed,
      ) !== null
    ) {
      return;
    }
    if (parsed !== selectedScene.durationInFrames) {
      updateScene({durationInFrames: parsed});
    }
    setDurationDraft(null);
  };

  const updateJsonPropertyRawValue = (
    sceneId: string,
    propertyName: string,
    rawValue: string,
  ): void => {
    if (editor === null || recoveryRestorePending) {
      return;
    }
    const key = `${sceneId}:${propertyName}`;
    const parsed = parseStudioJsonProperty(rawValue);
    if (!parsed.ok) {
      if (saveState.status === 'saved') {
        setSaveState(IDLE_STUDIO_EDITOR_SAVE_STATE);
      }
      setJsonDrafts((current) => ({...current, [key]: rawValue}));
      setJsonErrors((current) => ({
        ...current,
        [key]: parsed.message,
      }));
      return;
    }
    setJsonDrafts((current) => {
      if (!Object.hasOwn(current, key)) {
        return current;
      }
      const next = {...current};
      delete next[key];
      return next;
    });
    setJsonErrors((current) => {
      if (!Object.hasOwn(current, key)) {
        return current;
      }
      const next = {...current};
      delete next[key];
      return next;
    });
    changeEditor(
      (current) =>
        updateStudioEditorSceneProperty(
          current,
          sceneId,
          propertyName,
          parsed.value,
        ),
      `scene:${sceneId}:prop:${propertyName}`,
    );
  };

  const navigateHistory = (direction: 'undo' | 'redo'): void => {
    if (editor === null || historyBlocked) {
      return;
    }
    const currentContent = studioDocumentContentFromDocument(editor.document);
    const result =
      direction === 'undo'
        ? undoStudioHistory(history, currentContent)
        : redoStudioHistory(history, currentContent);
    if (result === null) {
      return;
    }
    cancelAutosaveTimer();
    cancelRecoveryTimer();
    pendingRecoveryRef.current = null;
    const savedFingerprint = lastSavedContentFingerprintRef.current;
    const dirty =
      savedFingerprint === null ||
      getStudioDocumentSaveFingerprint(result.content) !== savedFingerprint;
    setHistory(result.history);
    setEditor(
      applyStudioEditorDocumentContent(editor, result.content, dirty),
    );
    resetAutosaveAfterValidEdit();
    setReloadConfirmOpen(false);
  };

  const save = async (
    trigger: 'manual' | 'autosave' = 'manual',
  ): Promise<void> => {
    if (
      editor === null ||
      saveInFlightRef.current ||
      !canSave ||
      (trigger === 'autosave' && !autosaveEligibility.eligible)
    ) {
      return;
    }
    if (trigger === 'manual') {
      setAutosavePaused((current) => (current ? false : current));
    }
    saveInFlightRef.current = true;
    cancelAutosaveTimer();
    const saveSlug = slug;
    const saveGeneration = loadGenerationRef.current;
    const submittedSnapshot = createStudioEditorSaveSnapshot(
      editor,
      jsonDraftsRef.current,
      jsonErrorsRef.current,
      durationDraftRef.current,
    );
    const request = buildStudioDocumentWriteRequest(editor);
    setReloadConfirmOpen(false);
    setSaveState(createStudioEditorSavingState());
    try {
      const response: StudioDocumentWriteResponse = await saveStudioDocument(
        saveSlug,
        request,
      );
      const currentEditor = editorRef.current;
      if (
        currentEditor === null ||
        !mountedRef.current ||
        activeSlugRef.current !== saveSlug ||
        loadGenerationRef.current !== saveGeneration
      ) {
        return;
      }
      const currentSnapshot = createStudioEditorSaveSnapshot(
        currentEditor,
        jsonDraftsRef.current,
        jsonErrorsRef.current,
        durationDraftRef.current,
      );
      const application = applyStudioDocumentSaveResponseWithDrafts(
        currentSnapshot,
        submittedSnapshot,
        response,
      );
      if (application.editor !== currentEditor) {
        setEditor(application.editor);
      }
      loadedServerResponseRef.current = response;
      lastSavedServerResponseRef.current = response;
      lastSavedContentFingerprintRef.current =
        getStudioDocumentSaveFingerprint(response.document);
      setAutosavePaused(false);
      if (canClearStudioRecoveryAfterSave(application, response)) {
        clearRecoveryRecord(saveSlug);
      }
      setSaveState(
        createStudioEditorSavedState(
          response,
          application.preservedNewerEdits,
        ),
      );
    } catch (caught: unknown) {
      if (
        mountedRef.current &&
        activeSlugRef.current === saveSlug &&
        loadGenerationRef.current === saveGeneration
      ) {
        const nextSaveState = createStudioEditorSaveErrorState(caught);
        setSaveState(nextSaveState);
        setAutosavePaused(true);
        if (nextSaveState.conflict) {
          cancelRecoveryRestoreRequest();
          setRecoveryPrompt((current) =>
            convertStudioRecoveryPromptToConflict(current),
          );
        }
      }
    } finally {
      saveInFlightRef.current = false;
    }
  };
  saveRef.current = save;

  const initializeDocument = async (): Promise<void> => {
    if (initializing) {
      return;
    }
    setInitializing(true);
    setInitializeError(null);
    try {
      await initializeStudioDocument(slug);
      if (mountedRef.current && activeSlugRef.current === slug) {
        setReloadKey((value) => value + 1);
      }
    } catch (caught: unknown) {
      if (mountedRef.current && activeSlugRef.current === slug) {
        setInitializeError(
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Could not create a Studio document from this project.',
        );
      }
    } finally {
      if (mountedRef.current) {
        setInitializing(false);
      }
    }
  };

  const publishDocument = async (): Promise<void> => {
    if (
      editor === null ||
      publishing ||
      isEditorDirty ||
      isSaving ||
      recoveryRestorePending ||
      validationIssues.length > 0 ||
      hasInvalidJson ||
      durationError !== null ||
      saveConflict ||
      recoveryPrompt?.status === 'conflict'
    ) {
      return;
    }
    if (
      !window.confirm(
        'Publish saved Studio scenes to canonical project files? Existing canonical files are backed up first, validated, and restored on failure. Studio overlays/audio remain in studio.json.',
      )
    ) {
      return;
    }
    const publishSlug = slug;
    setPublishing(true);
    setPublishMessage(null);
    try {
      const response = await publishStudioDocument(publishSlug);
      if (mountedRef.current && activeSlugRef.current === publishSlug) {
        const warningText =
          response.warnings.length > 0
            ? ` ${response.warnings.join(' ')}`
            : '';
        setPublishMessage({
          kind: 'success',
          message: `Published ${response.planKind} changes (${response.durationInFrames} frames) to ${response.updatedFiles.join(', ')}. Backup: ${response.backupPath}.${warningText} Run npm run sync to refresh the generated CLI preview/render registry.`,
        });
      }
    } catch (caught: unknown) {
      if (mountedRef.current && activeSlugRef.current === publishSlug) {
        setPublishMessage({
          kind: 'error',
          message:
            caught instanceof Error && caught.message.trim().length > 0
              ? caught.message
              : 'Studio publish failed safely.',
        });
      }
    } finally {
      if (mountedRef.current) {
        setPublishing(false);
      }
    }
  };

  useEffect(() => {
    if (!autosaveEligibility.eligible) {
      return;
    }
    const fingerprint = autosaveEligibility.contentFingerprint;
    const delayMs = autosaveEligibility.delayMs;
    const timer = window.setTimeout(() => {
      if (autosaveTimerRef.current === timer) {
        autosaveTimerRef.current = null;
      }
      if (autosaveFingerprintRef.current !== fingerprint) {
        return;
      }
      void saveRef.current('autosave');
    }, delayMs);
    autosaveTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (autosaveTimerRef.current === timer) {
        autosaveTimerRef.current = null;
      }
    };
  }, [
    autosaveEligibility.eligible ? autosaveEligibility.contentFingerprint : null,
    autosaveEligibility.eligible ? autosaveEligibility.delayMs : null,
  ]);

  return (
    <section className="panel editor-panel" aria-labelledby={`${titleId}-panel`}>
      <div className="panel__heading panel__heading--compact">
        <div>
          <p className="panel__eyebrow">Studio document</p>
          <h2 id={`${titleId}-panel`}>Scene editor</h2>
        </div>
        <div className="editor-header-meta">
          {editor ? (
            <>
              <span className="count-pill">
                <LayersIcon className="icon icon--sm" />
                {editor.document.scenes.length}{' '}
                {editor.document.scenes.length === 1 ? 'scene' : 'scenes'}
              </span>
              <span className="count-pill mono">
                rev {editor.savedRevision}
              </span>
            </>
          ) : null}
        </div>
      </div>

      {loadStatus === 'loading' ? <EditorLoadingState /> : null}

      {loadStatus === 'not-found' ? (
        <EditorMessageState
          title="No Studio document found"
          message={
            initializeError ??
            'This project does not have a saved Studio document sidecar yet. The preview falls back to canonical project files until a Studio document exists.'
          }
          actionLabel="Check again"
          onAction={requestReload}
          secondaryActionLabel={
            initializing
              ? 'Creating Studio document…'
              : 'Create Studio document from project'
          }
          onSecondaryAction={() => {
            void initializeDocument();
          }}
          secondaryActionDisabled={initializing}
        />
      ) : null}

      {loadStatus === 'error' ? (
        <EditorMessageState
          title="Could not load the Studio document"
          message={loadError ?? 'The Studio document could not be loaded safely.'}
          actionLabel="Try again"
          onAction={requestReload}
        />
      ) : null}

      {loadStatus === 'ready' && editor !== null ? (
        <>
          <div className="editor-toolbar">
            <div className="badge-row">
              <span
                className={`badge ${
                  autosaveBadgeInvalid
                    ? 'badge--invalid'
                    : autosaveBadgeLabel === 'Saved'
                      ? 'badge--valid'
                      : 'badge--accent'
                }`}
              >
                {autosaveBadgeInvalid ? (
                  <AlertIcon className="icon icon--xs" />
                ) : autosaveBadgeLabel === 'Saved' ? (
                  <CheckIcon className="icon icon--xs" />
                ) : null}
                {autosaveBadgeLabel}
              </span>
              <span className="editor-doc-meta mono">
                {editor.document.projectSlug} · {editor.document.durationInFrames}{' '}
                frames · hash {editor.savedHash.slice(0, 12)}
              </span>
            </div>
            <div className="editor-actions">
              <button
                type="button"
                className="button button--ghost"
                onClick={() => navigateHistory('undo')}
                disabled={!canUndoHistoryAction}
                title="Undo last document edit"
              >
                Undo
              </button>
              <button
                type="button"
                className="button button--ghost"
                onClick={() => navigateHistory('redo')}
                disabled={!canRedoHistoryAction}
                title="Redo last undone document edit"
              >
                Redo
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  void save('manual');
                }}
                disabled={!canSave}
              >
                {isSaving
                  ? 'Saving…'
                  : !isEditorDirty
                    ? 'Saved'
                    : 'Save changes'}
              </button>
              <button
                type="button"
                className="button button--ghost"
                onClick={() => {
                  void publishDocument();
                }}
                disabled={!canPublish}
                title="Explicitly publish saved Studio scenes to canonical project files"
              >
                {publishing ? 'Publishing…' : 'Publish to project'}
              </button>
              <button
                type="button"
                className="button button--ghost"
                onClick={requestReload}
                disabled={isSaving}
              >
                {isEditorDirty ? 'Discard changes and reload' : 'Reload'}
              </button>
            </div>
          </div>

          {recoveryPrompt !== null ? (
            <div
              className={`editor-banner ${
                recoveryPrompt.status === 'conflict'
                  ? 'editor-banner--conflict'
                  : ''
              }`}
              role={recoveryPrompt.status === 'conflict' ? 'alert' : 'status'}
            >
              <AlertIcon className="icon icon--sm" />
              <div>
                {recoveryPrompt.status === 'available' ? (
                  <>
                    <strong>Recovered local draft available</strong>
                    <span>
                      Unsaved changes from an earlier browser session are
                      stored locally. Restore them into the editor or discard
                      them explicitly. The server document has not been
                      changed.
                    </span>
                    <button
                      type="button"
                      className="button editor-banner__action"
                      onClick={() => {
                        void restoreRecovery();
                      }}
                      disabled={isSaving || recoveryRestorePending}
                    >
                      {recoveryRestorePending
                        ? 'Checking recovery…'
                        : 'Restore recovery'}
                    </button>
                    <button
                      type="button"
                      className="button button--ghost editor-banner__action"
                      onClick={discardRecovery}
                      disabled={isSaving}
                    >
                      Discard recovery
                    </button>
                  </>
                ) : (
                  <>
                    <strong>Recovery conflict</strong>
                    <span>
                      The server Studio document changed after this local
                      recovery draft was saved. The recovery draft cannot be
                      restored automatically. Discard it explicitly to
                      continue.
                    </span>
                    <button
                      type="button"
                      className="button button--ghost editor-banner__action"
                      onClick={discardRecovery}
                      disabled={isSaving}
                    >
                      Discard recovery
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : null}

          {recoveryWarning !== null ? (
            <div className="editor-banner" role="status">
              <AlertIcon className="icon icon--sm" />
              <div>
                <span>{recoveryWarning}</span>
              </div>
            </div>
          ) : null}

          {saveMessage ? (
            <div
              className={`editor-banner ${
                saveConflict
                  ? 'editor-banner--conflict'
                  : saveStatus === 'error'
                    ? 'editor-banner--error'
                    : 'editor-banner--saved'
              }`}
              role={saveStatus === 'error' ? 'alert' : 'status'}
            >
              {saveConflict ? (
                <AlertIcon className="icon icon--sm" />
              ) : saveStatus === 'error' ? (
                <AlertIcon className="icon icon--sm" />
              ) : (
                <CheckIcon className="icon icon--sm" />
              )}
              <div>
                <span>{saveMessage}</span>
                {saveConflict ? (
                  <button
                    type="button"
                    className="button button--ghost editor-banner__action"
                    onClick={requestReload}
                    disabled={isSaving}
                  >
                    Reload latest
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {publishMessage !== null ? (
            <div
              className={`editor-banner ${
                publishMessage.kind === 'error'
                  ? 'editor-banner--error'
                  : 'editor-banner--saved'
              }`}
              role={publishMessage.kind === 'error' ? 'alert' : 'status'}
            >
              {publishMessage.kind === 'error' ? (
                <AlertIcon className="icon icon--sm" />
              ) : (
                <CheckIcon className="icon icon--sm" />
              )}
              <div>
                <span>{publishMessage.message}</span>
              </div>
            </div>
          ) : null}

          {hasValidationBlocking ? (
            <div className="editor-banner editor-banner--error" role="alert">
              <AlertIcon className="icon icon--sm" />
              <div>
                <span>
                  Resolve the highlighted field errors before saving.
                </span>
              </div>
            </div>
          ) : null}

          {reloadConfirmOpen ? (
            <div
              className="editor-confirm"
              role="alertdialog"
              aria-labelledby={`${titleId}-reload-confirm`}
            >
              <div>
                <strong id={`${titleId}-reload-confirm`}>
                  Discard unsaved changes and reload?
                </strong>
                <p>
                  Reloading reads the latest saved Studio document and discards
                  your local draft.
                </p>
              </div>
              <div className="editor-confirm__actions">
                <button
                  type="button"
                  className="button"
                  onClick={() => performReload(true)}
                  disabled={isSaving}
                >
                  Confirm discard and reload
                </button>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={cancelReload}
                  disabled={isSaving}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          <div className="editor-layout">
            <div className="editor-scene-picker">
              <div className="editor-scene-picker__header">
                <p className="editor-subheading">Scenes</p>
                <button
                  type="button"
                  className="button button--ghost editor-banner__action"
                  onClick={() => {
                    setAddSceneError(null);
                    setImageAssetReloadKey((value) => value + 1);
                    setAddSceneOpen(true);
                  }}
                  disabled={recoveryRestorePending}
                >
                  Add Scene
                </button>
              </div>
              <div
                className="editor-scene-list"
                role="listbox"
                aria-label="Studio document scenes"
              >
                {editor.document.scenes.map((scene, index) => {
                  const active = scene.id === selectedScene?.id;
                  return (
                    <button
                      key={scene.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`editor-scene-item ${
                        active ? 'editor-scene-item--active' : ''
                      }`}
                      disabled={recoveryRestorePending}
                      onClick={() => {
                        changeEditor((current) =>
                          selectStudioEditorScene(current, scene.id),
                        );
                      }}
                    >
                      <span className="editor-scene-item__index mono">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span className="editor-scene-item__body">
                        <strong className="editor-scene-item__title">
                          {scene.title || 'Untitled scene'}
                        </strong>
                        <span className="editor-scene-item__meta">
                          {scene.component} · {scene.durationInFrames} frames
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedScene ? (
              <div className="editor-scene-form">
                <div className="editor-scene-heading">
                  <div>
                    <p className="panel__eyebrow">
                      Scene {String(selectedSceneIndex + 1).padStart(2, '0')}
                    </p>
                    <h3>{selectedScene.title || 'Untitled scene'}</h3>
                  </div>
                  <div className="badge-row">
                    <span className="chip">{selectedScene.component}</span>
                    {selectedScene.slot ? (
                      <span className="chip">{selectedScene.slot}</span>
                    ) : null}
                  </div>
                </div>

                <div className="editor-form-grid">
                  <div className="editor-field editor-field--wide">
                    <label htmlFor={titleId}>Scene title</label>
                    <input
                      id={titleId}
                      className="editor-input"
                      type="text"
                      value={selectedScene.title}
                      maxLength={STUDIO_SCENE_TITLE_MAX_LENGTH}
                      disabled={recoveryRestorePending}
                      aria-invalid={titleError !== null}
                      onChange={(event) =>
                        updateScene({title: event.target.value})
                      }
                    />
                    {titleError !== null ? (
                      <p className="editor-field__error" role="alert">
                        {titleError}
                      </p>
                    ) : null}
                  </div>

                  <div className="editor-field">
                    <label htmlFor={durationId}>Duration (frames)</label>
                    <input
                      id={durationId}
                      className="editor-input"
                      type="number"
                      min={minimumDuration}
                      max={STUDIO_SCENE_DURATION_MAX}
                      step={1}
                      value={durationRawValue}
                      disabled={recoveryRestorePending}
                      aria-invalid={durationError !== null}
                      onChange={(event) =>
                        updateDurationRawValue(event.target.value)
                      }
                    />
                    {durationError !== null ? (
                      <p className="editor-field__error" role="alert">
                        {durationError}
                      </p>
                    ) : (
                      <p className="editor-field__hint">
                        {formatDurationSeconds(
                          selectedScene.durationInFrames / safeFps,
                        )}{' '}
                        ·{' '}
                        {formatTimecode(
                          selectedScene.durationInFrames / safeFps,
                        )}
                        {minimumDuration > 1
                          ? ` · minimum ${minimumDuration} frames for existing clips`
                          : ''}
                      </p>
                    )}
                  </div>

                  <div className="editor-field editor-field--wide">
                    <label htmlFor={notesId}>Notes</label>
                    <textarea
                      id={notesId}
                      className="editor-textarea"
                      rows={2}
                      maxLength={STUDIO_SCENE_NOTES_MAX_LENGTH}
                      value={selectedScene.notes ?? ''}
                      disabled={recoveryRestorePending}
                      aria-invalid={notesError !== null}
                      onChange={(event) =>
                        updateScene({notes: event.target.value})
                      }
                    />
                    {notesError !== null ? (
                      <p className="editor-field__error" role="alert">
                        {notesError}
                      </p>
                    ) : null}
                  </div>
                </div>

                {supportsSceneBackground ? (
                  <div className="editor-scene-background">
                    <div className="editor-props__heading">
                      <div>
                        <p className="panel__eyebrow">Scene styling</p>
                        <h3>Scene background</h3>
                      </div>
                    </div>
                    <SceneBackgroundColorField
                      value={selectedBackgroundValue}
                      hasValue={hasSelectedBackground}
                      error={backgroundError}
                      disabled={recoveryRestorePending}
                      onChange={updateBackgroundColor}
                      onReset={() => removeProperty('backgroundColor')}
                    />
                  </div>
                ) : null}

                <StudioSceneAnimationEditor
                  scene={selectedScene}
                  error={selectedAnimationError}
                  disabled={recoveryRestorePending}
                  onChange={(animation) => updateScene({animation})}
                />

                <StudioSceneTransitionEditor
                  document={editor.document}
                  clipId={selectedSceneClip?.id ?? null}
                  disabled={recoveryRestorePending}
                  onApplyDocument={applyDocumentContentEdit}
                />

                <div className="editor-props">
                  <div className="editor-props__heading">
                    <div>
                      <p className="panel__eyebrow">Content & visuals</p>
                      <h3>Scene properties</h3>
                    </div>
                    <span className="count-pill">
                      <FilmIcon className="icon icon--sm" />
                      {visibleProperties.length}{' '}
                      {visibleProperties.length === 1 ? 'field' : 'fields'}
                    </span>
                  </div>
                  {visibleProperties.length > 0 ? (
                    <div className="editor-form-grid">
                      {visibleProperties.map((property) => {
                        const propertyKey = `${selectedScene.id}:${property.name}`;
                        const metadataField =
                          scenePropMetadata?.fields.find(
                            (field) => field.name === property.name,
                          ) ?? null;
                        const hasJsonDraft =
                          Object.hasOwn(jsonDrafts, propertyKey) ||
                          Object.hasOwn(jsonErrors, propertyKey);
                        const isImageAssetField = isStudioImageSrcProperty(
                          selectedScene.component,
                          property.name,
                        );
                        return (
                          <ScenePropertyField
                            key={propertyKey}
                            property={property}
                            disabled={recoveryRestorePending}
                            metadataField={metadataField}
                            validationErrors={propValidationIssues}
                            projectSlug={editor.document.projectSlug}
                            assetPicker={
                              isImageAssetField ? (
                                <ImageAssetPicker
                                  slug={editor.document.projectSlug}
                                  selectedPath={
                                    typeof property.value === 'string'
                                      ? property.value
                                      : ''
                                  }
                                  assets={imageAssets}
                                  status={imageAssetStatus}
                                  errorMessage={imageAssetError}
                                  disabled={recoveryRestorePending}
                                  onSelect={(assetPath) =>
                                    updateProperty(property.name, assetPath)
                                  }
                                  onReload={() =>
                                    setImageAssetReloadKey((value) => value + 1)
                                  }
                                />
                              ) : undefined
                            }
                            forceJsonEditor={
                              property.kind === 'json' && hasJsonDraft
                            }
                            jsonRawValue={
                              property.kind === 'json'
                                ? (jsonDrafts[propertyKey] ??
                                  stringifyJsonProperty(property.value))
                                : undefined
                            }
                            jsonError={
                              property.kind === 'json'
                                ? (jsonErrors[propertyKey] ?? null)
                                : null
                            }
                            onJsonChange={(rawValue) =>
                              updateJsonPropertyRawValue(
                                selectedScene.id,
                                property.name,
                                rawValue,
                              )
                            }
                            onChange={(value) =>
                              updateProperty(property.name, value)
                            }
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <p className="editor-empty-props">
                      This scene has no editable props in the current Studio
                      document.
                    </p>
                  )}
                  {selectedScene.component === 'image' ? (
                    <ImageVisualControls
                      props={selectedScene.props}
                      errors={propValidationIssues}
                      disabled={recoveryRestorePending}
                      onChange={(patch) => updateScene({props: patch})}
                    />
                  ) : null}
                  {unattachedPropIssues.map((issue) => (
                    <p
                      key={`${issue.path}-${issue.message}`}
                      className="editor-field__error"
                      role="alert"
                    >
                      {issue.message}
                    </p>
                  ))}
                  <p className="panel__note">
                    Properties are edited from the selected scene&apos;s
                    existing <code>props</code> object. Background and visual
                    fields are available when present in the component
                    contract.
                  </p>
                </div>
              </div>
            ) : (
              <div className="editor-empty-props" role="status">
                No scene is selected.
              </div>
            )}
          </div>
          <div className="editor-overlays-panel">
            <StudioOverlayEditor
              document={editor.document}
              disabled={recoveryRestorePending}
              onApplyDocument={applyDocumentContentEdit}
            />
          </div>
          <div className="editor-timeline-panel">
            <StudioTimelineEditor
              document={editor.document}
              playheadFrame={playheadFrame}
              fps={safeFps}
              selectedSceneId={selectedScene?.id ?? null}
              disabled={recoveryRestorePending}
              onPlayheadChange={(frame) => onPlayheadChange?.(frame)}
              onSelectScene={(sceneId) => {
                changeEditor((current) =>
                  selectStudioEditorScene(current, sceneId),
                );
              }}
              onApplyDocument={applyDocumentContentEdit}
            />
          </div>
          <div className="editor-image-generation-panel">
            <StudioImageGenerationPanel
              slug={slug}
              document={editor.document}
              selectedSceneId={selectedScene?.id ?? null}
              disabled={recoveryRestorePending}
              imageAssets={imageAssets}
              imageAssetStatus={imageAssetStatus}
              onReloadImageAssets={() =>
                setImageAssetReloadKey((value) => value + 1)
              }
              onApplyDocument={applyDocumentContentEdit}
              onSelectScene={(sceneId) => {
                changeEditor((current) =>
                  selectStudioEditorScene(current, sceneId),
                );
              }}
              onAssetsChanged={() => {
                setImageAssetReloadKey((value) => value + 1);
                setAssetManagerReloadKey((value) => value + 1);
              }}
            />
          </div>
          <div className="editor-assets-panel">
            <StudioAssetManager
              slug={slug}
              disabled={recoveryRestorePending}
              externalReloadKey={assetManagerReloadKey}
              onAssetsChanged={(kind) => {
                setImageAssetReloadKey((value) => value + 1);
                setAssetManagerReloadKey((value) => value + 1);
                if (kind === 'audio') {
                  setAudioAssetReloadKey((value) => value + 1);
                }
              }}
            />
          </div>
          <div className="editor-voiceover-panel">
            <StudioVoiceoverEditor
              slug={slug}
              document={editor.document}
              fps={safeFps}
              disabled={recoveryRestorePending}
              onApplyDocument={applyDocumentContentEdit}
              onAudioAssetsChanged={() => {
                setAudioAssetReloadKey((value) => value + 1);
                setAssetManagerReloadKey((value) => value + 1);
              }}
            />
          </div>
          <div className="editor-audio-panel">
            <StudioAudioEditor
              slug={slug}
              document={editor.document}
              disabled={recoveryRestorePending}
              reloadKey={audioAssetReloadKey}
              onApplyDocument={applyDocumentContentEdit}
            />
          </div>
          <div className="editor-export-panel">
            <StudioExportPanel slug={slug} exportBlocked={exportBlocked} />
          </div>
        </>
      ) : null}

      <p className="panel__note">
        Saves update only the approved <code>studio.json</code> sidecar using
        optimistic revision and hash checks. Use <strong>Publish to project</strong>{' '}
        to explicitly update canonical <code>script.json</code>/
        <code>scene-plan.json</code> and <code>project.json</code> with a backup
        and validation; canonical files are never changed automatically.
      </p>
      {addSceneOpen && editor !== null ? (
        <AddSceneDialog
          error={addSceneError}
          disabled={recoveryRestorePending}
          playheadFrame={playheadFrame}
          imageAssets={imageAssets}
          imageAssetsLoading={
            imageAssetStatus === 'idle' || imageAssetStatus === 'loading'
          }
          onClose={() => {
            setAddSceneOpen(false);
            setAddSceneError(null);
          }}
          onAddScene={handleAddScene}
        />
      ) : null}
    </section>
  );
};
