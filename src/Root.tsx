import type {FC} from 'react';
import {Composition} from 'remotion';
import {ProjectComposition} from './compositions/ProjectComposition';
import {projectRegistry} from './registry/projects';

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
    </>
  );
};
