import {useId, useState} from 'react';
import type {StudioImageAsset} from '../../shared/api';

export type ImageAssetPickerStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'error';

export const ImageAssetPicker = ({
  slug,
  selectedPath,
  assets,
  status,
  errorMessage,
  disabled,
  onSelect,
  onReload,
}: {
  readonly slug: string;
  readonly selectedPath: string;
  readonly assets: readonly StudioImageAsset[];
  readonly status: ImageAssetPickerStatus;
  readonly errorMessage: string | null;
  readonly disabled: boolean;
  readonly onSelect: (path: string) => void;
  readonly onReload: () => void;
}) => {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const selectedDiscovered =
    selectedPath.length > 0 &&
    assets.some((asset) => asset.path === selectedPath);
  const loading = status === 'idle' || status === 'loading';

  return (
    <div className="asset-picker">
      <div className="asset-picker__header">
        <button
          type="button"
          className="button button--ghost asset-picker__toggle"
          aria-expanded={open}
          aria-controls={panelId}
          disabled={disabled}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? 'Hide local images' : 'Choose local image'}
        </button>
        {selectedPath.length > 0 ? (
          <code className="asset-picker__current">{selectedPath}</code>
        ) : null}
      </div>
      {open ? (
        <div id={panelId} className="asset-picker__panel">
          <p className="editor-field__hint">
            Local images only from <code>public/projects/{slug}/</code>. Only
            PNG, JPG, JPEG, and WebP files are shown.
          </p>
          {loading ? (
            <p className="editor-field__hint" role="status">
              Loading local images…
            </p>
          ) : null}
          {status === 'error' ? (
            <div className="asset-picker__message" role="alert">
              <p className="editor-field__error">
                {errorMessage ?? 'Could not load local image assets.'}
              </p>
            </div>
          ) : null}
          {status === 'ready' && assets.length === 0 ? (
            <p className="editor-field__hint" role="status">
              No local images found under <code>public/projects/{slug}/</code>.
            </p>
          ) : null}
          {status === 'ready' && assets.length > 0 ? (
            <>
              <ul className="asset-picker__list">
                {assets.map((asset) => {
                  const selected = asset.path === selectedPath;
                  return (
                    <li key={asset.path}>
                      <button
                        type="button"
                        className={`asset-picker__item ${
                          selected ? 'asset-picker__item--selected' : ''
                        }`}
                        aria-pressed={selected}
                        aria-label={`Select ${asset.relativePath}`}
                        title={asset.path}
                        disabled={disabled}
                        onClick={() => onSelect(asset.path)}
                      >
                        <span className="asset-picker__name">
                          {asset.name}
                        </span>
                        {asset.relativePath !== asset.name ? (
                          <span className="asset-picker__path mono">
                            {asset.relativePath}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {selectedPath.length > 0 && !selectedDiscovered ? (
                <p className="editor-field__hint">
                  The current image path is not in the discovered asset list.
                </p>
              ) : null}
            </>
          ) : null}
          {!loading ? (
            <div className="asset-picker__actions">
              <button
                type="button"
                className="button button--ghost asset-picker__reload"
                disabled={disabled}
                onClick={onReload}
              >
                Refresh asset list
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
