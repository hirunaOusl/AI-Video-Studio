import {useId, useState} from 'react';
import type {
  StudioAnimationDirection,
  StudioAnimationEasing,
  StudioAnimationEffect,
  StudioDocumentContent,
  StudioScene,
  StudioSceneAnimation,
  StudioTransitionKind,
} from '../../shared/studio-document';
import {
  findAdjacentSceneClip,
  isStudioTransitionKind,
  normalizeStudioSceneAnimation,
  resolveStudioTransitionKind,
  STUDIO_ANIMATION_DEFAULT_DIRECTION,
  STUDIO_ANIMATION_DEFAULT_EASING,
  STUDIO_ANIMATION_DIRECTIONS,
  STUDIO_ANIMATION_EASINGS,
  STUDIO_ANIMATION_EFFECTS,
  STUDIO_TRANSITION_DEFAULT_DURATION,
  STUDIO_TRANSITION_DEFAULT_EASING,
  STUDIO_TRANSITION_KINDS,
} from '../../shared/studio-motion';
import {
  removeClipTransition,
  setClipTransition,
} from '../../shared/studio-timeline';

const formatOptionLabel = (value: string): string => {
  return value
    .split('-')
    .map((part) => (part.length > 0 ? `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}` : part))
    .join(' ');
};

const transitionLabel = (kind: string): string => {
  if (kind === 'cut' || kind === 'none') {
    return 'None (cut)';
  }
  if (kind === 'fade-black' || kind === 'fade-through-black') {
    return 'Fade through black';
  }
  if (kind === 'crossfade') {
    return 'Crossfade';
  }
  if (kind === 'slide') {
    return 'Slide';
  }
  if (kind === 'wipe') {
    return 'Wipe';
  }
  if (kind === 'fade') {
    return 'Fade (legacy edge)';
  }
  return formatOptionLabel(kind);
};

