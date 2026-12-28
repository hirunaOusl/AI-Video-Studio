import {Player} from '@remotion/player';
import {Component, type ReactNode} from 'react';
import {ProjectComposition} from '../../../src/compositions/ProjectComposition';
import {isProjectSlug} from '../../../src/registry/projects';
import type {StudioProjectSummary} from '../../shared/api';
import {AlertIcon, FilmIcon} from './Icons';

type PreviewErrorBoundaryProps = {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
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
}: {
  readonly project: StudioProjectSummary;
}) => {
  const registered = isProjectSlug(project.slug);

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
          Remotion Player
        </span>
        <span className="preview-stage__meta mono">
          {project.compositionId} · {project.width}×{project.height} ·{' '}
          {project.fps}fps
        </span>
      </div>
      <div className="preview-stage__viewport">
        <PreviewErrorBoundary key={project.slug} fallback={fallback}>
          <Player
            component={ProjectComposition}
            inputProps={{projectSlug: project.slug}}
            durationInFrames={project.durationInFrames}
            compositionWidth={project.width}
            compositionHeight={project.height}
            fps={project.fps}
            controls
            loop
            acknowledgeRemotionLicense
            style={{width: '100%'}}
          />
        </PreviewErrorBoundary>
      </div>
    </div>
  );
};
