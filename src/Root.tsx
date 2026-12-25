import type {FC} from 'react';
import {Composition} from 'remotion';
import {ProjectComposition} from './compositions/ProjectComposition';

/**
 * Registers Remotion compositions.
 * Phase 1A only exposes the foundation status card; project compositions are
 * added once the project registry and demo video exist.
 */
export const RemotionRoot: FC = () => {
  return (
    <Composition
      id="StudioFoundation"
      component={ProjectComposition}
      durationInFrames={120}
      fps={30}
      width={1920}
      height={1080}
      defaultProps={{
        eyebrow: 'AI Video Studio',
        title: 'Phase 1A — Project Foundation',
        subtitle:
          'Remotion, React, and TypeScript are ready. No video projects, pipeline scripts, or rendered templates exist yet.',
      }}
    />
  );
};