export const StudioSceneAnimationEditor = ({
  scene,
  error,
  disabled,
  onChange,
}: {
  readonly scene: StudioScene;
  readonly error: string | null;
  readonly disabled: boolean;
  readonly onChange: (animation: StudioSceneAnimation | null) => void;
}) => {
  const entranceId = useId();
  const exitId = useId();
  const durationId = useId();
  const easingId = useId();
  const directionId = useId();
  const delayId = useId();
  const hasAnimation = scene.animation !== undefined;
  const resolved =
    normalizeStudioSceneAnimation(
      scene.animation ?? {},
      scene.durationInFrames,
    ) ?? {
      entrance: 'none' as const,
      exit: 'none' as const,
      durationInFrames: Math.min(12, Math.max(1, scene.durationInFrames)),
      easing: STUDIO_ANIMATION_DEFAULT_EASING,
      direction: STUDIO_ANIMATION_DEFAULT_DIRECTION,
      delayInFrames: 0,
    };

  const applyPatch = (patch: Partial<StudioSceneAnimation>): void => {
    const next: StudioSceneAnimation = {
      entrance: patch.entrance ?? resolved.entrance,
      exit: patch.exit ?? resolved.exit,
      durationInFrames:
        patch.durationInFrames ?? resolved.durationInFrames,
      easing: patch.easing ?? resolved.easing,
      direction: patch.direction ?? resolved.direction,
      delayInFrames: patch.delayInFrames ?? resolved.delayInFrames,
    };
    if (next.entrance === 'none' && next.exit === 'none') {
      onChange(null);
      return;
    }
    onChange(next);
  };

  return (
    <div className="scene-motion-editor">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Scene animation</p>
          <h3>Entrance and exit animations</h3>
        </div>
        <button
          type="button"
          className="button button--ghost editor-banner__action"
          disabled={disabled || !hasAnimation}
          onClick={() => onChange(null)}
        >
          Reset animation
        </button>
      </div>
      <p className="scene-motion-editor__summary" role="status">
        {hasAnimation
          ? `Entrance: ${formatOptionLabel(resolved.entrance)} · Exit: ${formatOptionLabel(
              resolved.exit,
            )} · ${resolved.durationInFrames} frames · ${formatOptionLabel(
              resolved.easing,
            )} · ${formatOptionLabel(resolved.direction)}${
              resolved.delayInFrames > 0
                ? ` · delay ${resolved.delayInFrames} frames`
                : ''
            }`
          : 'No custom scene animation. Existing default scene fade behavior is preserved.'}
      </p>
      <div className="editor-form-grid">
        <div className="editor-field">
          <label htmlFor={entranceId}>Entrance animation</label>
          <select
            id={entranceId}
            className="editor-input"
            value={resolved.entrance}
            disabled={disabled}
            onChange={(event) =>
              applyPatch({
                entrance: event.target.value as StudioAnimationEffect,
              })
            }
          >
            {STUDIO_ANIMATION_EFFECTS.map((effect) => (
              <option key={effect} value={effect}>
                {formatOptionLabel(effect)}
              </option>
            ))}
          </select>
        </div>
        <div className="editor-field">
          <label htmlFor={exitId}>Exit animation</label>
          <select
            id={exitId}
            className="editor-input"
            value={resolved.exit}
            disabled={disabled}
            onChange={(event) =>
              applyPatch({
                exit: event.target.value as StudioAnimationEffect,
              })
            }
          >
            {STUDIO_ANIMATION_EFFECTS.map((effect) => (
              <option key={effect} value={effect}>
                {formatOptionLabel(effect)}
              </option>
            ))}
          </select>
        </div>
        <div className="editor-field">
          <label htmlFor={durationId}>Animation duration (frames)</label>
          <input
            id={durationId}
            className="editor-input"
            type="number"
            min={1}
            max={scene.durationInFrames}
            step={1}
            value={resolved.durationInFrames}
            disabled={disabled}
            aria-invalid={error !== null}
            onChange={(event) => {
              const raw = event.target.value.trim();
              if (!/^\d+$/.test(raw)) {
                return;
              }
              const value = Number.parseInt(raw, 10);
              if (!Number.isSafeInteger(value) || value < 1) {
                return;
              }
              applyPatch({durationInFrames: value});
            }}
          />
        </div>
        <div className="editor-field">
          <label htmlFor={easingId}>Animation easing</label>
          <select
            id={easingId}
            className="editor-input"
            value={resolved.easing}
            disabled={disabled}
            onChange={(event) =>
              applyPatch({
                easing: event.target.value as StudioAnimationEasing,
              })
            }
          >
            {STUDIO_ANIMATION_EASINGS.map((easing) => (
              <option key={easing} value={easing}>
                {formatOptionLabel(easing)}
              </option>
            ))}
          </select>
        </div>
        <div className="editor-field">
          <label htmlFor={directionId}>Animation direction</label>
          <select
            id={directionId}
            className="editor-input"
            value={resolved.direction}
            disabled={disabled}
            onChange={(event) =>
              applyPatch({
                direction: event.target.value as StudioAnimationDirection,
              })
            }
          >
            {STUDIO_ANIMATION_DIRECTIONS.map((direction) => (
              <option key={direction} value={direction}>
                {formatOptionLabel(direction)}
              </option>
            ))}
          </select>
        </div>
        <div className="editor-field">
          <label htmlFor={delayId}>Animation delay (frames)</label>
          <input
            id={delayId}
            className="editor-input"
            type="number"
            min={0}
            max={Math.max(0, scene.durationInFrames - 1)}
            step={1}
            value={resolved.delayInFrames}
            disabled={disabled}
            aria-invalid={error !== null}
            onChange={(event) => {
              const raw = event.target.value.trim();
              if (!/^\d+$/.test(raw)) {
                return;
              }
              const value = Number.parseInt(raw, 10);
              if (!Number.isSafeInteger(value) || value < 0) {
                return;
              }
              applyPatch({delayInFrames: value});
            }}
          />
        </div>
      </div>
      {error !== null ? (
        <p className="editor-field__error" role="alert">
          {error}
        </p>
      ) : (
        <p className="editor-field__hint">
          Frame-based animation uses the same calculations in preview and MP4
          export. Duration and delay must fit inside the scene and every clip
          using it.
        </p>
      )}
    </div>
  );
};

