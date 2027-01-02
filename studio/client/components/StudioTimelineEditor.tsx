import {useEffect, useState} from 'react';
import type {DragEvent, MouseEvent} from 'react';
import type {
  StudioClip,
  StudioDocumentContent,
  StudioTrack,
} from '../../shared/studio-document';
import {
  moveClip,
  removeClip,
  reorderClip,
  splitClip,
  trimClip,
  updateTrackState,
  type SnapOptions,
  type TimelineResult,
} from '../../shared/studio-timeline';
import {getStudioClipTransitions} from '../../shared/studio-motion';
import {StudioSceneTransitionEditor} from './StudioSceneMotionEditor';

const TRACK_KIND_CLIP_KIND: Readonly<
  Record<StudioTrack['kind'], StudioClip['kind']>
> = {
  video: 'scene',
  overlay: 'overlay',
  audio: 'audio',
};

const COMPATIBLE_TRACK_KIND: Readonly<
  Record<StudioClip['kind'], StudioTrack['kind']>
> = {
  scene: 'video',
  overlay: 'overlay',
  audio: 'audio',
};

const parseFrameInput = (value: string): number | null => {
  if (!/^\d+$/.test(value.trim())) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

const makeClipId = (
  existingIds: ReadonlySet<string>,
  base: string,
): string => {
  let index = 1;
  while (existingIds.has(`${base}_${index}`)) {
    index += 1;
  }
  return `${base}_${index}`;
};

const getClipLabel = (
  document: StudioDocumentContent,
  clip: StudioClip,
): string => {
  if (clip.kind === 'scene') {
    const scene = document.scenes.find((entry) => entry.id === clip.refId);
    return scene?.title ?? clip.refId;
  }
  if (clip.kind === 'overlay') {
    const overlay = document.overlays.find((entry) => entry.id === clip.refId);
    if (overlay === undefined) {
      return clip.refId;
    }
    return overlay.kind === 'text'
      ? overlay.text.slice(0, 32)
      : overlay.kind === 'image'
        ? overlay.alt
        : overlay.shape;
  }
  const audio = document.audio.find((entry) => entry.id === clip.refId);
  return audio?.title ?? clip.refId;
};

const getTickStep = (durationInFrames: number): number => {
  const rawStep = Math.max(1, Math.round(durationInFrames / 10));
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const nice =
    normalized <= 1
      ? 1
      : normalized <= 2
        ? 2
        : normalized <= 5
          ? 5
          : 10;
  return Math.max(1, nice * magnitude);
};

export const StudioTimelineEditor = ({
  document,
  playheadFrame,
  fps,
  selectedSceneId,
  disabled,
  onPlayheadChange,
  onSelectScene,
  onApplyDocument,
}: {
  readonly document: StudioDocumentContent;
  readonly playheadFrame: number;
  readonly fps: number;
  readonly selectedSceneId: string | null;
  readonly disabled: boolean;
  readonly onPlayheadChange: (frame: number) => void;
  readonly onSelectScene: (sceneId: string) => void;
  readonly onApplyDocument: (
    nextDocument: StudioDocumentContent,
    mergeKey: string,
  ) => void;
}) => {
  const [zoom, setZoom] = useState(2);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [moveStart, setMoveStart] = useState('0');
  const [moveTrackId, setMoveTrackId] = useState('');
  const [trimStart, setTrimStart] = useState('0');
  const [trimEnd, setTrimEnd] = useState('1');

  const safePlayhead = Math.min(
    Math.max(0, document.durationInFrames - 1),
    Math.max(0, Math.round(playheadFrame)),
  );
  const tracks = [...document.tracks].sort((left, right) => {
    const orderDiff = left.order - right.order;
    return orderDiff !== 0 ? orderDiff : left.id.localeCompare(right.id);
  });
  const selectedClip =
    selectedClipId === null
      ? undefined
      : document.clips.find((clip) => clip.id === selectedClipId);

  useEffect(() => {
    if (selectedClip === undefined) {
      return;
    }
    const end = selectedClip.startFrame + selectedClip.durationInFrames;
    setMoveStart(String(selectedClip.startFrame));
    setMoveTrackId(selectedClip.trackId);
    setTrimStart(String(selectedClip.startFrame));
    setTrimEnd(String(end));
  }, [
    selectedClip?.id,
    selectedClip?.startFrame,
    selectedClip?.durationInFrames,
    selectedClip?.trackId,
  ]);

  const applyResult = (
    result: TimelineResult<StudioDocumentContent>,
    mergeKey: string,
  ): boolean => {
    if (!result.ok) {
      setFeedback(result.errors[0]?.message ?? 'Timeline edit failed.');
      return false;
    }
    setFeedback(null);
    onApplyDocument(result.value, mergeKey);
    return true;
  };

  const snapOptions = (): SnapOptions | undefined => {
    return snapEnabled
      ? {
          thresholdInFrames: Math.max(2, Math.round(8 / zoom)),
          gridInFrames: Math.max(1, Math.round(fps / 2)),
        }
      : undefined;
  };

  const setPlayhead = (frame: number): void => {
    onPlayheadChange(
      Math.min(
        Math.max(0, document.durationInFrames - 1),
        Math.max(0, Math.round(frame)),
      ),
    );
  };

  const handleLaneClick = (
    event: MouseEvent<HTMLDivElement>,
  ): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    setPlayhead((event.clientX - rect.left) / zoom);
  };

  const handleMove = (): void => {
    if (selectedClip === undefined) {
      return;
    }
    const frame = parseFrameInput(moveStart);
    if (frame === null) {
      setFeedback('Start frame must be a non-negative integer.');
      return;
    }
    const snap = snapOptions();
    const result = moveClip(document, {
      clipId: selectedClip.id,
      ...(moveTrackId.length > 0 ? {trackId: moveTrackId} : {}),
      startFrame: frame,
      ...(snap !== undefined ? {snap} : {}),
    });
    applyResult(result, `timeline:clip:${selectedClip.id}:move`);
  };

  const handleTrim = (edge: 'start' | 'end'): void => {
    if (selectedClip === undefined) {
      return;
    }
    const frame = parseFrameInput(edge === 'start' ? trimStart : trimEnd);
    if (frame === null) {
      setFeedback('Trim frame must be a non-negative integer.');
      return;
    }
    const snap = snapOptions();
    const result = trimClip(document, {
      clipId: selectedClip.id,
      edge,
      frame,
      ...(snap !== undefined ? {snap} : {}),
    });
    applyResult(result, `timeline:clip:${selectedClip.id}:trim:${edge}`);
  };

  const handleSplit = (): void => {
    if (selectedClip === undefined) {
      return;
    }
    const newClipId = makeClipId(
      new Set(document.clips.map((clip) => clip.id)),
      `${selectedClip.id}_split`,
    );
    const result = splitClip(document, {
      clipId: selectedClip.id,
      atFrame: safePlayhead,
      newClipId,
    });
    if (applyResult(result, `timeline:clip:${selectedClip.id}:split`)) {
      setSelectedClipId(newClipId);
    }
  };

  const handleDelete = (): void => {
    if (selectedClip === undefined) {
      return;
    }
    const result = removeClip(document, {clipId: selectedClip.id});
    if (applyResult(result, `timeline:clip:${selectedClip.id}:delete`)) {
      setSelectedClipId(null);
    }
  };

  const handleTrackState = (
    track: StudioTrack,
    patch: Partial<
      Pick<StudioTrack, 'locked' | 'hidden' | 'muted'>
    >,
  ): void => {
    const result = updateTrackState(document, {
      trackId: track.id,
      ...patch,
    });
    applyResult(result, `timeline:track:${track.id}:state`);
  };

  const handleClipDrop = (
    event: DragEvent<HTMLDivElement>,
    targetTrack: StudioTrack,
    targetClip?: StudioClip,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    if (disabled || targetTrack.locked) {
      return;
    }
    const draggedClipId = event.dataTransfer.getData('text/plain');
    if (draggedClipId.length === 0 || draggedClipId === targetClip?.id) {
      return;
    }
    const draggedClip = document.clips.find(
      (clip) => clip.id === draggedClipId,
    );
    if (draggedClip === undefined) {
      return;
    }
    if (targetClip !== undefined && draggedClip.trackId === targetTrack.id) {
      const trackClips = document.clips
        .filter((clip) => clip.trackId === targetTrack.id)
        .sort((left, right) => {
          const startDiff = left.startFrame - right.startFrame;
          return startDiff !== 0
            ? startDiff
            : left.id.localeCompare(right.id);
        });
      const targetIndex = trackClips.findIndex(
        (clip) => clip.id === targetClip.id,
      );
      if (targetIndex >= 0) {
        const result = reorderClip(document, {
          trackId: targetTrack.id,
          clipId: draggedClip.id,
          toIndex: targetIndex,
        });
        applyResult(result, `timeline:track:${targetTrack.id}:reorder`);
      }
      return;
    }
    const dropFrame =
      targetClip !== undefined
        ? targetClip.startFrame
        : Math.max(
            0,
            Math.round(
              (event.clientX -
                event.currentTarget.getBoundingClientRect().left) /
                zoom,
            ),
          );
    const snap = snapOptions();
    const result = moveClip(document, {
      clipId: draggedClip.id,
      trackId: targetTrack.id,
      startFrame: dropFrame,
      ...(snap !== undefined ? {snap} : {}),
    });
    applyResult(result, `timeline:clip:${draggedClip.id}:move`);
  };

  const tickStep = getTickStep(document.durationInFrames);
  const ticks: number[] = [];
  for (
    let frame = 0;
    frame <= document.durationInFrames;
    frame += tickStep
  ) {
    ticks.push(frame);
    if (ticks.length > 60) {
      break;
    }
  }
  const timelineWidth = Math.max(
    640,
    Math.round(document.durationInFrames * zoom),
  );

  return (
    <div className="studio-timeline">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Multi-track timeline</p>
          <h3>Timeline editor</h3>
        </div>
        <div className="badge-row">
          <label className="editor-checkbox">
            <input
              type="checkbox"
              checked={snapEnabled}
              disabled={disabled}
              onChange={(event) => setSnapEnabled(event.target.checked)}
            />
            <span>Snap</span>
          </label>
          <label className="studio-timeline__zoom">
            <span>Zoom</span>
            <input
              type="range"
              min={0.5}
              max={12}
              step={0.5}
              value={zoom}
              disabled={disabled}
              onChange={(event) => setZoom(Number(event.target.value))}
            />
            <span className="mono">{zoom.toFixed(1)}x</span>
          </label>
        </div>
      </div>

      <div className="studio-timeline__transport">
        <div className="badge-row">
          <button
            type="button"
            className="button button--ghost"
            disabled={disabled}
            onClick={() => setPlayhead(0)}
          >
            Start
          </button>
          <button
            type="button"
            className="button button--ghost"
            disabled={disabled}
            onClick={() => setPlayhead(safePlayhead - Math.max(1, Math.round(fps)))}
          >
            -1s
          </button>
          <button
            type="button"
            className="button button--ghost"
            disabled={disabled}
            onClick={() => setPlayhead(safePlayhead - 1)}
          >
            -1f
          </button>
          <button
            type="button"
            className="button button--ghost"
            disabled={disabled}
            onClick={() => setPlayhead(safePlayhead + 1)}
          >
            +1f
          </button>
          <button
            type="button"
            className="button button--ghost"
            disabled={disabled}
            onClick={() => setPlayhead(safePlayhead + Math.max(1, Math.round(fps)))}
          >
            +1s
          </button>
          <button
            type="button"
            className="button button--ghost"
            disabled={disabled}
            onClick={() => setPlayhead(document.durationInFrames - 1)}
          >
            End
          </button>
        </div>
        <label className="studio-timeline__frame-input">
          <span>Playhead</span>
          <input
            type="number"
            className="editor-input"
            min={0}
            max={document.durationInFrames - 1}
            step={1}
            value={safePlayhead}
            disabled={disabled}
            onChange={(event) => {
              const parsed = parseFrameInput(event.target.value);
              if (parsed !== null) {
                setPlayhead(parsed);
              }
            }}
          />
          <span className="mono">
            {safePlayhead}f / {document.durationInFrames}f
          </span>
        </label>
      </div>

      {feedback !== null ? (
        <p className="editor-field__error" role="alert">
          {feedback}
        </p>
      ) : null}

      <div className="studio-timeline__scroll">
        <div
          className="studio-timeline__content"
          style={{width: `${timelineWidth + 190}px`}}
        >
          <div className="studio-timeline__ruler-row">
            <div className="studio-timeline__track-label">Tracks</div>
            <div
              className="studio-timeline__ruler"
              style={{width: `${timelineWidth}px`}}
              onClick={handleLaneClick}
            >
              {ticks.map((tick) => (
                <span
                  key={tick}
                  className="studio-timeline__tick"
                  style={{left: `${tick * zoom}px`}}
                >
                  {tick}
                </span>
              ))}
              <span
                className="studio-timeline__playhead"
                style={{left: `${safePlayhead * zoom}px`}}
                aria-hidden="true"
              />
            </div>
          </div>
          {tracks.map((track) => {
            const clips = document.clips
              .filter((clip) => clip.trackId === track.id)
              .sort((left, right) => {
                const startDiff = left.startFrame - right.startFrame;
                return startDiff !== 0
                  ? startDiff
                  : left.id.localeCompare(right.id);
              });
            const expectedClipKind = TRACK_KIND_CLIP_KIND[track.kind];
            return (
              <div className="studio-timeline__track-row" key={track.id}>
                <div className="studio-timeline__track-label">
                  <div>
                    <strong>{track.name}</strong>
                    <span className="mono">
                      {track.kind} · {track.id}
                    </span>
                  </div>
                  <div className="studio-timeline__track-actions">
                    <button
                      type="button"
                      className={`button button--ghost studio-timeline__tiny ${
                        track.locked ? 'studio-timeline__tiny--active' : ''
                      }`}
                      aria-pressed={track.locked}
                      disabled={disabled}
                      onClick={() =>
                        handleTrackState(track, {locked: !track.locked})
                      }
                    >
                      {track.locked ? 'Locked' : 'Lock'}
                    </button>
                    <button
                      type="button"
                      className={`button button--ghost studio-timeline__tiny ${
                        track.hidden ? 'studio-timeline__tiny--active' : ''
                      }`}
                      aria-pressed={track.hidden}
                      disabled={disabled}
                      onClick={() =>
                        handleTrackState(track, {hidden: !track.hidden})
                      }
                    >
                      {track.hidden ? 'Hidden' : 'Show'}
                    </button>
                    {track.kind === 'audio' ? (
                      <button
                        type="button"
                        className={`button button--ghost studio-timeline__tiny ${
                          track.muted ? 'studio-timeline__tiny--active' : ''
                        }`}
                        aria-pressed={track.muted}
                        disabled={disabled}
                        onClick={() =>
                          handleTrackState(track, {muted: !track.muted})
                        }
                      >
                        {track.muted ? 'Muted' : 'Mute'}
                      </button>
                    ) : null}
                  </div>
                </div>
                <div
                  className={`studio-timeline__lane ${
                    track.locked ? 'studio-timeline__lane--locked' : ''
                  } ${track.hidden ? 'studio-timeline__lane--hidden' : ''}`}
                  style={{width: `${timelineWidth}px`}}
                  onClick={handleLaneClick}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => handleClipDrop(event, track)}
                >
                  <span
                    className="studio-timeline__playhead"
                    style={{left: `${safePlayhead * zoom}px`}}
                    aria-hidden="true"
                  />
                  {clips.map((clip) => {
                    const active = clip.id === selectedClipId;
                    const selectedScene = clip.kind === 'scene' &&
                      clip.refId === selectedSceneId;
                    const clipScene =
                      clip.kind === 'scene'
                        ? document.scenes.find(
                            (scene) => scene.id === clip.refId,
                          )
                        : undefined;
                    const clipTransitions =
                      clip.kind === 'scene'
                        ? getStudioClipTransitions(document, clip.id)
                        : [];
                    return (
                      <div
                        key={clip.id}
                        className={`studio-timeline__clip studio-timeline__clip--${clip.kind} ${
                          active || selectedScene
                            ? 'studio-timeline__clip--selected'
                            : ''
                        }`}
                        style={{
                          left: `${clip.startFrame * zoom}px`,
                          width: `${Math.max(12, clip.durationInFrames * zoom)}px`,
                        }}
                        draggable={!disabled && !track.locked}
                        onDragStart={(event) => {
                          event.stopPropagation();
                          event.dataTransfer.effectAllowed = 'move';
                          event.dataTransfer.setData('text/plain', clip.id);
                          setSelectedClipId(clip.id);
                        }}
                        onDragOver={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                        }}
                        onDrop={(event) =>
                          handleClipDrop(event, track, clip)
                        }
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedClipId(clip.id);
                          if (clip.kind === 'scene') {
                            onSelectScene(clip.refId);
                            setPlayhead(clip.startFrame);
                          } else {
                            setPlayhead(clip.startFrame);
                          }
                        }}
                        title={`${getClipLabel(document, clip)} · ${clip.startFrame}-${
                          clip.startFrame + clip.durationInFrames
                        } · ${clip.kind}`}
                      >
                        <span className="studio-timeline__clip-label">
                          {getClipLabel(document, clip)}
                        </span>
                        <span className="studio-timeline__clip-meta mono">
                          {clip.startFrame}–{clip.startFrame + clip.durationInFrames}
                        </span>
                        {clipScene?.animation !== undefined ? (
                          <span className="studio-timeline__clip-motion mono">
                            anim {clipScene.animation.entrance ?? 'none'}/
                            {clipScene.animation.exit ?? 'none'}{' '}
                            {clipScene.animation.durationInFrames ?? ''}f
                          </span>
                        ) : null}
                        {clipTransitions.map(({transition, kind}) => (
                          <span
                            key={transition.id}
                            className="studio-timeline__clip-transition mono"
                          >
                            {transition.edge}:{kind} {transition.durationInFrames}f
                          </span>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {selectedClip !== undefined ? (
        <div className="studio-timeline__inspector">
          <div className="badge-row">
            <span className="chip">{selectedClip.kind}</span>
            <strong>{getClipLabel(document, selectedClip)}</strong>
            <span className="mono">
              {selectedClip.startFrame}–{selectedClip.startFrame + selectedClip.durationInFrames}{' '}
              ({selectedClip.durationInFrames}f)
            </span>
          </div>
          <div className="studio-timeline__inspector-grid">
            <div className="editor-field">
              <label htmlFor="timeline-move-start">Move start frame</label>
              <input
                id="timeline-move-start"
                className="editor-input"
                type="number"
                min={0}
                step={1}
                value={moveStart}
                disabled={disabled}
                onChange={(event) => setMoveStart(event.target.value)}
              />
            </div>
            <div className="editor-field">
              <label htmlFor="timeline-move-track">Track</label>
              <select
                id="timeline-move-track"
                className="editor-input"
                value={moveTrackId}
                disabled={disabled}
                onChange={(event) => setMoveTrackId(event.target.value)}
              >
                {tracks
                  .filter(
                    (track) =>
                      track.kind ===
                      COMPATIBLE_TRACK_KIND[selectedClip.kind],
                  )
                  .map((track) => (
                    <option key={track.id} value={track.id}>
                      {track.name} ({track.id}){track.locked ? ' · locked' : ''}
                    </option>
                  ))}
              </select>
            </div>
            <div className="editor-field">
              <label htmlFor="timeline-trim-start">Trim start to frame</label>
              <input
                id="timeline-trim-start"
                className="editor-input"
                type="number"
                min={0}
                step={1}
                value={trimStart}
                disabled={disabled}
                onChange={(event) => setTrimStart(event.target.value)}
              />
            </div>
            <div className="editor-field">
              <label htmlFor="timeline-trim-end">Trim end to frame</label>
              <input
                id="timeline-trim-end"
                className="editor-input"
                type="number"
                min={1}
                step={1}
                value={trimEnd}
                disabled={disabled}
                onChange={(event) => setTrimEnd(event.target.value)}
              />
            </div>
          </div>
          <div className="badge-row">
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={handleMove}
            >
              Move clip
            </button>
            <button
              type="button"
              className="button button--ghost"
              disabled={disabled}
              onClick={() => handleTrim('start')}
            >
              Trim start
            </button>
            <button
              type="button"
              className="button button--ghost"
              disabled={disabled}
              onClick={() => handleTrim('end')}
            >
              Trim end
            </button>
            <button
              type="button"
              className="button button--ghost"
              disabled={disabled}
              onClick={handleSplit}
            >
              Split at playhead
            </button>
            <button
              type="button"
              className="button button--ghost timeline-danger"
              disabled={disabled}
              onClick={handleDelete}
            >
              Delete clip
            </button>
          </div>
          <StudioSceneTransitionEditor
            document={document}
            clipId={selectedClip.kind === 'scene' ? selectedClip.id : null}
            disabled={disabled}
            onApplyDocument={onApplyDocument}
          />
          <p className="editor-field__hint">
            Drag clips to reorder on the same track or move them to another
            compatible track/frame. Locked tracks reject edits; hidden tracks
            are omitted from preview. Split uses the current playhead frame.
          </p>
        </div>
      ) : (
        <p className="editor-field__hint">
          Select a clip to move, trim, split, or delete it. Drag and drop clips
          to reorder or move them across compatible tracks. Expected clip kind
          for this track type is <code>{expectedClipKindLabel(tracks)}</code>.
        </p>
      )}
    </div>
  );
};

const expectedClipKindLabel = (tracks: readonly StudioTrack[]): string => {
  const kinds = new Set(
    tracks.map((track) => TRACK_KIND_CLIP_KIND[track.kind]),
  );
  return kinds.size === 0 ? 'none' : [...kinds].join(', ');
};
