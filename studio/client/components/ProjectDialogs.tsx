import {useEffect, useId, useState} from 'react';
import type {
  StudioProjectSummary,
} from '../../shared/api';
import {
  createStudioProject,
  deleteStudioProject,
  duplicateStudioProject,
  renameStudioProject,
} from '../api';
import {AlertIcon} from './Icons';

const DialogShell = ({
  title,
  description,
  busy,
  onClose,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}) => {
  const titleId = useId();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [busy, onClose]);
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-card__header">
          <div>
            <h2 id={titleId}>{title}</h2>
            <p className="editor-field__hint">{description}</p>
          </div>
          <button
            type="button"
            className="button button--ghost modal-card__close"
            onClick={onClose}
            disabled={busy}
            aria-label="Close dialog"
          >
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

const errorMessage = (caught: unknown, fallback: string): string => {
  return caught instanceof Error && caught.message.trim().length > 0
    ? caught.message
    : fallback;
};

export const CreateProjectDialog = ({
  onClose,
  onCompleted,
}: {
  readonly onClose: () => void;
  readonly onCompleted: (message: string) => void;
}) => {
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState('explainer');
  const [style, setStyle] = useState('cinematic-dark');
  const [aspectRatio, setAspectRatio] = useState('16:9');
  const [resolution, setResolution] = useState('1080p');
  const [fps, setFps] = useState(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await createStudioProject({
        slug: slug.trim(),
        title: title.trim(),
        ...(description.trim().length > 0
          ? {description: description.trim()}
          : {}),
        template,
        style,
        aspectRatio,
        resolution,
        fps,
      });
      onCompleted(
        `Created project "${response.project.title}" (${response.project.slug}) and synchronized the registry.`,
      );
    } catch (caught: unknown) {
      setError(errorMessage(caught, 'Could not create project safely.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogShell
      title="New project"
      description="Creates a validated canonical script project with safe local defaults."
      busy={busy}
      onClose={onClose}
    >
      <form
        className="modal-card__body"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="editor-form-grid">
          <div className="editor-field">
            <label htmlFor="new-project-slug">Project slug</label>
            <input
              id="new-project-slug"
              className="editor-input"
              type="text"
              value={slug}
              required
              pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
              placeholder="my-new-video"
              disabled={busy}
              onChange={(event) => setSlug(event.target.value)}
            />
            <p className="editor-field__hint">
              Lowercase letters, digits, and single hyphens. This becomes the
              folder name and URL.
            </p>
          </div>
          <div className="editor-field">
            <label htmlFor="new-project-title">Title</label>
            <input
              id="new-project-title"
              className="editor-input"
              type="text"
              value={title}
              required
              disabled={busy}
              placeholder="My new video"
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div className="editor-field editor-field--wide">
            <label htmlFor="new-project-description">Description</label>
            <textarea
              id="new-project-description"
              className="editor-textarea"
              rows={2}
              value={description}
              disabled={busy}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <div className="editor-field">
            <label htmlFor="new-project-template">Template</label>
            <select
              id="new-project-template"
              className="editor-input"
              value={template}
              disabled={busy}
              onChange={(event) => setTemplate(event.target.value)}
            >
              <option value="explainer">explainer</option>
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="new-project-style">Style</label>
            <select
              id="new-project-style"
              className="editor-input"
              value={style}
              disabled={busy}
              onChange={(event) => setStyle(event.target.value)}
            >
              <option value="cinematic-dark">cinematic-dark</option>
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="new-project-aspect">Aspect ratio</label>
            <select
              id="new-project-aspect"
              className="editor-input"
              value={aspectRatio}
              disabled={busy}
              onChange={(event) => setAspectRatio(event.target.value)}
            >
              <option value="16:9">16:9</option>
            </select>
            <p className="editor-field__hint">
              The explainer template currently supports 16:9 landscape.
            </p>
          </div>
          <div className="editor-field">
            <label htmlFor="new-project-resolution">Resolution</label>
            <select
              id="new-project-resolution"
              className="editor-input"
              value={resolution}
              disabled={busy}
              onChange={(event) => setResolution(event.target.value)}
            >
              <option value="1080p">1080p</option>
              <option value="720p">720p</option>
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="new-project-fps">FPS</label>
            <input
              id="new-project-fps"
              className="editor-input"
              type="number"
              min={1}
              max={60}
              step={1}
              value={fps}
              disabled={busy}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isInteger(value) && value >= 1 && value <= 60) {
                  setFps(value);
                }
              }}
            />
          </div>
        </div>
        {error !== null ? (
          <p className="editor-field__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-card__actions">
          <button
            type="button"
            className="button button--ghost"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="button"
            disabled={busy || slug.trim().length === 0 || title.trim().length === 0}
          >
            {busy ? 'Creating…' : 'Create project'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
};

export const RenameProjectDialog = ({
  project,
  onClose,
  onCompleted,
}: {
  readonly project: StudioProjectSummary;
  readonly onClose: () => void;
  readonly onCompleted: (message: string) => void;
}) => {
  const [title, setTitle] = useState(project.title);
  const [newSlug, setNewSlug] = useState(project.slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slugChanged = newSlug.trim() !== project.slug;
  const titleChanged = title.trim() !== project.title;
  const submit = async (): Promise<void> => {
    if (busy) {
      return;
    }
    if (!slugChanged && !titleChanged) {
      setError('Change the title or slug before saving.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await renameStudioProject(project.slug, {
        title: title.trim(),
        ...(slugChanged ? {newSlug: newSlug.trim()} : {}),
      });
      onCompleted(
        `Renamed project to "${response.project.title}" (${response.project.slug}) and preserved a backup.`,
      );
    } catch (caught: unknown) {
      setError(errorMessage(caught, 'Could not rename project safely.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogShell
      title="Rename project"
      description="Updates the project manifest, plan, Studio document paths, and asset locations safely with a backup."
      busy={busy}
      onClose={onClose}
    >
      <form
        className="modal-card__body"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="editor-form-grid">
          <div className="editor-field editor-field--wide">
            <label htmlFor="rename-project-title">Title</label>
            <input
              id="rename-project-title"
              className="editor-input"
              type="text"
              value={title}
              required
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div className="editor-field editor-field--wide">
            <label htmlFor="rename-project-slug">Slug</label>
            <input
              id="rename-project-slug"
              className="editor-input"
              type="text"
              value={newSlug}
              required
              pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
              disabled={busy}
              onChange={(event) => setNewSlug(event.target.value)}
            />
            <p className="editor-field__hint">
              Changing the slug moves the project folder and public assets and
              updates project-scoped local asset paths.
            </p>
          </div>
        </div>
        {error !== null ? (
          <p className="editor-field__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-card__actions">
          <button
            type="button"
            className="button button--ghost"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button type="submit" className="button" disabled={busy}>
            {busy ? 'Renaming…' : 'Rename project'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
};

export const DuplicateProjectDialog = ({
  project,
  suggestedSlug,
  suggestedTitle,
  onClose,
  onCompleted,
}: {
  readonly project: StudioProjectSummary;
  readonly suggestedSlug: string;
  readonly suggestedTitle: string;
  readonly onClose: () => void;
  readonly onCompleted: (message: string) => void;
}) => {
  const [newSlug, setNewSlug] = useState(suggestedSlug);
  const [newTitle, setNewTitle] = useState(suggestedTitle);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await duplicateStudioProject(project.slug, {
        newSlug: newSlug.trim(),
        newTitle: newTitle.trim(),
      });
      onCompleted(
        `Duplicated "${project.title}" as "${response.project.title}" (${response.project.slug}) with independent Studio document and local assets.`,
      );
    } catch (caught: unknown) {
      setError(errorMessage(caught, 'Could not duplicate project safely.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogShell
      title="Duplicate project"
      description={`Creates a new independent copy of "${project.title}" without changing the source project.`}
      busy={busy}
      onClose={onClose}
    >
      <form
        className="modal-card__body"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="editor-form-grid">
          <div className="editor-field editor-field--wide">
            <label htmlFor="duplicate-project-title">New title</label>
            <input
              id="duplicate-project-title"
              className="editor-input"
              type="text"
              value={newTitle}
              required
              disabled={busy}
              onChange={(event) => setNewTitle(event.target.value)}
            />
          </div>
          <div className="editor-field editor-field--wide">
            <label htmlFor="duplicate-project-slug">New slug</label>
            <input
              id="duplicate-project-slug"
              className="editor-input"
              type="text"
              value={newSlug}
              required
              pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
              disabled={busy}
              onChange={(event) => setNewSlug(event.target.value)}
            />
            <p className="editor-field__hint">
              The copy gets its own project folder, composition ID, Studio
              document, and copied local image/audio assets.
            </p>
          </div>
        </div>
        {error !== null ? (
          <p className="editor-field__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-card__actions">
          <button
            type="button"
            className="button button--ghost"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button type="submit" className="button" disabled={busy}>
            {busy ? 'Duplicating…' : 'Duplicate project'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
};

export const DeleteProjectDialog = ({
  project,
  onClose,
  onCompleted,
}: {
  readonly project: StudioProjectSummary;
  readonly onClose: () => void;
  readonly onCompleted: (message: string) => void;
}) => {
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmed = confirmation === project.slug;
  const submit = async (): Promise<void> => {
    if (busy || !confirmed) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await deleteStudioProject(project.slug, {
        confirmSlug: confirmation,
      });
      onCompleted(
        `Deleted project "${project.slug}". Backup saved at ${response.backupPath}.`,
      );
    } catch (caught: unknown) {
      setError(errorMessage(caught, 'Could not delete project safely.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogShell
      title="Delete project"
      description="Destructive action: the project folder and its public assets are removed from the workspace, with a backup kept under out/studio-backups/projects/."
      busy={busy}
      onClose={onClose}
    >
      <form
        className="modal-card__body"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="editor-banner editor-banner--error" role="alert">
          <AlertIcon className="icon icon--sm" />
          <div>
            <span>
              This will remove <strong>{project.title}</strong> (
              <code>{project.slug}</code>) from the project library and
              regenerate the runtime registry.
            </span>
          </div>
        </div>
        <div className="editor-field">
          <label htmlFor="delete-project-confirm">
            Type <code>{project.slug}</code> to confirm
          </label>
          <input
            id="delete-project-confirm"
            className="editor-input"
            type="text"
            value={confirmation}
            autoComplete="off"
            disabled={busy}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </div>
        {error !== null ? (
          <p className="editor-field__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-card__actions">
          <button
            type="button"
            className="button button--ghost"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="button timeline-danger"
            disabled={busy || !confirmed}
          >
            {busy ? 'Deleting…' : 'Delete project permanently'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
};
