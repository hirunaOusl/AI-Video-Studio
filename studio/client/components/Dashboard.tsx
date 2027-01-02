import {useEffect, useState} from 'react';
import type {
  StudioAiStatus,
  StudioProjectSummary,
  StudioProjectsResponse,
} from '../../shared/api';
import {
  fetchAiStatus,
  fetchProjects,
  synchronizeProjectRegistry,
} from '../api';
import {
  describeAiStatusLabel,
  formatDurationSeconds,
  formatPlanKind,
  formatResolution,
} from '../format';
import {handleAppLink} from '../router';
import {StudioAiWorkflow} from './StudioAiWorkflow';
import {
  CreateProjectDialog,
  DeleteProjectDialog,
  DuplicateProjectDialog,
  RenameProjectDialog,
} from './ProjectDialogs';
import {
  AlertIcon,
  ArrowRightIcon,
  CheckIcon,
  FilmIcon,
  LayersIcon,
  ShieldIcon,
  SparkIcon,
} from './Icons';

type ProjectSortKey = 'updated-desc' | 'created-desc' | 'title-asc' | 'slug-asc';

type ProjectDialogState =
  | {readonly kind: 'create'}
  | {
      readonly kind: 'rename' | 'duplicate' | 'delete';
      readonly project: StudioProjectSummary;
    }
  | null;

const formatProjectDate = (value: string): string => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) {
    return '—';
  }
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

const suggestCopyValues = (
  project: StudioProjectSummary,
  projects: readonly StudioProjectSummary[],
): {readonly slug: string; readonly title: string} => {
  const slugs = new Set(projects.map((entry) => entry.slug));
  const titles = new Set(
    projects.map((entry) => entry.title.trim().toLowerCase()),
  );
  let slug = `${project.slug}-copy`;
  let suffix = 2;
  while (slugs.has(slug)) {
    slug = `${project.slug}-copy-${suffix}`;
    suffix += 1;
  }
  let title = `${project.title} Copy`;
  suffix = 2;
  while (titles.has(title.trim().toLowerCase())) {
    title = `${project.title} Copy ${suffix}`;
    suffix += 1;
  }
  return {slug, title};
};

