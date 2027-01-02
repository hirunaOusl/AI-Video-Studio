import {useEffect, useState} from 'react';
import type {StudioExportJob} from '../../shared/api';
import type {StudioExportAspectRatio, StudioExportResolution} from '../../shared/studio-render';
import {
  cancelStudioExportJob,
  createStudioExportJob,
  fetchStudioExportJobs,
  getStudioExportDownloadPath,
  retryStudioExportJob,
} from '../api';
import {AlertIcon, CheckIcon, FilmIcon} from './Icons';

const ACTIVE_EXPORT_STATUSES = new Set([
  'queued',
  'rendering',
  'postprocessing',
]);

const statusLabel = (job: StudioExportJob): string => {
  switch (job.status) {
    case 'queued':
      return 'Queued';
    case 'rendering':
      return 'Rendering';
    case 'postprocessing':
      return 'Finalizing';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
  }
};

const statusBadgeClass = (job: StudioExportJob): string => {
  if (job.status === 'completed') {
    return 'badge badge--valid';
  }
  if (job.status === 'failed') {
    return 'badge badge--invalid';
  }
  if (ACTIVE_EXPORT_STATUSES.has(job.status)) {
    return 'badge badge--accent';
  }
  return 'badge badge--neutral';
};

export const StudioExportPanel = ({
  slug,
  exportBlocked,
}: {
  readonly slug: string;
  readonly exportBlocked: boolean;
}) => {
  const [resolution, setResolution] =
    useState<StudioExportResolution>('1080p');
  const [aspectRatio, setAspectRatio] =
    useState<StudioExportAspectRatio>('16:9');
  const [fps, setFps] = useState(30);
  const [jobs, setJobs] = useState<readonly StudioExportJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refreshJobs = async (): Promise<void> => {
    try {
      const response = await fetchStudioExportJobs(slug);
      setJobs(response.jobs);
      setError(null);
    } catch (caught: unknown) {
      setError(
        caught instanceof Error && caught.message.trim().length > 0
          ? caught.message
          : 'Could not load export history.',
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setJobs([]);
    setLoading(true);
    setError(null);
    setMessage(null);
    let cancelled = false;
    fetchStudioExportJobs(slug)
      .then((response) => {
        if (!cancelled) {
          setJobs(response.jobs);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(
            caught instanceof Error && caught.message.trim().length > 0
              ? caught.message
              : 'Could not load export history.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const hasActiveJob = jobs.some((job) =>
    ACTIVE_EXPORT_STATUSES.has(job.status),
  );

  useEffect(() => {
    if (!hasActiveJob) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshJobs();
    }, 1500);
    return () => {
      window.clearInterval(timer);
    };
  }, [hasActiveJob, slug]);

  const run = async (
    label: string,
    action: () => Promise<void>,
  ): Promise<void> => {
    if (busy !== null) {
      return;
    }
    setBusy(label);
    setError(null);
    setMessage(null);
    try {
      await action();
    } catch (caught: unknown) {
      setError(
        caught instanceof Error && caught.message.trim().length > 0
          ? caught.message
          : 'Export request failed safely.',
      );
    } finally {
      setBusy(null);
    }
  };

  const handleCreate = (): Promise<void> => {
    return run('create', async () => {
      const response = await createStudioExportJob(slug, {
        resolution,
        aspectRatio,
        fps,
      });
      setJobs((current) => [
        response.job,
        ...current.filter((job) => job.id !== response.job.id),
      ]);
      setMessage(
        `Queued ${resolution} ${aspectRatio} @ ${fps}fps export from the saved studio.json snapshot.`,
      );
    });
  };

  const handleCancel = (jobId: string): Promise<void> => {
    return run(`cancel:${jobId}`, async () => {
      const response = await cancelStudioExportJob(slug, jobId);
      setJobs((current) =>
        current.map((job) => (job.id === jobId ? response.job : job)),
      );
      setMessage('Export cancellation requested.');
    });
  };

  const handleRetry = (jobId: string): Promise<void> => {
    return run(`retry:${jobId}`, async () => {
      const response = await retryStudioExportJob(slug, jobId);
      setJobs((current) => [
        response.job,
        ...current.filter((job) => job.id !== response.job.id),
      ]);
      setMessage(
        'Retry queued from the current saved studio.json snapshot with the same export settings.',
      );
    });
  };

  return (
    <div className="studio-export">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Export studio</p>
          <h3>MP4 render jobs</h3>
        </div>
        <div className="badge-row">
          <span className="count-pill">
            <FilmIcon className="icon icon--sm" />
            {jobs.length} {jobs.length === 1 ? 'export' : 'exports'}
          </span>
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={busy !== null || loading}
            onClick={() => void refreshJobs()}
          >
            Refresh history
          </button>
        </div>
      </div>

      <p className="editor-field__hint">
        Exports render directly from the current saved <code>studio.json</code>{' '}
        document through the Remotion renderer and the H.264/FFmpeg
        compatibility pipeline. Jobs run one at a time with bounded concurrency
        and write only under <code>out/</code>.
      </p>

      {exportBlocked ? (
        <div className="editor-banner editor-banner--error" role="alert">
          <AlertIcon className="icon icon--sm" />
          <div>
            <span>
              Save valid Studio document changes before starting an export.
            </span>
          </div>
        </div>
      ) : null}
      {message !== null ? (
        <div className="editor-banner editor-banner--saved" role="status">
          <CheckIcon className="icon icon--sm" />
          <div>
            <span>{message}</span>
          </div>
        </div>
      ) : null}
      {error !== null ? (
        <div className="editor-banner editor-banner--error" role="alert">
          <AlertIcon className="icon icon--sm" />
          <div>
            <span>{error}</span>
          </div>
        </div>
      ) : null}

      <div className="studio-export__config">
        <div className="editor-field">
          <label htmlFor="studio-export-resolution">Resolution</label>
          <select
            id="studio-export-resolution"
            className="editor-input"
            value={resolution}
            disabled={busy !== null || hasActiveJob || exportBlocked}
            onChange={(event) =>
              setResolution(event.target.value as StudioExportResolution)
            }
          >
            <option value="1080p">1080p</option>
            <option value="720p">720p</option>
          </select>
        </div>
        <div className="editor-field">
          <label htmlFor="studio-export-aspect">Aspect ratio</label>
          <select
            id="studio-export-aspect"
            className="editor-input"
            value={aspectRatio}
            disabled={busy !== null || hasActiveJob || exportBlocked}
            onChange={(event) =>
              setAspectRatio(event.target.value as StudioExportAspectRatio)
            }
          >
            <option value="16:9">16:9</option>
            <option value="9:16">9:16</option>
            <option value="1:1">1:1</option>
          </select>
        </div>
        <div className="editor-field">
          <label htmlFor="studio-export-fps">FPS</label>
          <input
            id="studio-export-fps"
            className="editor-input"
            type="number"
            min={1}
            max={60}
            step={1}
            value={fps}
            disabled={busy !== null || hasActiveJob || exportBlocked}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isInteger(value) && value >= 1 && value <= 60) {
                setFps(value);
              }
            }}
          />
        </div>
        <div className="studio-export__config-action">
          <button
            type="button"
            className="button"
            disabled={
              busy !== null ||
              loading ||
              hasActiveJob ||
              exportBlocked ||
              (exportBlocked && hasActiveJob)
            }
            onClick={() => void handleCreate()}
          >
            {busy === 'create'
              ? 'Creating job…'
              : hasActiveJob
                ? 'Export active'
                : 'Start Studio export'}
          </button>
        </div>
      </div>

      {loading ? (
        <p className="editor-field__hint" role="status">
          Loading export history…
        </p>
      ) : null}

      {!loading && jobs.length === 0 ? (
        <p className="editor-field__hint">
          No Studio export jobs yet. Save the Studio document, choose export
          settings, and start an export.
        </p>
      ) : null}

      {jobs.length > 0 ? (
        <ol className="studio-export__jobs">
          {jobs.map((job) => {
            const active = ACTIVE_EXPORT_STATUSES.has(job.status);
            const canRetry =
              job.status === 'failed' || job.status === 'cancelled';
            const canDownload = job.status === 'completed';
            return (
              <li className="studio-export__job" key={job.id}>
                <div className="studio-export__job-top">
                  <div className="badge-row">
                    <span className={statusBadgeClass(job)}>
                      {statusLabel(job)}
                    </span>
                    <span className="chip">{job.resolution}</span>
                    <span className="chip">{job.aspectRatio}</span>
                    <span className="chip">{job.fps}fps</span>
                    <span className="mono">
                      {job.width}×{job.height} · {job.totalFrames} frames
                    </span>
                  </div>
                  <span className="mono studio-export__job-id">{job.id}</span>
                </div>
                <div className="studio-export__progress-row">
                  <progress
                    className="studio-export__progress"
                    max={100}
                    value={job.progressPercent}
                    aria-label={`Export progress for ${job.id}`}
                  />
                  <span className="mono">{job.progressPercent}%</span>
                </div>
                <p className="editor-field__hint">
                  {job.message}
                  {job.error ? ` ${job.error}` : ''}
                </p>
                <div className="studio-export__job-meta mono">
                  <span>
                    studio rev {job.studioRevision} · hash{' '}
                    {job.studioHash.slice(0, 12)}
                  </span>
                  {job.outputSizeBytes !== null ? (
                    <span>
                      {(job.outputSizeBytes / (1024 * 1024)).toFixed(2)} MB
                    </span>
                  ) : null}
                  {job.retryOfJobId ? (
                    <span>retry of {job.retryOfJobId}</span>
                  ) : null}
                </div>
                <div className="badge-row">
                  {active ? (
                    <button
                      type="button"
                      className="button button--ghost timeline-danger"
                      disabled={busy !== null}
                      onClick={() => void handleCancel(job.id)}
                    >
                      {busy === `cancel:${job.id}`
                        ? 'Cancelling…'
                        : 'Cancel export'}
                    </button>
                  ) : null}
                  {canRetry ? (
                    <button
                      type="button"
                      className="button button--ghost"
                      disabled={busy !== null || exportBlocked}
                      onClick={() => void handleRetry(job.id)}
                    >
                      {busy === `retry:${job.id}`
                        ? 'Retrying…'
                        : 'Retry export'}
                    </button>
                  ) : null}
                  {canDownload ? (
                    <a
                      className="button button--ghost"
                      href={getStudioExportDownloadPath(slug, job.id)}
                      download
                    >
                      Download MP4
                    </a>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
};
