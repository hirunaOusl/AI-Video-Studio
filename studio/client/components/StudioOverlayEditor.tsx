import {useState} from 'react';
import type {
  StudioDocumentContent,
  StudioOverlay,
  StudioTransition,
} from '../../shared/studio-document';
import {isValidStudioImageAssetPath} from '../../shared/assets';
import {
  validateStudioDocumentContent,
} from '../../shared/studio-timeline';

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

const commonFields = (
  position: StudioOverlay['position'],
  durationInFrames: number,
  opacity: number | undefined,
) => ({
  position,
  durationInFrames,
  ...(opacity !== undefined ? {opacity} : {}),
});

const describeOverlay = (overlay: StudioOverlay): string => {
  if (overlay.kind === 'text') {
    return overlay.text;
  }
  if (overlay.kind === 'image') {
    return overlay.alt;
  }
  return overlay.shape;
};

export const StudioOverlayEditor = ({
  document,
  disabled,
  onApplyDocument,
}: {
  readonly document: StudioDocumentContent;
  readonly disabled: boolean;
  readonly onApplyDocument: (
    nextDocument: StudioDocumentContent,
    mergeKey: string,
  ) => void;
}) => {
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(
    document.overlays[0]?.id ?? null,
  );
  const [feedback, setFeedback] = useState<string | null>(null);

  const selectedOverlay =
    selectedOverlayId === null
      ? undefined
      : document.overlays.find((overlay) => overlay.id === selectedOverlayId);

  const applyCandidate = (
    candidate: StudioDocumentContent,
    mergeKey: string,
  ): boolean => {
    const validation = validateStudioDocumentContent(candidate);
    if (!validation.ok) {
      setFeedback(
        validation.errors[0]?.message ?? 'Overlay edit is not valid.',
      );
      return false;
    }
    setFeedback(null);
    onApplyDocument(candidate, mergeKey);
    return true;
  };

  const handleAdd = (kind: StudioOverlay['kind']): void => {
    const overlayIds = new Set(document.overlays.map((overlay) => overlay.id));
    const trackIds = new Set(document.tracks.map((track) => track.id));
    const clipIds = new Set(document.clips.map((clip) => clip.id));
    const overlayId = makeUniqueId('overlay', overlayIds);
    const durationInFrames = Math.max(
      1,
      Math.min(90, document.durationInFrames),
    );
    let overlay: StudioOverlay;
    if (kind === 'text') {
      overlay = {
        id: overlayId,
        kind: 'text',
        ...commonFields(
          {x: 0.1, y: 0.35, width: 0.8, height: 0.2},
          durationInFrames,
          1,
        ),
        text: 'New text overlay',
        style: {color: '#F5F2EA', fontSize: 48, align: 'center'},
      };
    } else if (kind === 'image') {
      const existingImageSrc = document.scenes
        .map((scene) => scene.props.src)
        .find(
          (src): src is string =>
            typeof src === 'string' &&
            isValidStudioImageAssetPath(src, document.projectSlug),
        );
      overlay = {
        id: overlayId,
        kind: 'image',
        ...commonFields(
          {x: 0.25, y: 0.2, width: 0.5, height: 0.5},
          durationInFrames,
          1,
        ),
        src:
          existingImageSrc ??
          `projects/${document.projectSlug}/overlay.png`,
        alt: 'Overlay image',
      };
    } else {
      overlay = {
        id: overlayId,
        kind: 'shape',
        ...commonFields(
          {x: 0.1, y: 0.1, width: 0.2, height: 0.1},
          durationInFrames,
          1,
        ),
        shape: 'rounded-rectangle',
        color: '#E0B15C',
      };
    }
    const trackId = makeUniqueId('track_overlay', trackIds);
    const clipId = makeUniqueId('clip_overlay', clipIds);
    const nextOrder =
      document.tracks.reduce(
        (maximum, track) => Math.max(maximum, track.order),
        -1,
      ) + 1;
    const candidate: StudioDocumentContent = {
      ...document,
      overlays: [...document.overlays, overlay],
      tracks: [
        ...document.tracks,
        {
          id: trackId,
          kind: 'overlay',
          name: `Overlay · ${kind}`,
          order: nextOrder,
          locked: false,
          hidden: false,
          muted: false,
        },
      ],
      clips: [
        ...document.clips,
        {
          id: clipId,
          trackId,
          kind: 'overlay',
          refId: overlayId,
          startFrame: 0,
          durationInFrames,
          sourceStartFrame: 0,
        },
      ],
    };
    if (applyCandidate(candidate, `overlay:${overlayId}:add`)) {
      setSelectedOverlayId(overlayId);
    }
  };

  const handleUpdate = (
    updatedOverlay: StudioOverlay,
    mergeKey: string,
  ): void => {
    const previous = document.overlays.find(
      (overlay) => overlay.id === updatedOverlay.id,
    );
    if (previous === undefined) {
      return;
    }
    const clips =
      updatedOverlay.durationInFrames === previous.durationInFrames
        ? document.clips
        : document.clips.flatMap((clip) => {
            if (
              clip.kind !== 'overlay' ||
              clip.refId !== updatedOverlay.id
            ) {
              return [clip];
            }
            const remaining =
              updatedOverlay.durationInFrames - clip.sourceStartFrame;
            if (remaining <= 0) {
              return [];
            }
            return clip.durationInFrames > remaining
              ? [{...clip, durationInFrames: remaining}]
              : [clip];
          });
    const candidate: StudioDocumentContent = {
      ...document,
      overlays: document.overlays.map((overlay) =>
        overlay.id === updatedOverlay.id ? updatedOverlay : overlay,
      ),
      clips,
    };
    if (applyCandidate(candidate, mergeKey)) {
      setSelectedOverlayId(updatedOverlay.id);
    }
  };

  const handleMove = (overlayId: string, direction: -1 | 1): void => {
    const index = document.overlays.findIndex(
      (overlay) => overlay.id === overlayId,
    );
    const targetIndex = index + direction;
    if (
      index < 0 ||
      targetIndex < 0 ||
      targetIndex >= document.overlays.length
    ) {
      return;
    }
    const nextOverlays = [...document.overlays];
    const current = nextOverlays[index];
    const target = nextOverlays[targetIndex];
    if (current === undefined || target === undefined) {
      return;
    }
    nextOverlays[index] = target;
    nextOverlays[targetIndex] = current;
    applyCandidate(
      {...document, overlays: nextOverlays},
      `overlay:${overlayId}:reorder`,
    );
  };

  const handleRemove = (overlayId: string): void => {
    const removedClipIds = new Set(
      document.clips
        .filter(
          (clip) => clip.kind === 'overlay' && clip.refId === overlayId,
        )
        .map((clip) => clip.id),
    );
    const remainingClips = document.clips.filter(
      (clip) => !removedClipIds.has(clip.id),
    );
    const remainingTransitions = document.transitions.filter(
      (transition: StudioTransition) =>
        !removedClipIds.has(transition.clipId),
    );
    const usedTrackIds = new Set(remainingClips.map((clip) => clip.trackId));
    const candidate: StudioDocumentContent = {
      ...document,
      overlays: document.overlays.filter((overlay) => overlay.id !== overlayId),
      clips: remainingClips,
      transitions: remainingTransitions,
      tracks: document.tracks.filter(
        (track) =>
          track.kind !== 'overlay' || usedTrackIds.has(track.id),
      ),
    };
    if (applyCandidate(candidate, `overlay:${overlayId}:remove`)) {
      setSelectedOverlayId(candidate.overlays[0]?.id ?? null);
    }
  };

  const updatePosition = (
    name: keyof StudioOverlay['position'],
    rawValue: string,
  ): void => {
    if (selectedOverlay === undefined) {
      return;
    }
    const value = Number(rawValue);
    if (rawValue.trim() === '' || !Number.isFinite(value)) {
      return;
    }
    const position = {...selectedOverlay.position, [name]: value};
    handleUpdate(
      {...selectedOverlay, position},
      `overlay:${selectedOverlay.id}:${name}`,
    );
  };

  const updateNumberField = (
    field: 'durationInFrames' | 'opacity' | 'fontSize',
    rawValue: string,
  ): void => {
    if (selectedOverlay === undefined) {
      return;
    }
    const value = Number(rawValue);
    if (rawValue.trim() === '' || !Number.isFinite(value)) {
      return;
    }
    if (field === 'durationInFrames') {
      handleUpdate(
        {...selectedOverlay, durationInFrames: Math.round(value)},
        `overlay:${selectedOverlay.id}:duration`,
      );
      return;
    }
    if (field === 'opacity') {
      handleUpdate(
        {...selectedOverlay, opacity: value},
        `overlay:${selectedOverlay.id}:opacity`,
      );
      return;
    }
    if (selectedOverlay.kind === 'text') {
      handleUpdate(
        {
          ...selectedOverlay,
          style: {...selectedOverlay.style, fontSize: value},
        },
        `overlay:${selectedOverlay.id}:fontSize`,
      );
    }
  };

  return (
    <div className="studio-overlays">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Layers and overlays</p>
          <h3>Overlay editor</h3>
        </div>
        <div className="badge-row">
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={disabled}
            onClick={() => handleAdd('text')}
          >
            Add text
          </button>
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={disabled}
            onClick={() => handleAdd('shape')}
          >
            Add shape
          </button>
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={disabled}
            onClick={() => handleAdd('image')}
          >
            Add image
          </button>
        </div>
      </div>

      {feedback !== null ? (
        <p className="editor-field__error" role="alert">
          {feedback}
        </p>
      ) : null}

      {document.overlays.length === 0 ? (
        <p className="editor-field__hint">
          No overlays yet. Add text, shape, or local image layers above.
        </p>
      ) : (
        <div className="studio-overlays__layout">
          <ol className="studio-overlays__list">
            {document.overlays.map((overlay, index) => {
              const active = overlay.id === selectedOverlayId;
              return (
                <li key={overlay.id}>
                  <div
                    className={`studio-overlays__item ${
                      active ? 'studio-overlays__item--active' : ''
                    }`}
                  >
                    <button
                      type="button"
                      className="studio-overlays__select"
                      aria-pressed={active}
                      disabled={disabled}
                      onClick={() => setSelectedOverlayId(overlay.id)}
                    >
                      <span className="mono">{index + 1}</span>
                      <span className="chip">{overlay.kind}</span>
                      <span className="studio-overlays__label">
                        {describeOverlay(overlay)}
                      </span>
                    </button>
                    <div className="studio-overlays__item-actions">
                      <button
                        type="button"
                        className="button button--ghost studio-timeline__tiny"
                        disabled={disabled || index === 0}
                        aria-label={`Move ${overlay.id} up`}
                        onClick={() => handleMove(overlay.id, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="button button--ghost studio-timeline__tiny"
                        disabled={
                          disabled ||
                          index === document.overlays.length - 1
                        }
                        aria-label={`Move ${overlay.id} down`}
                        onClick={() => handleMove(overlay.id, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="button button--ghost studio-timeline__tiny timeline-danger"
                        disabled={disabled}
                        aria-label={`Remove ${overlay.id}`}
                        onClick={() => handleRemove(overlay.id)}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>

          {selectedOverlay !== undefined ? (
            <div className="studio-overlays__inspector">
              <div className="editor-form-grid">
                <div className="editor-field">
                  <label htmlFor="overlay-duration">Duration (frames)</label>
                  <input
                    id="overlay-duration"
                    className="editor-input"
                    type="number"
                    min={1}
                    step={1}
                    value={selectedOverlay.durationInFrames}
                    disabled={disabled}
                    onChange={(event) =>
                      updateNumberField(
                        'durationInFrames',
                        event.target.value,
                      )
                    }
                  />
                </div>
                <div className="editor-field">
                  <label htmlFor="overlay-opacity">Opacity</label>
                  <input
                    id="overlay-opacity"
                    className="editor-input"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={selectedOverlay.opacity ?? 1}
                    disabled={disabled}
                    onChange={(event) =>
                      updateNumberField('opacity', event.target.value)
                    }
                  />
                </div>
                {(
                  [
                    ['x', 'Position X'],
                    ['y', 'Position Y'],
                    ['width', 'Width'],
                    ['height', 'Height'],
                  ] as const
                ).map(([name, label]) => (
                  <div className="editor-field" key={name}>
                    <label htmlFor={`overlay-${name}`}>{label}</label>
                    <input
                      id={`overlay-${name}`}
                      className="editor-input"
                      type="number"
                      min={0}
                      max={1}
                      step={0.01}
                      value={selectedOverlay.position[name]}
                      disabled={disabled}
                      onChange={(event) =>
                        updatePosition(name, event.target.value)
                      }
                    />
                  </div>
                ))}
              </div>

              {selectedOverlay.kind === 'text' ? (
                <div className="editor-form-grid">
                  <div className="editor-field editor-field--wide">
                    <label htmlFor="overlay-text">Text</label>
                    <textarea
                      id="overlay-text"
                      className="editor-textarea"
                      rows={3}
                      value={selectedOverlay.text}
                      disabled={disabled}
                      onChange={(event) =>
                        handleUpdate(
                          {...selectedOverlay, text: event.target.value},
                          `overlay:${selectedOverlay.id}:text`,
                        )
                      }
                    />
                  </div>
                  <div className="editor-field">
                    <label htmlFor="overlay-font-size">Font size</label>
                    <input
                      id="overlay-font-size"
                      className="editor-input"
                      type="number"
                      min={1}
                      max={1000}
                      step={1}
                      value={selectedOverlay.style?.fontSize ?? 48}
                      disabled={disabled}
                      onChange={(event) =>
                        updateNumberField('fontSize', event.target.value)
                      }
                    />
                  </div>
                  <div className="editor-field">
                    <label htmlFor="overlay-align">Align</label>
                    <select
                      id="overlay-align"
                      className="editor-input"
                      value={selectedOverlay.style?.align ?? 'left'}
                      disabled={disabled}
                      onChange={(event) =>
                        handleUpdate(
                          {
                            ...selectedOverlay,
                            style: {
                              ...selectedOverlay.style,
                              align: event.target
                                .value as 'left' | 'center' | 'right',
                            },
                          },
                          `overlay:${selectedOverlay.id}:align`,
                        )
                      }
                    >
                      <option value="left">Left</option>
                      <option value="center">Center</option>
                      <option value="right">Right</option>
                    </select>
                  </div>
                  <div className="editor-field">
                    <label htmlFor="overlay-color">Text color</label>
                    <input
                      id="overlay-color"
                      className="editor-input"
                      type="text"
                      value={selectedOverlay.style?.color ?? '#F5F2EA'}
                      disabled={disabled}
                      onChange={(event) => {
                        const color = event.target.value;
                        if (/^#[0-9A-Fa-f]{6}$/.test(color)) {
                          handleUpdate(
                            {
                              ...selectedOverlay,
                              style: {...selectedOverlay.style, color},
                            },
                            `overlay:${selectedOverlay.id}:color`,
                          );
                        }
                      }}
                    />
                  </div>
                </div>
              ) : null}

              {selectedOverlay.kind === 'shape' ? (
                <div className="editor-form-grid">
                  <div className="editor-field">
                    <label htmlFor="overlay-shape">Shape</label>
                    <select
                      id="overlay-shape"
                      className="editor-input"
                      value={selectedOverlay.shape}
                      disabled={disabled}
                      onChange={(event) =>
                        handleUpdate(
                          {
                            ...selectedOverlay,
                            shape: event.target
                              .value as typeof selectedOverlay.shape,
                          },
                          `overlay:${selectedOverlay.id}:shape`,
                        )
                      }
                    >
                      <option value="rectangle">Rectangle</option>
                      <option value="rounded-rectangle">
                        Rounded rectangle
                      </option>
                      <option value="ellipse">Ellipse</option>
                      <option value="line">Line</option>
                    </select>
                  </div>
                  <div className="editor-field">
                    <label htmlFor="overlay-shape-color">Shape color</label>
                    <input
                      id="overlay-shape-color"
                      className="editor-input"
                      type="text"
                      value={selectedOverlay.color ?? '#E0B15C'}
                      disabled={disabled}
                      onChange={(event) => {
                        const color = event.target.value;
                        if (/^#[0-9A-Fa-f]{6}$/.test(color)) {
                          handleUpdate(
                            {...selectedOverlay, color},
                            `overlay:${selectedOverlay.id}:color`,
                          );
                        }
                      }}
                    />
                  </div>
                </div>
              ) : null}

              {selectedOverlay.kind === 'image' ? (
                <div className="editor-form-grid">
                  <div className="editor-field editor-field--wide">
                    <label htmlFor="overlay-image-src">Image path</label>
                    <input
                      id="overlay-image-src"
                      className="editor-input"
                      type="text"
                      value={selectedOverlay.src}
                      disabled={disabled}
                      onChange={(event) =>
                        handleUpdate(
                          {...selectedOverlay, src: event.target.value},
                          `overlay:${selectedOverlay.id}:src`,
                        )
                      }
                    />
                    <p className="editor-field__hint">
                      Local project image path under{' '}
                      <code>projects/{document.projectSlug}/</code>.
                    </p>
                  </div>
                  <div className="editor-field editor-field--wide">
                    <label htmlFor="overlay-image-alt">Alt text</label>
                    <input
                      id="overlay-image-alt"
                      className="editor-input"
                      type="text"
                      value={selectedOverlay.alt}
                      disabled={disabled}
                      onChange={(event) =>
                        handleUpdate(
                          {...selectedOverlay, alt: event.target.value},
                          `overlay:${selectedOverlay.id}:alt`,
                        )
                      }
                    />
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