export const Dashboard = () => {
  const [data, setData] = useState<StudioProjectsResponse | null>(null);
  const [aiStatus, setAiStatus] = useState<StudioAiStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<ProjectSortKey>('updated-desc');
  const [dialog, setDialog] = useState<ProjectDialogState>(null);
  const [actionMessage, setActionMessage] = useState<{
    readonly kind: 'success' | 'error';
    readonly message: string;
  } | null>(null);
  const [syncingRegistry, setSyncingRegistry] = useState(false);
  const [bundleNeedsReload, setBundleNeedsReload] = useState(false);

  useEffect(() => {
    document.title = 'AI Video Studio — Local Dashboard';
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([fetchProjects(), fetchAiStatus()])
      .then(([projectsResponse, aiResponse]) => {
        if (cancelled) {
          return;
        }
        setData(projectsResponse);
        setAiStatus(aiResponse);
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return;
        }
        setError(
          caught instanceof Error
            ? caught.message
            : 'Could not load the local Studio data.',
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const retry = (): void => {
    setReloadKey((value) => value + 1);
  };

  const refreshProjectList = async (): Promise<boolean> => {
    try {
      const response = await fetchProjects();
      setData(response);
      return true;
    } catch (caught: unknown) {
      setActionMessage({
        kind: 'error',
        message:
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Could not refresh the project list.',
      });
      return false;
    }
  };

  const handleProjectOperationCompleted = (message: string): void => {
    setDialog(null);
    setActionMessage({kind: 'success', message});
    setBundleNeedsReload(true);
    void refreshProjectList();
  };

  const handleSyncRegistry = async (): Promise<void> => {
    if (syncingRegistry) {
      return;
    }
    setSyncingRegistry(true);
    setActionMessage(null);
    try {
      const result = await synchronizeProjectRegistry();
      setBundleNeedsReload(true);
      const refreshed = await refreshProjectList();
      if (refreshed) {
        setActionMessage({
          kind: 'success',
          message: `Project registry synchronized (${result.validProjectCount} valid, ${result.invalidProjectCount} invalid project${result.invalidProjectCount === 1 ? '' : 's'}).`,
        });
      }
    } catch (caught: unknown) {
      setActionMessage({
        kind: 'error',
        message:
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Project registry synchronization failed safely.',
      });
    } finally {
      setSyncingRegistry(false);
    }
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const sortedProjects = [...(data?.projects ?? [])]
    .filter((project) => {
      if (normalizedQuery.length === 0) {
        return true;
      }
      return (
        project.title.toLowerCase().includes(normalizedQuery) ||
        project.slug.toLowerCase().includes(normalizedQuery) ||
        project.template.toLowerCase().includes(normalizedQuery) ||
        project.style.toLowerCase().includes(normalizedQuery)
      );
    })
    .sort((left, right) => {
      if (sortKey === 'title-asc') {
        return left.title.localeCompare(right.title);
      }
      if (sortKey === 'slug-asc') {
        return left.slug.localeCompare(right.slug);
      }
      if (sortKey === 'created-desc') {
        return right.createdAt.localeCompare(left.createdAt);
      }
      return right.updatedAt.localeCompare(left.updatedAt);
    });

  const duplicateSuggestion =
    dialog?.kind === 'duplicate'
      ? suggestCopyValues(dialog.project, data?.projects ?? [])
      : null;

  return (
    <div className="page">
      <section className="hero">
        <div className="hero__copy">
          <p className="eyebrow">
            <span className="eyebrow__dot" />
            Local Studio
          </p>
          <h1 className="hero__title">Your local video workspace</h1>
          <p className="hero__lede">
            Create and manage projects, edit Studio scenes and timelines, render
            local exports, and run draft-first AI production — entirely on this
            machine.
          </p>
        </div>
        <div className="hero__aside">
          <div className="hero-stat">
            <span className="hero-stat__label">Projects</span>
            <span className="hero-stat__value">
              {data ? data.projects.length : '—'}
            </span>
            <span className="hero-stat__hint">validated on disk</span>
          </div>
          <div className="hero-stat">
            <span className="hero-stat__label">Registry</span>
            <span
              className={`hero-stat__value ${
                data && !data.registry.upToDate
                  ? 'hero-stat__value--warn'
                  : ''
              }`}
            >
              {data ? (data.registry.upToDate ? 'Synced' : 'Stale') : '—'}
            </span>
            <span className="hero-stat__hint">generated runtime registry</span>
          </div>
          <div className="hero-stat">
            <span className="hero-stat__label">Access</span>
            <span className="hero-stat__value">Local only</span>
            <span className="hero-stat__hint">127.0.0.1 only</span>
          </div>
        </div>
      </section>

      {loading ? (
        <section className="panel panel--loading" aria-busy="true">
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--line" />
          <div className="project-grid">
            <div className="skeleton skeleton--card" />
            <div className="skeleton skeleton--card" />
          </div>
        </section>
      ) : error ? (
        <section className="panel panel--error" role="alert">
          <AlertIcon className="icon icon--danger" />
          <div>
            <h2>Could not load the dashboard</h2>
            <p>{error}</p>
          </div>
          <button type="button" className="button" onClick={retry}>
            Try again
          </button>
        </section>
      ) : data ? (
        <>
          {!data.registry.upToDate ? (
            <div className="banner banner--warning" role="status">
              <AlertIcon className="icon" />
              <div>
                <strong>The generated project registry is out of date.</strong>{' '}
                Use <strong>Sync registry</strong> below or run{' '}
                <code>npm run sync</code>, then reload the workspace to refresh
                preview components.
              </div>
            </div>
          ) : null}

          {actionMessage !== null ? (
            <div
              className={`banner ${
                actionMessage.kind === 'error'
                  ? 'banner--warning'
                  : 'editor-banner--saved'
              }`}
              role={actionMessage.kind === 'error' ? 'alert' : 'status'}
            >
              {actionMessage.kind === 'error' ? (
                <AlertIcon className="icon" />
              ) : (
                <CheckIcon className="icon" />
              )}
              <div>{actionMessage.message}</div>
            </div>
          ) : null}

          <StudioAiWorkflow onApplied={retry} />

          <section className="section">
            <div className="section__header">
              <div>
                <p className="section__eyebrow">Library</p>
                <h2 className="section__title">Projects</h2>
              </div>
              <div className="badge-row">
                <span className="count-pill">
                  <FilmIcon className="icon icon--sm" />
                  {data.projects.length}{' '}
                  {data.projects.length === 1 ? 'project' : 'projects'}
                </span>
                <button
                  type="button"
                  className="button"
                  onClick={() => setDialog({kind: 'create'})}
                >
                  New Project
                </button>
                <button
                  type="button"
                  className="button button--ghost"
                  disabled={syncingRegistry}
                  onClick={() => void handleSyncRegistry()}
                >
                  {syncingRegistry ? 'Syncing…' : 'Sync registry'}
                </button>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={retry}
                >
                  Refresh
                </button>
              </div>
            </div>

            {data.projects.length > 0 ? (
              <div className="project-toolbar">
                <label className="project-toolbar__field">
                  <span>Search</span>
                  <input
                    className="editor-input"
                    type="search"
                    value={searchQuery}
                    placeholder="Title, slug, template, style…"
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                </label>
                <label className="project-toolbar__field project-toolbar__field--sort">
                  <span>Sort</span>
                  <select
                    className="editor-input"
                    value={sortKey}
                    onChange={(event) =>
                      setSortKey(event.target.value as ProjectSortKey)
                    }
                  >
                    <option value="updated-desc">Recently updated</option>
                    <option value="created-desc">Newest created</option>
                    <option value="title-asc">Title A–Z</option>
                    <option value="slug-asc">Slug A–Z</option>
                  </select>
                </label>
                <span className="project-toolbar__count">
                  Showing {sortedProjects.length} of {data.projects.length}
                </span>
              </div>
            ) : null}

            {bundleNeedsReload ? (
              <p className="editor-field__hint">
                Project changes are saved and the list is refreshed. Opening a
                workspace now performs a full page reload so the regenerated
                preview bundle is loaded.
              </p>
            ) : null}

            {data.projects.length === 0 ? (
              <div className="empty-state">
                <LayersIcon className="empty-state__icon" />
                <h3>No valid projects found</h3>
                <p>
                  Create a new project, import a validated project under{' '}
                  <code>projects/</code>, or use <strong>Sync registry</strong>{' '}
                  to refresh generated runtime entries.
                </p>
                <button
                  type="button"
                  className="button"
                  onClick={() => setDialog({kind: 'create'})}
                >
                  Create your first project
                </button>
              </div>
            ) : sortedProjects.length === 0 ? (
              <div className="empty-state">
                <AlertIcon className="empty-state__icon" />
                <h3>No matching projects</h3>
                <p>
                  No project matches “{searchQuery}”. Clear the search to see
                  all projects.
                </p>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={() => setSearchQuery('')}
                >
                  Clear search
                </button>
              </div>
            ) : (
              <div className="project-grid">
                {sortedProjects.map((project) => (
                  <article className="project-card" key={project.slug}>
                    <div className="project-card__top">
                      <div>
                        <h3 className="project-card__title">
                          {project.title}
                        </h3>
                        <p className="mono project-card__slug">
                          {project.slug}
                        </p>
                      </div>
                      <div className="badge-row">
                        <span className="badge badge--valid">
                          <CheckIcon className="icon icon--xs" />
                          Valid
                        </span>
                        <span className="badge badge--neutral">
                          {project.hasStudioDocument
                            ? 'Studio document'
                            : 'Canonical only'}
                        </span>
                      </div>
                    </div>

                    {project.description ? (
                      <p className="project-card__description">
                        {project.description}
                      </p>
                    ) : (
                      <p className="project-card__description project-card__description--muted">
                        No description provided in project.json.
                      </p>
                    )}

                    <dl className="spec-grid">
                      <div className="spec">
                        <dt>Template</dt>
                        <dd>{project.template}</dd>
                      </div>
                      <div className="spec">
                        <dt>Style</dt>
                        <dd>{project.style}</dd>
                      </div>
                      <div className="spec">
                        <dt>Duration</dt>
                        <dd>{formatDurationSeconds(project.durationSeconds)}</dd>
                      </div>
                      <div className="spec">
                        <dt>Resolution</dt>
                        <dd>
                          {formatResolution(project.width, project.height)}
                        </dd>
                      </div>
                      <div className="spec">
                        <dt>Scenes</dt>
                        <dd>{project.sceneCount}</dd>
                      </div>
                      <div className="spec">
                        <dt>Plan</dt>
                        <dd>{formatPlanKind(project.planKind)}</dd>
                      </div>
                      <div className="spec">
                        <dt>Created</dt>
                        <dd>{formatProjectDate(project.createdAt)}</dd>
                      </div>
                      <div className="spec">
                        <dt>Updated</dt>
                        <dd>{formatProjectDate(project.updatedAt)}</dd>
                      </div>
                    </dl>

                    <div className="project-card__footer">
                      <span
                        className={`mini-status ${
                          project.previewAvailable
                            ? 'mini-status--ok'
                            : 'mini-status--warn'
                        }`}
                      >
                        <span className="mini-status__dot" />
                        {project.previewAvailable
                          ? 'Preview ready'
                          : 'Preview unavailable'}
                      </span>
                      <div className="project-card__actions">
                        <a
                          className="project-card__open"
                          href={`/projects/${project.slug}`}
                          onClick={(event) => {
                            if (bundleNeedsReload) {
                              return;
                            }
                            handleAppLink(event, `/projects/${project.slug}`);
                          }}
                        >
                          Open workspace
                          <ArrowRightIcon className="icon icon--sm" />
                        </a>
                        <button
                          type="button"
                          className="button button--ghost studio-timeline__tiny"
                          onClick={() =>
                            setDialog({kind: 'rename', project})
                          }
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="button button--ghost studio-timeline__tiny"
                          onClick={() =>
                            setDialog({kind: 'duplicate', project})
                          }
                        >
                          Duplicate
                        </button>
                        <button
                          type="button"
                          className="button button--ghost studio-timeline__tiny timeline-danger"
                          onClick={() =>
                            setDialog({kind: 'delete', project})
                          }
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {data.invalidProjects.length > 0 ? (
            <section className="section">
              <div className="section__header">
                <div>
                  <p className="section__eyebrow">Needs attention</p>
                  <h2 className="section__title">Invalid projects</h2>
                </div>
                <span className="count-pill count-pill--danger">
                  <AlertIcon className="icon icon--sm" />
                  {data.invalidProjects.length}{' '}
                  {data.invalidProjects.length === 1
                    ? 'project'
                    : 'projects'}
                </span>
              </div>
              <div className="invalid-grid">
                {data.invalidProjects.map((project) => (
                  <article className="invalid-card" key={project.slug}>
                    <div className="invalid-card__header">
                      <h3 className="mono">{project.slug}</h3>
                      <span className="badge badge--invalid">
                        <AlertIcon className="icon icon--xs" />
                        Invalid
                      </span>
                    </div>
                    <ul className="error-list">
                      {project.errors.map((message) => (
                        <li key={message}>{message}</li>
                      ))}
                    </ul>
                  </article>
                ))}
              </div>
            </section>
          ) : null}

          <section className="section">
            <div className="section__header">
              <div>
                <p className="section__eyebrow">Configuration</p>
                <h2 className="section__title">Local AI provider</h2>
              </div>
            </div>
            <div className="ai-card">
              <div className="ai-card__status">
                <span className="ai-card__icon">
                  <SparkIcon className="icon" />
                </span>
                <div>
                  <h3>{aiStatus ? describeAiStatusLabel(aiStatus.status) : 'Loading'}</h3>
                  <p>
                    {aiStatus
                      ? aiStatus.message
                      : 'Checking read-only AI provider configuration.'}
                  </p>
                </div>
              </div>
              {aiStatus ? (
                <dl className="ai-card__details">
                  <div>
                    <dt>Provider</dt>
                    <dd className="mono">{aiStatus.provider ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>Model</dt>
                    <dd className="mono">{aiStatus.model ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>API key</dt>
                    <dd>
                      {aiStatus.apiKeyPresent
                        ? 'Environment variable is set'
                        : 'Not set'}
                      {aiStatus.apiKeyEnvVar ? (
                        <span className="mono ai-card__env">
                          {' '}
                          ({aiStatus.apiKeyEnvVar})
                        </span>
                      ) : null}
                    </dd>
                  </div>
                </dl>
              ) : null}
              <p className="ai-card__note">
                <ShieldIcon className="icon icon--sm" />
                Configuration-only status. Secret values are never returned or
                exposed to browser code; live AI requests run server-side only
                when you explicitly start a draft workflow.
              </p>
            </div>
          </section>

          {dialog?.kind === 'create' ? (
            <CreateProjectDialog
              onClose={() => setDialog(null)}
              onCompleted={handleProjectOperationCompleted}
            />
          ) : null}
          {dialog?.kind === 'rename' ? (
            <RenameProjectDialog
              project={dialog.project}
              onClose={() => setDialog(null)}
              onCompleted={handleProjectOperationCompleted}
            />
          ) : null}
          {dialog?.kind === 'duplicate' && duplicateSuggestion !== null ? (
            <DuplicateProjectDialog
              project={dialog.project}
              suggestedSlug={duplicateSuggestion.slug}
              suggestedTitle={duplicateSuggestion.title}
              onClose={() => setDialog(null)}
              onCompleted={handleProjectOperationCompleted}
            />
          ) : null}
          {dialog?.kind === 'delete' ? (
            <DeleteProjectDialog
              project={dialog.project}
              onClose={() => setDialog(null)}
              onCompleted={handleProjectOperationCompleted}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
};
