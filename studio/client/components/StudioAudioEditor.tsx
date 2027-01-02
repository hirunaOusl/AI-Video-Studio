import {useEffect, useState} from 'react';
import type {
  StudioAudio,
  StudioDocumentContent,
} from '../../shared/studio-document';
import {
  validateStudioDocumentContent,
} from '../../shared/studio-timeline';
import type {StudioAudioAsset} from '../../shared/api';
import {isStudioAudioAssetFileName, isValidStudioAudioAssetPath} from '../../shared/assets';
import {fetchProjectAudioAssets} from '../api';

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

const getAudioAssets = (
  slug: string,
  response: unknown,
): readonly StudioAudioAsset[] | null => {
  if (
    response === null ||
    typeof response !== 'object' ||
    Array.isArray(response)
  ) {
    return null;
  }
  const record = response as Record<string, unknown>;
  if (record.slug !== slug || !Array.isArray(record.assets)) {
    return null;
  }
  return record.assets.flatMap((entry) => {
    if (
      entry === null ||
      typeof entry !== 'object' ||
      Array.isArray(entry)
    ) {
      return [];
    }
    const candidate = entry as Record<string, unknown>;
    const assetPath = candidate.path;
    const relativePath = candidate.relativePath;
    const name = candidate.name;
    if (
      typeof assetPath !== 'string' ||
      typeof relativePath !== 'string' ||
      typeof name !== 'string' ||
      !isValidStudioAudioAssetPath(assetPath, slug) ||
      !isStudioAudioAssetFileName(name) ||
      assetPath !== `projects/${slug}/${relativePath}` ||
      assetPath.slice(assetPath.lastIndexOf('/') + 1) !== name
    ) {
      return [];
    }
    return [{path: assetPath, relativePath, name}];
  });
};

