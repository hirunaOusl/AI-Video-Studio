import type {FC} from 'react';
import {Composition} from 'remotion';
import {ProjectComposition} from './compositions/ProjectComposition';
import {StudioComposition} from './compositions/StudioComposition';
import {projectRegistry} from './registry/projects';
import type {StudioDocumentContent} from '../studio/shared/studio-document';
import {
  calculateStudioRenderMetadata,
  STUDIO_RENDER_COMPOSITION_ID,
  type StudioRenderProps,
} from '../studio/shared/studio-render';

const DEFAULT_STUDIO_DOCUMENT: StudioDocumentContent = {
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: 'demo-explainer',
  durationInFrames: 90,
  scenes: [
    {
      id: 'studio-default',
      component: 'title',
      slot: 'hook',
      title: 'Studio document',
      durationInFrames: 90,
      props: {
        eyebrow: 'STUDIO',
        title: 'Studio document render',
        subtitle: 'Render props configure the live Studio document.',
      },
    },
  ],
  tracks: [
    {
      id: 'track_video',
      kind: 'video',
      name: 'Main video',
      order: 0,
      locked: false,
      hidden: false,
      muted: false,
    },
  ],
  clips: [
    {
      id: 'clip_default',
      trackId: 'track_video',
      kind: 'scene',
      refId: 'studio-default',
      startFrame: 0,
      durationInFrames: 90,
      sourceStartFrame: 0,
    },
  ],
  overlays: [],
  transitions: [],
  audio: [],
};

const DEFAULT_STUDIO_RENDER_PROPS: StudioRenderProps = {
  projectSlug: 'demo-explainer',
  studioDocument: DEFAULT_STUDIO_DOCUMENT,
  width: 1920,
  height: 1080,
  fps: 30,
};

/**
 * Registers Remotion compositions dynamically from the static project
 * registry. Each composition duration comes from the resolved project plan.
 */
export const RemotionRoot: FC = () => {
  return (
    <>
      {Object.entries(projectRegistry).map(([slug, project]) => {
        const {manifest} = project;

        return (
          <Composition
            key={slug}
            id={manifest.compositionId}
            component={ProjectComposition}
            durationInFrames={project.resolvedPlan.totalDurationInFrames}
            fps={manifest.fps}
            width={manifest.width}
            height={manifest.height}
            defaultProps={{projectSlug: manifest.slug}}
          />
        );
      })}
      <Composition
        key={STUDIO_RENDER_COMPOSITION_ID}
        id={STUDIO_RENDER_COMPOSITION_ID}
        component={StudioComposition}
        durationInFrames={DEFAULT_STUDIO_RENDER_PROPS.studioDocument.durationInFrames}
        fps={DEFAULT_STUDIO_RENDER_PROPS.fps}
        width={DEFAULT_STUDIO_RENDER_PROPS.width}
        height={DEFAULT_STUDIO_RENDER_PROPS.height}
        defaultProps={DEFAULT_STUDIO_RENDER_PROPS}
        calculateMetadata={({props}) => calculateStudioRenderMetadata(props)}
      />
    </>
  );
};