export const StudioSceneTransitionEditor = ({
  document,
  clipId,
  disabled,
  onApplyDocument,
}: {
  readonly document: StudioDocumentContent;
  readonly clipId: string | null;
  readonly disabled: boolean;
  readonly onApplyDocument: (
    nextDocument: StudioDocumentContent,
    mergeKey: string,
  ) => void;
}) => {
  const kindId = useId();
  const durationId = useId();
  const directionId = useId();
  const easingId = useId();
  const hintId = useId();
  const [feedback, setFeedback] = useState<string | null>(null);

  const clip =
    clipId === null
      ? undefined
      : document.clips.find((candidate) => candidate.id === clipId);
  if (
    clip === undefined ||
    clip.kind !== 'scene' ||
    !document.tracks.some((track) => track.id === clip.trackId)
  ) {
    return (
      <div className="scene-transition-editor">
        <div className="editor-props__heading">
          <div>
            <p className="panel__eyebrow">Scene transitions</p>
            <h3>Transition to next scene</h3>
          </div>
        </div>
        <p className="editor-field__hint">
          Select a scene clip on a video track to edit its transition.
        </p>
      </div>
    );
  }

  const track = document.tracks.find((candidate) => candidate.id === clip.trackId);
  const nextClip = findAdjacentSceneClip(document, clip.id, 'out');
  const nextScene =
    nextClip === null
      ? undefined
      : document.scenes.find((scene) => scene.id === nextClip.refId);
  const existing = document.transitions.find(
    (transition) => transition.clipId === clip.id && transition.edge === 'out',
  );
  const existingKind =
    existing === undefined ? 'cut' : resolveStudioTransitionKind(existing.kind) ?? 'cut';
  const locked = track?.locked === true;
  const controlsDisabled = disabled || locked;
  const defaultDuration = Math.max(
    1,
    Math.min(
      STUDIO_TRANSITION_DEFAULT_DURATION,
      clip.durationInFrames,
      nextClip?.durationInFrames ?? clip.durationInFrames,
    ),
  );
  const currentDuration = existing?.durationInFrames ?? defaultDuration;
  const currentDirection =
    existing?.direction ?? STUDIO_ANIMATION_DEFAULT_DIRECTION;
  const currentEasing =
    existing?.easing ?? STUDIO_TRANSITION_DEFAULT_EASING;
  const maximumDuration = Math.max(
    1,
    Math.min(
      clip.durationInFrames,
      nextClip?.durationInFrames ?? clip.durationInFrames,
    ),
  );

  const applyTransition = (
    kind: StudioTransitionKind,
    durationInFrames: number,
    direction: StudioAnimationDirection,
    easing: StudioAnimationEasing,
  ): void => {
    if (kind === 'cut' || kind === 'none') {
      const result = removeClipTransition(document, {
        clipId: clip.id,
        edge: 'out',
      });
      if (!result.ok) {
        setFeedback(result.errors[0]?.message ?? 'Could not clear transition.');
        return;
      }
      setFeedback(null);
      onApplyDocument(result.value, `transition:${clip.id}:out:clear`);
      return;
    }
    const result = setClipTransition(document, {
      clipId: clip.id,
      edge: 'out',
      kind,
      durationInFrames,
      direction,
      easing,
    });
    if (!result.ok) {
      setFeedback(result.errors[0]?.message ?? 'Transition is not valid.');
      return;
    }
    setFeedback(null);
    onApplyDocument(
      result.value,
      `transition:${clip.id}:out:${kind}:${durationInFrames}:${direction}:${easing}`,
    );
  };

  const handleKindChange = (rawKind: string): void => {
    if (!isStudioTransitionKind(rawKind)) {
      setFeedback('Unsupported transition kind.');
      return;
    }
    if (rawKind === 'cut' || rawKind === 'none') {
      applyTransition(rawKind, currentDuration, currentDirection, currentEasing);
      return;
    }
    const resolvedKind = resolveStudioTransitionKind(rawKind) ?? 'fade';
    const maxDuration =
      resolvedKind === 'fade' ? clip.durationInFrames : maximumDuration;
    const duration = Math.min(
      Math.max(1, existing?.durationInFrames ?? defaultDuration),
      maxDuration,
    );
    applyTransition(rawKind, duration, currentDirection, currentEasing);
  };

  const optionKinds: readonly StudioTransitionKind[] = [
    'none',
    ...STUDIO_TRANSITION_KINDS.filter((kind) => kind !== 'cut'),
  ];

  return (
    <div className="scene-transition-editor">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Scene transitions</p>
          <h3>Transition to next scene</h3>
        </div>
        <button
          type="button"
          className="button button--ghost editor-banner__action"
          disabled={controlsDisabled || existing === undefined}
          onClick={() =>
            applyTransition('cut', currentDuration, currentDirection, currentEasing)
          }
        >
          Clear transition
        </button>
      </div>
      <p className="scene-motion-editor__summary" role="status">
        {existing === undefined
          ? 'Current transition: None (cut)'
          : `Current transition: ${transitionLabel(existing.kind)} · ${currentDuration} frames · ${formatOptionLabel(
              currentDirection,
            )} · ${formatOptionLabel(currentEasing)}`}
        {nextScene !== undefined ? ` · to "${nextScene.title}"` : ''}
      </p>
      {nextClip === null ? (
        <p className="editor-field__hint" id={hintId}>
          No adjacent next scene clip on this video track. Place the next scene
          contiguously at frame {clip.startFrame + clip.durationInFrames} to
          enable inter-scene transitions.
        </p>
      ) : locked ? (
        <p className="editor-field__hint" id={hintId}>
          Track &quot;{track?.name ?? clip.trackId}&quot; is locked. Unlock it in
          the timeline before editing transitions.
        </p>
      ) : (
        <p className="editor-field__hint" id={hintId}>
          Inter-scene transitions apply across the boundary at frame{' '}
          {nextClip.startFrame}. Direction and easing use the same frame
          calculations in preview and MP4 export.
        </p>
      )}
      {feedback !== null ? (
        <p className="editor-field__error" role="alert">
          {feedback}
        </p>
      ) : null}
      <div className="editor-form-grid">
        <div className="editor-field">
          <label htmlFor={kindId}>Transition to next scene</label>
          <select
            id={kindId}
            className="editor-input"
            value={existingKind === 'cut' ? 'none' : existingKind}
            disabled={controlsDisabled || nextClip === null}
            aria-describedby={hintId}
            onChange={(event) => handleKindChange(event.target.value)}
          >
            {optionKinds.map((kind) => (
              <option key={kind} value={kind}>
                {transitionLabel(kind)}
              </option>
            ))}
          </select>
        </div>
        <div className="editor-field">
          <label htmlFor={durationId}>Transition duration (frames)</label>
          <input
            id={durationId}
            className="editor-input"
            type="number"
            min={1}
            max={maximumDuration}
            step={1}
            value={currentDuration}
            disabled={controlsDisabled || existing === undefined}
            onChange={(event) => {
              const raw = event.target.value.trim();
              if (!/^\d+$/.test(raw)) {
                return;
              }
              const value = Number.parseInt(raw, 10);
              if (!Number.isSafeInteger(value) || value < 1) {
                return;
              }
              applyTransition(
                existing?.kind ?? 'crossfade',
                value,
                currentDirection,
                currentEasing,
              );
            }}
          />
        </div>
        <div className="editor-field">
          <label htmlFor={directionId}>Transition direction</label>
          <select
            id={directionId}
            className="editor-input"
            value={currentDirection}
            disabled={controlsDisabled || existing === undefined}
            onChange={(event) =>
              applyTransition(
                existing?.kind ?? 'crossfade',
                currentDuration,
                event.target.value as StudioAnimationDirection,
                currentEasing,
              )
            }
          >
            {STUDIO_ANIMATION_DIRECTIONS.map((direction) => (
              <option key={direction} value={direction}>
                {formatOptionLabel(direction)}
              </option>
            ))}
          </select>
        </div>
        <div className="editor-field">
          <label htmlFor={easingId}>Transition easing</label>
          <select
            id={easingId}
            className="editor-input"
            value={currentEasing}
            disabled={controlsDisabled || existing === undefined}
            onChange={(event) =>
              applyTransition(
                existing?.kind ?? 'crossfade',
                currentDuration,
                currentDirection,
                event.target.value as StudioAnimationEasing,
              )
            }
          >
            {STUDIO_ANIMATION_EASINGS.map((easing) => (
              <option key={easing} value={easing}>
                {formatOptionLabel(easing)}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
};
