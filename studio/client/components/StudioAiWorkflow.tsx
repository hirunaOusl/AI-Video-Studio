import {useState} from 'react';
import type {StudioAiDraftSummary} from '../../shared/api';
import {
  applyAiDraft,
  approveAiDraft,
  generateAiDraft,
  inspectAiDraft,
} from '../api';
import {AlertIcon, CheckIcon, SparkIcon} from './Icons';

const joinErrors = (errors: readonly string[]): string => {
  return errors.length > 0 ? errors.join(' ') : 'AI draft operation failed safely.';
};

export const StudioAiWorkflow = ({
  onApplied,
}: {
  readonly onApplied: () => void;
}) => {
  const [slug, setSlug] = useState('ai-video-draft');
  const [title, setTitle] = useState('New AI Video');
  const [brief, setBrief] = useState('');
  const [template, setTemplate] = useState('explainer');
  const [style, setStyle] = useState('cinematic-dark');
  const [summary, setSummary] = useState<StudioAiDraftSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);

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
          : 'AI draft operation failed safely.',
      );
    } finally {
      setBusy(null);
    }
  };

  const handleGenerate = (): Promise<void> => {
    return run('generate', async () => {
      const response = await generateAiDraft({
        slug: slug.trim(),
        title: title.trim(),
        brief,
        template,
        style,
      });
      if (!response.valid) {
        setSummary(null);
        setApproved(false);
        setError(joinErrors(response.errors));
        return;
      }
      setSummary(response.summary);
      setApproved(false);
      setMessage(
        `Draft saved at ${response.relativeDirectory} (id ${response.draftId.slice(0, 12)}…). Review every scene before approving.`,
      );
    });
  };

  const handleInspect = (): Promise<void> => {
    return run('inspect', async () => {
      const response = await inspectAiDraft(slug.trim());
      if (!response.valid) {
        setSummary(null);
        setError(joinErrors(response.errors));
        return;
      }
      setSummary(response.summary);
      setApproved(false);
      setMessage('Draft inspection passed and hashes were verified.');
    });
  };

  const handleApprove = (): Promise<void> => {
    return run('approve', async () => {
      if (summary === null) {
        setError('Inspect or generate a draft before approving.');
        return;
      }
      const response = await approveAiDraft(summary.slug, summary.draftId);
      if (!response.valid) {
        setError(joinErrors(response.errors));
        return;
      }
      setApproved(true);
      setMessage(
        `Draft explicitly approved (${response.approvalRelativePath}). Apply is still a separate explicit step.`,
      );
    });
  };

  const handleApply = (check: boolean): Promise<void> => {
    return run(check ? 'check' : 'apply', async () => {
      if (summary === null) {
        setError('Inspect or generate a draft before applying.');
        return;
      }
      const response = await applyAiDraft(summary.slug, {
        draftId: summary.draftId,
        check,
      });
      if (!response.valid) {
        setError(
          `${joinErrors(response.errors)}${response.recoveryRequired ? ' Manual recovery may be required.' : ''}`,
        );
        return;
      }
      if (response.applied) {
        setMessage(
          `Draft applied to ${response.targetRelativePath}. Generated registry updated at ${response.registryRelativePath}. Reload the Studio page to work with the new project.`,
        );
        setApproved(false);
        onApplied();
      } else {
        setMessage(
          `Apply check passed for ${response.targetRelativePath}; no files were changed.`,
        );
      }
    });
  };

  return (
    <section className="section">
      <div className="section__header">
        <div>
          <p className="section__eyebrow">AI production</p>
          <h2 className="section__title">Brief to validated draft</h2>
        </div>
        <span className="count-pill">
          <SparkIcon className="icon icon--sm" />
          Draft-first workflow
        </span>
      </div>
      <div className="ai-workflow">
        <p className="panel__note">
          AI runs server-side through the configured provider. Output is always
          saved as a validated draft first and never changes projects until
          explicit approval and apply. Only validated reusable-scene scripts are
          generated; no TSX code is generated or executed.
        </p>
        <div className="editor-form-grid">
          <div className="editor-field">
            <label htmlFor="ai-draft-slug">New project slug</label>
            <input
              id="ai-draft-slug"
              className="editor-input"
              type="text"
              value={slug}
              disabled={busy !== null}
              onChange={(event) => setSlug(event.target.value)}
            />
          </div>
          <div className="editor-field">
            <label htmlFor="ai-draft-title">Project title</label>
            <input
              id="ai-draft-title"
              className="editor-input"
              type="text"
              value={title}
              disabled={busy !== null}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <div className="editor-field">
            <label htmlFor="ai-draft-template">Template</label>
            <select
              id="ai-draft-template"
              className="editor-input"
              value={template}
              disabled={busy !== null}
              onChange={(event) => setTemplate(event.target.value)}
            >
              <option value="explainer">explainer</option>
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="ai-draft-style">Style</label>
            <select
              id="ai-draft-style"
              className="editor-input"
              value={style}
              disabled={busy !== null}
              onChange={(event) => setStyle(event.target.value)}
            >
              <option value="cinematic-dark">cinematic-dark</option>
            </select>
          </div>
          <div className="editor-field editor-field--wide">
            <label htmlFor="ai-draft-brief">Brief</label>
            <textarea
              id="ai-draft-brief"
              className="editor-textarea"
              rows={5}
              value={brief}
              disabled={busy !== null}
              placeholder="What should this video explain, and for whom?"
              onChange={(event) => setBrief(event.target.value)}
            />
          </div>
        </div>

        <div className="badge-row">
          <button
            type="button"
            className="button"
            disabled={busy !== null || brief.trim().length === 0}
            onClick={() => void handleGenerate()}
          >
            {busy === 'generate'
              ? 'Generating draft…'
              : 'Generate validated draft'}
          </button>
          <button
            type="button"
            className="button button--ghost"
            disabled={busy !== null || slug.trim().length === 0}
            onClick={() => void handleInspect()}
          >
            {busy === 'inspect' ? 'Inspecting…' : 'Inspect draft by slug'}
          </button>
        </div>

        {error !== null ? (
          <div className="editor-banner editor-banner--error" role="alert">
            <AlertIcon className="icon icon--sm" />
            <div>
              <span>{error}</span>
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

        {summary !== null ? (
          <div className="ai-workflow__draft">
            <div className="badge-row">
              <span className="chip">{summary.template}</span>
              <span className="chip">{summary.style}</span>
              <span className="chip">{summary.compositionId}</span>
              <span className="mono">
                {summary.sceneCount} scenes · {summary.durationInFrames} frames
                · {summary.width}×{summary.height} @ {summary.fps}fps
              </span>
              {approved ? (
                <span className="badge badge--valid">
                  <CheckIcon className="icon icon--xs" />
                  Approved
                </span>
              ) : (
                <span className="badge badge--accent">Draft only</span>
              )}
            </div>
            <p className="editor-field__hint">
              Draft id <code>{summary.draftId}</code> ·{' '}
              <code>{summary.relativeDirectory}</code>
            </p>
            <ol className="scene-list">
              {summary.scenes.map((scene, index) => (
                <li className="scene-row" key={scene.id}>
                  <span className="scene-row__index mono">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <div className="scene-row__body">
                    <div className="scene-row__top">
                      <h3 className="scene-row__title">{scene.title}</h3>
                      <span className="scene-row__time mono">
                        {scene.durationInFrames} frames
                      </span>
                    </div>
                    <div className="scene-row__meta">
                      <span className="chip">{scene.component}</span>
                      <span className="chip">{scene.slot}</span>
                      <span className="scene-row__frames mono">{scene.id}</span>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            <div className="badge-row">
              <button
                type="button"
                className="button"
                disabled={busy !== null}
                onClick={() => void handleApprove()}
              >
                {busy === 'approve' ? 'Approving…' : 'Approve draft'}
              </button>
              <button
                type="button"
                className="button button--ghost"
                disabled={busy !== null}
                onClick={() => void handleApply(true)}
              >
                {busy === 'check' ? 'Checking…' : 'Check apply'}
              </button>
              <button
                type="button"
                className="button button--ghost"
                disabled={busy !== null}
                onClick={() => void handleApply(false)}
              >
                {busy === 'apply' ? 'Applying…' : 'Apply approved draft'}
              </button>
            </div>
            <p className="editor-field__hint">
              Apply creates the project only after approval. The existing
              generate-draft, inspect-draft, approve-draft, and apply-draft CLIs
              remain unchanged.
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
};
