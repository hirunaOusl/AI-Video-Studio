import {useEffect, useState} from 'react';
import type {
  StudioAssetKind,
  StudioAudioAsset,
  StudioImageAsset,
} from '../../shared/api';
import {
  isStudioAudioAssetFileName,
  isValidStudioAudioAssetPath,
  isValidStudioImageAssetPath,
} from '../../shared/assets';
import {
  fetchProjectAssets,
  fetchProjectAudioAssets,
  importStudioAsset,
  removeStudioAsset,
} from '../api';
import {getSafeStudioImageAssets} from '../studio-image-assets';

const readFileAsBase64 = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
};

const getSafeAudioAssets = (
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
  const assets: StudioAudioAsset[] = [];
  const seen = new Set<string>();
  for (const entry of record.assets) {
    if (
      entry === null ||
      typeof entry !== 'object' ||
      Array.isArray(entry)
    ) {
      continue;
    }
    const candidate = entry as Record<string, unknown>;
    const assetPath = candidate.path;
    const relativePath = candidate.relativePath;
    const name = candidate.name;
    if (
      typeof assetPath !== 'string' ||
      typeof relativePath !== 'string' ||
      typeof name !== 'string'
    ) {
      continue;
    }
    if (
      !isValidStudioAudioAssetPath(assetPath, slug) ||
      !isStudioAudioAssetFileName(name) ||
      assetPath !== `projects/${slug}/${relativePath}` ||
      assetPath.slice(assetPath.lastIndexOf('/') + 1) !== name ||
      seen.has(assetPath)
    ) {
      continue;
    }
    seen.add(assetPath);
    assets.push({path: assetPath, relativePath, name});
  }
  return assets;
};

