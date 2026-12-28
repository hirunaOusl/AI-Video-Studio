import {useEffect, useState} from 'react';
import type {
  StudioAiStatus,
  StudioProjectsResponse,
} from '../../shared/api';
import {fetchAiStatus, fetchProjects} from '../api';
import {
  describeAiStatusLabel,
  formatDurationSeconds,
  formatPlanKind,
  formatResolution,
} from '../format';
import {handleAppLink} from '../router';
import {
  AlertIcon,
  ArrowRightIcon,
  CheckIcon,
  FilmIcon,
  LayersIcon,
  ShieldIcon,
  SparkIcon,
} from './Icons';

export const Dashboard = () => {
  const [data, setData] = useState<StudioProjectsResponse | null>(null);
  const [aiStatus, setAiStatus] = useState<StudioAiStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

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

  return (
    <div className="page">
      <section className="hero">
        <div className="hero__copy">
          <p className="eyebrow">
            <span className="eyebrow__dot" />
            Local Studio · Phase 1
          </p>
          <h1 className="hero__title">Your local video workspace</h1>
          <p className="hero__lede">
            Browse validated Remotion projects, inspect storyboards, and
            preview compositions — read-only and entirely on this machine.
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
            <span className="hero-stat__value">Read-only</span>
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
                New or changed projects may not be previewable until you run{' '}
                <code>npm run sync</code> and restart the Studio server.
              </div>
            </div>
          ) : null}

          <section className="section">
            <div className="section__header">
              <div>
                <p className="section__eyebrow">Library</p>
                <h2 className="section__title">Projects</h2>
              </div>
              <span className="count-pill">
                <FilmIcon className="icon icon--sm" />
                {data.projects.length}{' '}
                {data.projects.length === 1 ? 'project' : 'projects'}
              </span>
            </div>

            {data.projects.length === 0 ? (
              <div className="empty-state">
                <LayersIcon className="empty-state__icon" />
                <h3>No valid projects found</h3>
                <p>
                  Add a validated project under <code>projects/</code> and run{' '}
                  <code>npm run sync</code> to see it here.
                </p>
              </div>
            ) : (
              <div className="project-grid">
                {data.projects.map((project) => (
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
                      <span className="badge badge--valid">
                        <CheckIcon className="icon icon--xs" />
                        Valid
                      </span>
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
                      <a
                        className="project-card__open"
                        href={`/projects/${project.slug}`}
                        onClick={(event) =>
                          handleAppLink(event, `/projects/${project.slug}`)
                        }
                      >
                        Open workspace
                        <ArrowRightIcon className="icon icon--sm" />
                      </a>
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
                Configuration-only status. Secret values are never returned and
                no AI requests are made in Phase 1.
              </p>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
};