export const StudioAudioEditor = ({
  slug,
  document,
  disabled,
  reloadKey,
  onApplyDocument,
}: {
  readonly slug: string;
  readonly document: StudioDocumentContent;
  readonly disabled: boolean;
  readonly reloadKey: number;
  readonly onApplyDocument: (
    nextDocument: StudioDocumentContent,
    mergeKey: string,
  ) => void;
}) => {
  const [assets, setAssets] = useState<readonly StudioAudioAsset[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [selectedAudioId, setSelectedAudioId] = useState<string | null>(
    document.audio[0]?.id ?? null,
  );
  const [feedback, setFeedback] = useState<string | null>(null);
  const [localReloadKey, setLocalReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    fetchProjectAudioAssets(slug)
      .then((response: unknown) => {
        if (cancelled) {
          return;
        }
        const nextAssets = getAudioAssets(slug, response);
        if (nextAssets === null) {
          setAssets([]);
          setStatus('error');
          return;
        }
        setAssets(nextAssets);
        setStatus('ready');
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setAssets([]);
        setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [slug, reloadKey, localReloadKey]);

  const selectedAudio =
    selectedAudioId === null
      ? undefined
      : document.audio.find((audio) => audio.id === selectedAudioId);

  const applyCandidate = (
    candidate: StudioDocumentContent,
    mergeKey: string,
  ): boolean => {
    const validation = validateStudioDocumentContent(candidate);
    if (!validation.ok) {
      setFeedback(
        validation.errors[0]?.message ?? 'Audio edit is not valid.',
      );
      return false;
    }
    setFeedback(null);
    onApplyDocument(candidate, mergeKey);
    return true;
  };

  const handleAdd = (asset: StudioAudioAsset): void => {
    const audioId = makeUniqueId(
      'audio',
      new Set(document.audio.map((entry) => entry.id)),
    );
    const trackId = makeUniqueId(
      'track_audio',
      new Set(document.tracks.map((track) => track.id)),
    );
    const clipId = makeUniqueId(
      'clip_audio',
      new Set(document.clips.map((clip) => clip.id)),
    );
    const durationInFrames = Math.max(
      1,
      Math.min(150, document.durationInFrames),
    );
    const nextOrder =
      document.tracks.reduce(
        (maximum, track) => Math.max(maximum, track.order),
        -1,
      ) + 1;
    const audio: StudioAudio = {
      id: audioId,
      src: asset.path,
      durationInFrames,
      title: asset.name,
      volume: 1,
      fadeInFrames: 0,
      fadeOutFrames: 0,
      loop: false,
    };
    const candidate: StudioDocumentContent = {
      ...document,
      audio: [...document.audio, audio],
      tracks: [
        ...document.tracks,
        {
          id: trackId,
          kind: 'audio',
          name: `Audio · ${asset.name}`,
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
          kind: 'audio',
          refId: audioId,
          startFrame: 0,
          durationInFrames,
          sourceStartFrame: 0,
        },
      ],
    };
    if (applyCandidate(candidate, `audio:${audioId}:add`)) {
      setSelectedAudioId(audioId);
    }
  };

  const handleUpdate = (
    updated: StudioAudio,
    mergeKey: string,
  ): void => {
    const previous = document.audio.find((audio) => audio.id === updated.id);
    if (previous === undefined) {
      return;
    }
    const clips =
      updated.durationInFrames === previous.durationInFrames
        ? document.clips
        : document.clips.flatMap((clip) => {
            if (clip.kind !== 'audio' || clip.refId !== updated.id) {
              return [clip];
            }
            const remaining = updated.durationInFrames - clip.sourceStartFrame;
            if (remaining <= 0) {
              return [];
            }
            return clip.durationInFrames > remaining
              ? [{...clip, durationInFrames: remaining}]
              : [clip];
          });
    const updatedAt = new Date().toISOString();
    const candidate: StudioDocumentContent = {
      ...document,
      audio: document.audio.map((audio) =>
        audio.id === updated.id ? updated : audio,
      ),
      clips,
      ...(document.voiceovers !== undefined
        ? {
            voiceovers: document.voiceovers.map((voiceover) =>
              voiceover.audioId === updated.id
                ? {
                    ...voiceover,
                    audioAssetPath: updated.src,
                    durationInFrames: updated.durationInFrames,
                    updatedAt,
                  }
                : voiceover,
            ),
          }
        : {}),
    };
    if (applyCandidate(candidate, mergeKey)) {
      setSelectedAudioId(updated.id);
    }
  };

  const handleRemove = (audioId: string): void => {
    const removedClipIds = new Set(
      document.clips
        .filter((clip) => clip.kind === 'audio' && clip.refId === audioId)
        .map((clip) => clip.id),
    );
    const removedTrackIds = new Set(
      document.clips
        .filter((clip) => clip.kind === 'audio' && clip.refId === audioId)
        .map((clip) => clip.trackId),
    );
    const lockedTrack = document.tracks.find(
      (track) => removedTrackIds.has(track.id) && track.locked,
    );
    if (lockedTrack !== undefined) {
      setFeedback(
        `Track "${lockedTrack.name}" is locked. Unlock it before removing this audio.`,
      );
      return;
    }
    const remainingClips = document.clips.filter(
      (clip) => !removedClipIds.has(clip.id),
    );
    const usedTrackIds = new Set(remainingClips.map((clip) => clip.trackId));
    const updatedAt = new Date().toISOString();
    const candidate: StudioDocumentContent = {
      ...document,
      audio: document.audio.filter((audio) => audio.id !== audioId),
      clips: remainingClips,
      transitions: document.transitions.filter(
        (transition) => !removedClipIds.has(transition.clipId),
      ),
      tracks: document.tracks.filter(
        (track) => track.kind !== 'audio' || usedTrackIds.has(track.id),
      ),
      ...(document.voiceovers !== undefined
        ? {
            voiceovers: document.voiceovers.map((voiceover) => {
              if (voiceover.audioId !== audioId) {
                return voiceover;
              }
              const {
                audioId: _audioId,
                audioAssetPath: _audioAssetPath,
                durationInFrames: _durationInFrames,
                generatedAt: _generatedAt,
                error: _error,
                ...draft
              } = voiceover;
              return {
                ...draft,
                status: 'draft' as const,
                updatedAt,
              };
            }),
          }
        : {}),
    };
    if (applyCandidate(candidate, `audio:${audioId}:remove`)) {
      setSelectedAudioId(candidate.audio[0]?.id ?? null);
    }
  };

  const updateNumber = (
    field:
      | 'durationInFrames'
      | 'volume'
      | 'fadeInFrames'
      | 'fadeOutFrames',
    rawValue: string,
  ): void => {
    if (selectedAudio === undefined) {
      return;
    }
    const value = Number(rawValue);
    if (rawValue.trim() === '' || !Number.isFinite(value)) {
      return;
    }
    const normalized =
      field === 'volume' ? value : Math.max(0, Math.round(value));
    handleUpdate(
      {...selectedAudio, [field]: normalized},
      `audio:${selectedAudio.id}:${field}`,
    );
  };

  return (
    <div className="studio-audio">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Audio studio</p>
          <h3>Music, effects, and voiceover tracks</h3>
        </div>
        <div className="badge-row">
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={disabled}
            onClick={() => setLocalReloadKey((value) => value + 1)}
          >
            Refresh audio assets
          </button>
        </div>
      </div>

      {feedback !== null ? (
        <p className="editor-field__error" role="alert">
          {feedback}
        </p>
      ) : null}

      <div className="studio-audio__sources">
        <p className="editor-field__hint">
          Add a local audio asset. Import files in the Asset manager or generate
          narration in the Voiceover studio first.
        </p>
        {status === 'loading' ? (
          <p className="editor-field__hint" role="status">
            Loading audio assets…
          </p>
        ) : null}
        {status === 'error' ? (
          <p className="editor-field__error" role="alert">
            Could not load local audio assets.
          </p>
        ) : null}
        {status === 'ready' && assets.length === 0 ? (
          <p className="editor-field__hint">
            No local audio files found under{' '}
            <code>public/projects/{slug}/</code>.
          </p>
        ) : null}
        {status === 'ready' && assets.length > 0 ? (
          <div className="badge-row">
            {assets.map((asset) => (
              <button
                key={asset.path}
                type="button"
                className="button button--ghost studio-timeline__tiny"
                disabled={disabled}
                title={asset.path}
                onClick={() => handleAdd(asset)}
              >
                Add {asset.name}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {document.audio.length === 0 ? (
        <p className="editor-field__hint">
          No audio tracks yet. Add a local audio asset above, then trim and
          position its clip in the timeline.
        </p>
      ) : (
        <div className="studio-overlays__layout">
          <ol className="studio-overlays__list">
            {document.audio.map((audio, index) => (
              <li key={audio.id}>
                <div
                  className={`studio-overlays__item ${
                    audio.id === selectedAudioId
                      ? 'studio-overlays__item--active'
                      : ''
                  }`}
                >
                  <button
                    type="button"
                    className="studio-overlays__select"
                    aria-pressed={audio.id === selectedAudioId}
                    disabled={disabled}
                    onClick={() => setSelectedAudioId(audio.id)}
                  >
                    <span className="mono">{index + 1}</span>
                    <span className="studio-overlays__label">
                      {audio.title ?? audio.src}
                    </span>
                  </button>
                  <div className="studio-overlays__item-actions">
                    <button
                      type="button"
                      className="button button--ghost studio-timeline__tiny timeline-danger"
                      disabled={disabled}
                      onClick={() => handleRemove(audio.id)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ol>

          {selectedAudio !== undefined ? (
            <div className="studio-overlays__inspector">
              <div className="editor-form-grid">
                <div className="editor-field">
                  <label htmlFor="audio-title">Title</label>
                  <input
                    id="audio-title"
                    className="editor-input"
                    type="text"
                    value={selectedAudio.title ?? ''}
                    disabled={disabled}
                    onChange={(event) =>
                      handleUpdate(
                        {
                          ...selectedAudio,
                          ...(event.target.value.length > 0
                            ? {title: event.target.value}
                            : {title: undefined}),
                        } as StudioAudio,
                        `audio:${selectedAudio.id}:title`,
                      )
                    }
                  />
                </div>
                <div className="editor-field">
                  <label htmlFor="audio-src">Source path</label>
                  <select
                    id="audio-src"
                    className="editor-input"
                    value={selectedAudio.src}
                    disabled={disabled}
                    onChange={(event) =>
                      handleUpdate(
                        {...selectedAudio, src: event.target.value},
                        `audio:${selectedAudio.id}:src`,
                      )
                    }
                  >
                    {!assets.some(
                      (asset) => asset.path === selectedAudio.src,
                    ) ? (
                      <option value={selectedAudio.src}>
                        {selectedAudio.src}
                      </option>
                    ) : null}
                    {assets.map((asset) => (
                      <option key={asset.path} value={asset.path}>
                        {asset.relativePath}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="editor-field">
                  <label htmlFor="audio-duration">Duration (frames)</label>
                  <input
                    id="audio-duration"
                    className="editor-input"
                    type="number"
                    min={1}
                    step={1}
                    value={selectedAudio.durationInFrames}
                    disabled={disabled}
                    onChange={(event) =>
                      updateNumber('durationInFrames', event.target.value)
                    }
                  />
                </div>
                <div className="editor-field">
                  <label htmlFor="audio-volume">Volume</label>
                  <input
                    id="audio-volume"
                    className="editor-input"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={selectedAudio.volume ?? 1}
                    disabled={disabled}
                    onChange={(event) =>
                      updateNumber('volume', event.target.value)
                    }
                  />
                </div>
                <div className="editor-field">
                  <label htmlFor="audio-fade-in">Fade in (frames)</label>
                  <input
                    id="audio-fade-in"
                    className="editor-input"
                    type="number"
                    min={0}
                    step={1}
                    value={selectedAudio.fadeInFrames ?? 0}
                    disabled={disabled}
                    onChange={(event) =>
                      updateNumber('fadeInFrames', event.target.value)
                    }
                  />
                </div>
                <div className="editor-field">
                  <label htmlFor="audio-fade-out">Fade out (frames)</label>
                  <input
                    id="audio-fade-out"
                    className="editor-input"
                    type="number"
                    min={0}
                    step={1}
                    value={selectedAudio.fadeOutFrames ?? 0}
                    disabled={disabled}
                    onChange={(event) =>
                      updateNumber('fadeOutFrames', event.target.value)
                    }
                  />
                </div>
                <div className="editor-field">
                  <label className="editor-checkbox" htmlFor="audio-loop">
                    <input
                      id="audio-loop"
                      type="checkbox"
                      checked={selectedAudio.loop ?? false}
                      disabled={disabled}
                      onChange={(event) =>
                        handleUpdate(
                          {...selectedAudio, loop: event.target.checked},
                          `audio:${selectedAudio.id}:loop`,
                        )
                      }
                    />
                    <span>Loop audio</span>
                  </label>
                </div>
              </div>
              <audio
                controls
                preload="none"
                src={`/${selectedAudio.src}`}
                className="asset-manager__audio"
              />
              <p className="editor-field__hint">
                Trim, move, split, and delete audio clips in the timeline.
                Fade values are relative to the audio definition duration.
              </p>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
