import {useEffect, useState} from 'react';
import type {
  StudioProjectDetailResponse,
  StudioScenesResponse,
} from '../../shared/api';
import type {StudioDocumentContent} from '../../shared/studio-document';
import {
  fetchProjectDetail,
  fetchProjectScenes,
  StudioApiError,
} from '../api';
import {
  formatDurationSeconds,
  formatPlanKind,
  formatResolution,
  formatSceneRange,
  formatTimecode,
} from '../format';
import {handleAppLink} from '../router';
import {
  AlertIcon,
  ArrowLeftIcon,
  CheckIcon,
  FilmIcon,
  LayersIcon,
  ShieldIcon,
} from './Icons';
import {ProjectPreview} from './ProjectPreview';
import {StudioDocumentEditor} from './StudioDocumentEditor';

type WorkspaceState = {
  readonly detail: StudioProjectDetailResponse;
  readonly scenes: StudioScenesResponse;
};

const BackToDashboard = () => (
  <a
    className="back-link"
    href="/"
    onClick={(event) => handleAppLink(event, '/')}
  >
    <ArrowLeftIcon className="icon icon--sm" />
    Dashboard
  </a>
);

const LoadingState = () => (
  <div className="page">
    <BackToDashboard />
    <section className="panel panel--loading" aria-busy="true">
      <div className="skeleton skeleton--title" />
      <div className="skeleton skeleton--line" />
      <div className="workspace-layout">
        <div className="skeleton skeleton--preview" />
        <div className="skeleton skeleton--card" />
      </div>
    </section>
  </div>
);