export const StudioAssetManager = ({
  slug,
  disabled,
  externalReloadKey = 0,
  onAssetsChanged,
}: {
  readonly slug: string;
  readonly disabled: boolean;
  readonly externalReloadKey?: number;
  readonly onAssetsChanged: (kind: StudioAssetKind) => void;
}) => {
  const [images, setImages] = useState<readonly StudioImageAsset[]>([]);
  const [audio, setAudio] = useState<readonly StudioAudioAsset[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  );
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [removingPath, setRemovingPath] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setError(null);
    Promise.all([fetchProjectAssets(slug), fetchProjectAudioAssets(slug)])
      .then(([imageResponse, audioResponse]) => {
        if (cancelled) {
          return;
        }
        const safeImages = getSafeStudioImageAssets(slug, imageResponse);
        const safeAudio = getSafeAudioAssets(slug, audioResponse);
        if (safeImages === null || safeAudio === null) {
          setImages([]);
          setAudio([]);
          setStatus('error');
          setError('The local Studio API returned an unexpected asset list.');
          return;
        }
        setImages(safeImages);
        setAudio(safeAudio);
        setStatus('ready');
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return;
        }
        setImages([]);
        setAudio([]);
        setStatus('error');
        setError(
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Could not load project assets.',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [slug, reloadKey, externalReloadKey]);

  const handleImport = async (
    file: File,
    kind: StudioAssetKind,
    targetPath?: string,
  ): Promise<void> => {
    if (disabled || importing) {
      return;
    }
    setImporting(true);
    setMessage(null);
    setError(null);
    try {
      const dataBase64 = await readFileAsBase64(file);
      const result = await importStudioAsset(slug, {
        kind,
        fileName: file.name,
        dataBase64,
        ...(targetPath !== undefined ? {targetPath} : {}),
      });
      setMessage(
        `${result.replaced ? 'Replaced' : 'Imported'} ${result.asset.path} (${result.asset.sizeBytes} bytes).`,
      );
      setReloadKey((value) => value + 1);
      onAssetsChanged(kind);
    } catch (caught: unknown) {
      setError(
        caught instanceof Error && caught.message.trim().length > 0
          ? caught.message
          : 'Asset could not be imported safely.',
      );
    } finally {
      setImporting(false);
    }
  };

  const handleRemove = async (
    assetPath: string,
    kind: StudioAssetKind,
  ): Promise<void> => {
    if (disabled || importing || removingPath !== null) {
      return;
    }
    setRemovingPath(assetPath);
    setMessage(null);
    setError(null);
    try {
      const result = await removeStudioAsset(slug, {kind, path: assetPath});
      setMessage(`Removed ${result.removedPath}.`);
      setReloadKey((value) => value + 1);
      onAssetsChanged(kind);
    } catch (caught: unknown) {
      setError(
        caught instanceof Error && caught.message.trim().length > 0
          ? caught.message
          : 'Asset could not be removed safely.',
      );
    } finally {
      setRemovingPath(null);
    }
  };

  const inputIdPrefix = `asset-import-${slug}`;

  return (
    <div className="asset-manager">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Local assets</p>
          <h3>Asset manager</h3>
        </div>
        <div className="badge-row">
          <label
            className={`button button--ghost editor-banner__action ${
              importing || disabled ? 'button--disabled' : ''
            }`}
            htmlFor={`${inputIdPrefix}-image`}
          >
            {importing ? 'Importing…' : 'Import image'}
          </label>
          <input
            id={`${inputIdPrefix}-image`}
            className="visually-hidden"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={disabled || importing}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file !== undefined) {
                void handleImport(file, 'image');
              }
            }}
          />
          <label
            className={`button button--ghost editor-banner__action ${
              importing || disabled ? 'button--disabled' : ''
            }`}
            htmlFor={`${inputIdPrefix}-audio`}
          >
            Import audio
          </label>
          <input
            id={`${inputIdPrefix}-audio`}
            className="visually-hidden"
            type="file"
            accept="audio/mpeg,audio/wav,audio/mp4,audio/aac,audio/ogg,.mp3,.wav,.m4a,.aac,.ogg"
            disabled={disabled || importing}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file !== undefined) {
                void handleImport(file, 'audio');
              }
            }}
          />
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={disabled || importing}
            onClick={() => setReloadKey((value) => value + 1)}
          >
            Refresh
          </button>
        </div>
      </div>

      {message !== null ? (
        <p className="editor-field__hint" role="status">
          {message}
        </p>
      ) : null}
      {error !== null ? (
        <p className="editor-field__error" role="alert">
          {error}
        </p>
      ) : null}
      {status === 'loading' ? (
        <p className="editor-field__hint" role="status">
          Loading project assets…
        </p>
      ) : null}

      <div className="asset-manager__grid">
        <div className="asset-manager__section">
          <h4>Images ({images.length})</h4>
          {images.length === 0 ? (
            <p className="editor-field__hint">
              No local images in <code>public/projects/{slug}/</code> yet.
            </p>
          ) : (
            <ul className="asset-manager__list">
              {images.map((asset) => (
                <li className="asset-manager__item" key={asset.path}>
                  <img
                    className="asset-manager__thumb"
                    src={`/${asset.path}`}
                    alt={asset.name}
                    loading="lazy"
                  />
                  <div className="asset-manager__meta">
                    <strong>{asset.name}</strong>
                    <span className="mono">{asset.relativePath}</span>
                    <label className="button button--ghost studio-timeline__tiny">
                      Replace
                      <input
                        className="visually-hidden"
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={disabled || importing}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = '';
                          if (file !== undefined) {
                            void handleImport(file, 'image', asset.path);
                          }
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="button button--ghost studio-timeline__tiny timeline-danger"
                      disabled={disabled || importing || removingPath !== null}
                      onClick={() => void handleRemove(asset.path, 'image')}
                    >
                      {removingPath === asset.path ? 'Removing…' : 'Remove'}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="asset-manager__section">
          <h4>Audio ({audio.length})</h4>
          {audio.length === 0 ? (
            <p className="editor-field__hint">
              No local audio in <code>public/projects/{slug}/</code> yet.
            </p>
          ) : (
            <ul className="asset-manager__list">
              {audio.map((asset) => (
                <li className="asset-manager__item" key={asset.path}>
                  <div className="asset-manager__meta">
                    <strong>{asset.name}</strong>
                    <span className="mono">{asset.relativePath}</span>
                    <audio
                      controls
                      preload="none"
                      src={`/${asset.path}`}
                      className="asset-manager__audio"
                    />
                    <label className="button button--ghost studio-timeline__tiny">
                      Replace
                      <input
                        className="visually-hidden"
                        type="file"
                        accept="audio/mpeg,audio/wav,audio/mp4,audio/aac,audio/ogg,.mp3,.wav,.m4a,.aac,.ogg"
                        disabled={disabled || importing}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = '';
                          if (file !== undefined) {
                            void handleImport(file, 'audio', asset.path);
                          }
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="button button--ghost studio-timeline__tiny timeline-danger"
                      disabled={disabled || importing || removingPath !== null}
                      onClick={() => void handleRemove(asset.path, 'audio')}
                    >
                      {removingPath === asset.path ? 'Removing…' : 'Remove'}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <p className="editor-field__hint">
        Imported files stay under the approved project asset directory and are
        served read-only for preview. Replacement requires an explicit per-file
        Replace action.
      </p>
    </div>
  );
};
