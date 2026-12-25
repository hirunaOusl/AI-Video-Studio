import type {FC} from 'react';
import {Composition} from 'remotion';
import {ProjectComposition} from './compositions/ProjectComposition';
import {getProjectDurationInFrames, getProjectEntry} from './registry/projects';

/**
 * Registers Remotion compositions from the project registry.
 * The composition duration is calculated from the scene plan, so it always
 * matches the sum of the scenes.
 */
export const RemotionRoot: FC = () => {
  const project = getProjectEntry('demo-explainer');
  const {manifest} = project;

  return (
    <Composition
      id={manifest.compositionId}
      component={ProjectComposition}
      durationInFrames={getProjectDurationInFrames('demo-explainer')}
      fps={manifest.fps}
      width={manifest.width}
      height={manifest.height}
      defaultProps={{projectSlug: manifest.slug}}
    />
  );
};
