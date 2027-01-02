import {useEffect, useId, useRef, useState} from 'react';
import type {KeyboardEvent} from 'react';
import type {StudioImageAsset} from '../../shared/api';
import {
  ADDABLE_SCENE_DEFINITIONS,
  type AddableSceneId,
} from '../studio-add-scene';
import {AlertIcon} from './Icons';

const getFocusableElements = (container: HTMLElement | null): HTMLElement[] => {
  if (container === null) {
    return [];
  }
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.getAttribute('aria-hidden') !== 'true');
};

export const AddSceneDialog = ({
  error,
  disabled,
  playheadFrame,
  imageAssets,
  imageAssetsLoading,
  onClose,
  onAddScene,
}: {
  readonly error: string | null;
  readonly disabled: boolean;
  readonly playheadFrame: number;
  readonly imageAssets: readonly StudioImageAsset[];
  readonly imageAssetsLoading: boolean;
  readonly onClose: () => void;
  readonly onAddScene: (
    sceneType: AddableSceneId,
    insertAtPlayhead: boolean,
  ) => void;
}) => {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [insertAtPlayhead, setInsertAtPlayhead] = useState(false);

  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    openerRef.current = opener;
    const firstOption =
      gridRef.current?.querySelector<HTMLButtonElement>(
        '.add-scene-option:not(:disabled)',
      ) ?? null;
    (firstOption ?? dialogRef.current)?.focus();
    return () => {
      if (opener !== null && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape' && !disabled) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [disabled, onClose]);

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') {
      return;
    }
    const focusable = getFocusableElements(dialogRef.current);
    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current?.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === dialogRef.current) {
        event.preventDefault();
        last?.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (
      !['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(
        event.key,
      )
    ) {
      return;
    }
    const options = Array.from(
      gridRef.current?.querySelectorAll<HTMLButtonElement>(
        '.add-scene-option:not(:disabled)',
      ) ?? [],
    );
    if (options.length === 0) {
      return;
    }
    const currentIndex = options.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    let nextIndex = currentIndex;
    if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = options.length - 1;
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length;
    } else {
      nextIndex =
        currentIndex <= 0 ? options.length - 1 : currentIndex - 1;
    }
    event.preventDefault();
    options[nextIndex]?.focus();
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !disabled) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card modal-card--add-scene"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <div className="modal-card__header">
          <div>
            <p className="panel__eyebrow">Studio document</p>
            <h2 id={titleId}>Add scene</h2>
            <p id={descriptionId} className="editor-field__hint">
              Add a reusable scene with valid contract defaults. Choose where
              the scene is inserted, then edit it before saving.
            </p>
          </div>
          <button
            type="button"
            className="button button--ghost modal-card__close"
            onClick={onClose}
            disabled={disabled}
            aria-label="Close add scene dialog"
          >
            ×
          </button>
        </div>
        <div className="modal-card__body">
          <div className="editor-field">
            <label className="editor-checkbox" htmlFor="add-scene-insert-playhead">
              <input
                id="add-scene-insert-playhead"
                type="checkbox"
                checked={insertAtPlayhead}
                disabled={disabled}
                onChange={(event) => setInsertAtPlayhead(event.target.checked)}
              />
              <span>
                Insert at current playhead (frame {playheadFrame}) instead of
                appending
              </span>
            </label>
            <p className="editor-field__hint">
              Append is the default. Playhead insertion requires a clip boundary
              or free space and shifts later clips only when needed; locked
              tracks are never modified.
            </p>
          </div>
          {error !== null ? (
            <div className="editor-banner editor-banner--error" role="alert">
              <AlertIcon className="icon icon--sm" />
              <div>
                <span>{error}</span>
              </div>
            </div>
          ) : null}
          <p className="editor-field__hint" role="status">
            {imageAssetsLoading
              ? 'Loading local image assets…'
              : imageAssets.length > 0
                ? `Image scenes reuse the existing local image asset "${imageAssets[0]?.path ?? ''}". You can select or import another image in the Asset Manager after adding the scene.`
                : 'No local image assets found. Import an image in the Asset Manager before adding an Image scene; image scenes cannot be created without an existing local image file.'}
          </p>
          <div
            ref={gridRef}
            className="add-scene-grid"
            role="group"
            aria-label="Available reusable scene types"
            onKeyDown={handleGridKeyDown}
          >
            {ADDABLE_SCENE_DEFINITIONS.map((definition) => (
              <button
                key={definition.id}
                type="button"
                className="add-scene-option"
                aria-label={`Add ${definition.label} scene`}
                disabled={disabled}
                onClick={() => onAddScene(definition.id, insertAtPlayhead)}
              >
                <strong>{definition.label}</strong>
                <span>{definition.description}</span>
                <span className="add-scene-option__meta mono">
                  {definition.id} · {definition.slot} ·{' '}
                  {definition.durationInFrames} frames
                </span>
              </button>
            ))}
          </div>
          <div className="modal-card__actions">
            <button
              type="button"
              className="button button--ghost"
              onClick={onClose}
              disabled={disabled}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
