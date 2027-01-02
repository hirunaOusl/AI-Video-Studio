import {useEffect, useState} from 'react';
import type {StudioAiStatus} from '../shared/api';
import {isValidStudioSlug} from '../shared/slug';
import {fetchAiStatus} from './api';
import {Dashboard} from './components/Dashboard';
import {AlertIcon, StudioMark} from './components/Icons';
import {ProjectWorkspace} from './components/ProjectWorkspace';
import {describeAiStatusLabel} from './format';
import {handleAppLink, useAppPath} from './router';

const decodeSlug = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

const NotFound = () => {
  useEffect(() => {
    document.title = 'Not found — AI Video Studio';
  }, []);

  return (
    <div className="page">
      <section className="panel panel--error panel--centered">
        <AlertIcon className="icon icon--danger" />
        <div>
          <h2>Page not found</h2>
          <p>That local Studio route does not exist.</p>
        </div>
        <a
          className="button"
          href="/"
          onClick={(event) => handleAppLink(event, '/')}
        >
          Back to dashboard
        </a>
      </section>
    </div>
  );
};

const AppHeader = ({path}: {readonly path: string}) => {
  const [aiStatus, setAiStatus] = useState<StudioAiStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAiStatus()
      .then((status) => {
        if (!cancelled) {
          setAiStatus(status);
        }
      })
      .catch(() => {
        // The dashboard shows detailed AI status errors; the header stays quiet.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isDashboard = path === '/' || path === '';

  return (
    <header className="app-header">
      <div className="app-header__inner">
        <a
          className="brand"
          href="/"
          onClick={(event) => handleAppLink(event, '/')}
          aria-label="AI Video Studio dashboard"
        >
          <span className="brand__mark">
            <StudioMark className="brand__icon" />
          </span>
          <span className="brand__text">
            <strong>AI Video Studio</strong>
            <span>Local Studio</span>
          </span>
        </a>

        <nav className="app-nav" aria-label="Primary">
          <a
            className={`app-nav__link ${
              isDashboard ? 'app-nav__link--active' : ''
            }`}
            href="/"
            aria-current={isDashboard ? 'page' : undefined}
            onClick={(event) => handleAppLink(event, '/')}
          >
            Dashboard
          </a>
        </nav>

        <div className="app-header__status">
          <span className="readonly-pill">
            <span className="readonly-pill__dot" />
            Local only
          </span>
          <span
            className={`ai-pill ${
              aiStatus
                ? aiStatus.available
                  ? 'ai-pill--ready'
                  : 'ai-pill--muted'
                : ''
            }`}
            title={
              aiStatus
                ? aiStatus.message
                : 'Checking local AI provider configuration'
            }
          >
            <span className="ai-pill__dot" />
            {aiStatus ? describeAiStatusLabel(aiStatus.status) : 'AI status'}
          </span>
        </div>
      </div>
    </header>
  );
};

const AppRoute = ({path}: {readonly path: string}) => {
  if (path === '/' || path === '') {
    return <Dashboard />;
  }

  const match = /^\/projects\/([^/]+)\/?$/.exec(path);
  if (match && match[1]) {
    const slug = decodeSlug(match[1]);
    if (slug !== null && isValidStudioSlug(slug)) {
      return <ProjectWorkspace slug={slug} key={slug} />;
    }
  }

  return <NotFound />;
};

export const App = () => {
  const path = useAppPath();

  useEffect(() => {
    window.scrollTo({top: 0, behavior: 'auto'});
  }, [path]);

  return (
    <div className="app-shell">
      <AppHeader path={path} />
      <main className="app-main">
        <AppRoute path={path} />
      </main>
    </div>
  );
};
