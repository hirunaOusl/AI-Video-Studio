import {Player, type PlayerRef} from '@remotion/player';
import {Component, useEffect, useRef, type ReactNode} from 'react';
import {ProjectComposition} from '../../../src/compositions/ProjectComposition';
import {StudioComposition} from '../../../src/compositions/StudioComposition';
import {isProjectSlug} from '../../../src/registry/projects';
import {getStudioDocumentSaveFingerprint} from '../studio-autosave';
import type {StudioProjectSummary} from '../../shared/api';
import type {StudioDocumentContent} from '../../shared/studio-document';
import {resolveStudioPreview} from '../../shared/studio-preview';
import {AlertIcon, FilmIcon} from './Icons';

type PreviewErrorBoundaryProps = {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
  readonly resetKey: string;
};

class PreviewErrorBoundary extends Component<
  PreviewErrorBoundaryProps,
  {readonly failed: boolean}
> {
  constructor(props: PreviewErrorBoundaryProps) {
    super(props);
    this.state = {failed: false};
  }

  static getDerivedStateFromError(): {readonly failed: boolean} {
    return {failed: true};
  }

  override componentDidUpdate(previousProps: PreviewErrorBoundaryProps): void {
    if (
      previousProps.resetKey !== this.props.resetKey &&
      this.state.failed
    ) {
      this.setState({failed: false});
    }
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

const PreviewNotice = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) => (
  <div className="preview-notice">
    <AlertIcon className="icon icon--warn" />
    <div>
      <strong>{title}</strong>
      <p>{children}</p>
    </div>
  </div>
);

export const ProjectPreview = ({
  project,
  studioDocument = null,
  playheadFrame = 0,
}: {
  readonly project: StudioProjectSummary;
  readonly studioDocument?: StudioDocumentContent | null;
  readonly playheadFrame?: number;
}) => {
  const playerRef = useRef<PlayerRef>(null);
  const registered = isProjectSlug(project.slug);
  const useStudioDocument =
    studioDocument !== null && studioDocument.projectSlug === project.slug;
  const studioPreview =
    useStudioDocument && studioDocument !== null
      ? resolveStudioPreview(studioDocument)
      : null;
  const previewDuration =
    studioPreview === null
      ? project.durationInFrames
      : studioPreview.durationInFrames;
  const previewKey =
    useStudioDocument && studioDocument !== null
      ? `${project.slug}:studio:${getStudioDocumentSaveFingerprint(studioDocument)}`
      : `${project.slug}:canonical`;

  useEffect(() => {
    if (!registered || !project.previewAvailable) {
      return;
    }
    const player = playerRef.current;
    if (player === null) {
      return;
    }
    const frame = Math.max(
      0,
      Math.min(previewDuration - 1, Math.round(playheadFrame)),
    );
    player.seekTo(frame);
  }, [
    playheadFrame,
    previewDuration,
    previewKey,
    project.previewAvailable,
    registered,
  ]);

  if (!project.previewAvailable) {
    return (
      <PreviewNotice title="Preview unavailable">
        The generated runtime registry is out of date for this project. Run{' '}
        <code>npm run sync</code> and restart the Studio server to enable the
        embedded Remotion preview.
      </PreviewNotice>
    );
  }

  if (!registered) {
    return (
      <PreviewNotice title="Preview unavailable">
        This project is not present in the generated runtime registry. Run{' '}
        <code>npm run sync</code> and restart the Studio server to load its
        composition components.
      </PreviewNotice>
    );
  }

  const fallback = (
    <PreviewNotice title="Preview could not be rendered">
      The embedded Remotion Player hit an unexpected error while rendering
      this composition. Project files were not changed.
    </PreviewNotice>
  );

  return (
    <div className="preview-stage">
      <div className="preview-stage__chrome">
        <span className="preview-stage__label">
          <FilmIcon className="icon icon--sm" />
          {useStudioDocument ? 'Studio document preview' : 'Canonical preview'}
        </span>
        <span className="preview-stage__meta mono">
          {project.compositionId} · {project.width}×{project.height} ·{' '}
          {project.fps}fps
        </span>
      </div>
      <div className="preview-stage__viewport">
        <PreviewErrorBoundary key={project.slug} resetKey={previewKey} fallback={fallback}>
          {useStudioDocument && studioDocument !== null ? (
            <Player
              key={previewKey}
              ref={playerRef}
              component={StudioComposition}
              inputProps={{projectSlug: project.slug, studioDocument}}
              durationInFrames={previewDuration}
              compositionWidth={project.width}
              compositionHeight={project.height}
              fps={project.fps}
              controls
              loop
              acknowledgeRemotionLicense
              style={{width: '100%'}}
            />
          ) : (
            <Player
              key={previewKey}
              ref={playerRef}
              component={ProjectComposition}
              inputProps={{projectSlug: project.slug}}
              durationInFrames={previewDuration}
              compositionWidth={project.width}
              compositionHeight={project.height}
              fps={project.fps}
              controls
              loop
              acknowledgeRemotionLicense
              style={{width: '100%'}}
            />
          )}
        </PreviewErrorBoundary>
      </div>
    </div>
  );
};