const ErrorState = ({
  message,
  notFound,
  onRetry,
}: {
  readonly message: string;
  readonly notFound: boolean;
  readonly onRetry: () => void;
}) => (
  <div className="page">
    <BackToDashboard />
    <section className="panel panel--error" role="alert">
      <AlertIcon className="icon icon--danger" />
      <div>
        <h2>{notFound ? 'Project not found' : 'Could not load this project'}</h2>
        <p>{message}</p>
      </div>
      {notFound ? (
        <a
          className="button"
          href="/"
          onClick={(event) => handleAppLink(event, '/')}
        >
          Back to dashboard
        </a>
      ) : (
        <button type="button" className="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </section>
  </div>
);

export const ProjectWorkspace = ({slug}: {readonly slug: string}) => {
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{
    readonly message: string;
    readonly notFound: boolean;
  } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [studioDocument, setStudioDocument] =
    useState<StudioDocumentContent | null>(null);
  const [playheadFrame, setPlayheadFrame] = useState(0);

  useEffect(() => {
    document.title = `Project ${slug} — AI Video Studio`;
  }, [slug]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([
      fetchProjectDetail(slug),
      fetchProjectScenes(slug),
    ])
      .then(([detail, scenes]) => {
        if (cancelled) {
          return;
        }
        setState({detail, scenes});
        if (detail.valid) {
          document.title = `${detail.project.title} — AI Video Studio`;
        }
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return;
        }
        const notFound =
          caught instanceof StudioApiError && caught.status === 404;
        setError({
          notFound,
          message:
            caught instanceof Error
              ? caught.message
              : 'Could not load this project.',
        });
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [slug, reloadKey]);

  if (loading) {
    return <LoadingState />;
  }

  if (error) {
    return (
      <ErrorState
        message={error.message}
        notFound={error.notFound}
        onRetry={() => setReloadKey((value) => value + 1)}
      />
    );
  }

  if (!state) {
    return null;
  }

  if (!state.detail.valid) {
    const errors = state.detail.validation.errors;
    return (
      <div className="page">
        <BackToDashboard />
        <header className="workspace-header">
          <p className="eyebrow">Project workspace</p>
          <h1 className="workspace-header__title mono">{state.detail.slug}</h1>
          <div className="badge-row">
            <span className="badge badge--invalid">
              <AlertIcon className="icon icon--xs" />
              Validation failed
            </span>
          </div>
        </header>
        <section className="panel panel--invalid">
          <div className="panel__heading">
            <span className="panel__icon panel__icon--danger">
              <AlertIcon className="icon" />
            </span>
            <div>
              <h2>This project needs attention</h2>
              <p>
                Fix the validation issues below before it can be previewed and
                edited. Studio made no changes.
              </p>
            </div>
          </div>
          <ul className="error-list error-list--panel">
            {errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </section>
      </div>
    );
  }

  const {project} = state.detail;
  const scenes = state.scenes.valid ? state.scenes : null;
  const validation = state.detail.validation;
  const totalDuration =
    scenes && scenes.durationInFrames > 0 ? scenes.durationInFrames : 1;

  return (
    <div className="page">
      <BackToDashboard />

      <header className="workspace-header">
        <div className="workspace-header__main">
          <p className="eyebrow">
            <span className="eyebrow__dot" />
            Project workspace
          </p>
          <h1 className="workspace-header__title">{project.title}</h1>
          <p className="mono workspace-header__slug">{project.slug}</p>
          {project.description ? (
            <p className="workspace-header__description">
              {project.description}
            </p>
          ) : null}
        </div>
        <div className="badge-row workspace-header__badges">
          <span className="badge badge--valid">
            <CheckIcon className="icon icon--xs" />
            Valid
          </span>
          <span className="badge badge--neutral">{project.template}</span>
          <span className="badge badge--neutral">{project.style}</span>
          <span className="badge badge--accent">
            {formatPlanKind(project.planKind)}
          </span>
        </div>
      </header>

      <div className="workspace-layout">
        <div className="workspace-main">
          <section className="panel preview-panel">
            <div className="panel__heading panel__heading--compact">
              <div>
                <p className="panel__eyebrow">Composition</p>
                <h2>Embedded preview</h2>
              </div>
              <span className="count-pill">
                <FilmIcon className="icon icon--sm" />
                {formatDurationSeconds(project.durationSeconds)}
              </span>
            </div>
            <ProjectPreview
              project={project}
              studioDocument={studioDocument}
              playheadFrame={playheadFrame}
            />
            <p className="panel__note">
              Preview renders the live Studio document when a{' '}
              <code>studio.json</code> sidecar is loaded, otherwise it falls
              back to the canonical project files. Studio edits remain in the
              sidecar until you explicitly publish/apply them.
            </p>
          </section>

          <StudioDocumentEditor
            slug={slug}
            fps={project.fps}
            onDocumentChange={setStudioDocument}
            playheadFrame={playheadFrame}
            onPlayheadChange={setPlayheadFrame}
          />

          <section className="panel storyboard-panel">
            <div className="panel__heading panel__heading--compact">
              <div>
                <p className="panel__eyebrow">Timeline</p>
                <h2>Storyboard</h2>
              </div>
              <span className="count-pill">
                <LayersIcon className="icon icon--sm" />
                {scenes ? scenes.scenes.length : project.sceneCount}{' '}
                {(scenes ? scenes.scenes.length : project.sceneCount) === 1
                  ? 'scene'
                  : 'scenes'}
              </span>
            </div>

            {scenes ? (
              <>
                <div className="timeline-strip" aria-hidden="true">
                  {scenes.scenes.map((scene, index) => (
                    <span
                      key={scene.id}
                      className={`timeline-segment timeline-segment--${
                        index % 4
                      }`}
                      style={{flexGrow: Math.max(scene.durationInFrames, 1)}}
                      title={scene.title}
                    />
                  ))}
                </div>
                <ol className="scene-list">
                  {scenes.scenes.map((scene, index) => (
                    <li className="scene-row" key={scene.id}>
                      <span className="scene-row__index mono">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <div className="scene-row__body">
                        <div className="scene-row__top">
                          <h3 className="scene-row__title">{scene.title}</h3>
                          <span className="scene-row__time mono">
                            {formatSceneRange(
                              scene.startFrame,
                              scene.durationInFrames,
                              scenes.fps,
                            )}
                          </span>
                        </div>
                        <div className="scene-row__meta">
                          <span className="chip">{scene.component}</span>
                          <span className="chip">{scene.slot}</span>
                          <span className="scene-row__frames">
                            {scene.durationInFrames} frames ·{' '}
                            {formatTimecode(scene.durationInFrames / scenes.fps)}{' '}
                            long
                          </span>
                        </div>
                        {scene.notes ? (
                          <p className="scene-row__notes">{scene.notes}</p>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <div className="empty-state empty-state--small">
                <AlertIcon className="empty-state__icon" />
                <h3>Storyboard metadata unavailable</h3>
                <p>
                  The project is valid, but its resolved scene plan could not be
                  loaded.
                </p>
              </div>
            )}
          </section>
        </div>

        <aside className="workspace-aside">
          <section className="panel details-panel">
            <div className="panel__heading panel__heading--compact">
              <div>
                <p className="panel__eyebrow">Metadata</p>
                <h2>Project details</h2>
              </div>
            </div>
            <dl className="details-list">
              <div>
                <dt>Template</dt>
                <dd>{project.template}</dd>
              </div>
              <div>
                <dt>Style</dt>
                <dd>{project.style}</dd>
              </div>
              <div>
                <dt>Plan source</dt>
                <dd>{formatPlanKind(project.planKind)}</dd>
              </div>
              <div>
                <dt>Resolution</dt>
                <dd>{formatResolution(project.width, project.height)}</dd>
              </div>
              <div>
                <dt>Aspect ratio</dt>
                <dd>{project.aspectRatio}</dd>
              </div>
              <div>
                <dt>Frame rate</dt>
                <dd>{project.fps} fps</dd>
              </div>
              <div>
                <dt>Duration</dt>
                <dd>{formatDurationSeconds(project.durationSeconds)}</dd>
              </div>
              <div>
                <dt>Frames</dt>
                <dd>{project.durationInFrames}</dd>
              </div>
              <div>
                <dt>Scenes</dt>
                <dd>{project.sceneCount}</dd>
              </div>
              <div>
                <dt>Composition ID</dt>
                <dd className="mono">{project.compositionId}</dd>
              </div>
            </dl>
          </section>

          <section
            className={`panel validation-panel ${
              validation.valid
                ? 'validation-panel--valid'
                : 'validation-panel--invalid'
            }`}
          >
            <div className="panel__heading panel__heading--compact">
              <div>
                <p className="panel__eyebrow">Health</p>
                <h2>Validation</h2>
              </div>
              <span
                className={`badge ${
                  validation.valid ? 'badge--valid' : 'badge--invalid'
                }`}
              >
                {validation.valid ? (
                  <CheckIcon className="icon icon--xs" />
                ) : (
                  <AlertIcon className="icon icon--xs" />
                )}
                {validation.valid ? 'Passed' : 'Failed'}
              </span>
            </div>
            {validation.valid ? (
              <p className="validation-copy">
                <ShieldIcon className="icon icon--sm" />
                Manifest, plan schema, scene references, and timeline timing all
                passed validation.
              </p>
            ) : (
              <ul className="error-list error-list--panel">
                {validation.errors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
            <p className="panel__note">
              Validation runs against the canonical project files on disk.
              Studio document saves write only the optional sidecar.
            </p>
          </section>
        </aside>
      </div>

      <footer className="page-footer">
        <span className="mono">
          {project.sceneCount} scenes · {project.durationInFrames} frames ·{' '}
          {formatResolution(project.width, project.height)}
        </span>
      </footer>
    </div>
  );
};
