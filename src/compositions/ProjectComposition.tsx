import type {FC} from 'react';
import {AbsoluteFill, Sequence} from 'remotion';
import {SceneTransition} from '../components/motion/SceneTransition';
import {ThemeContext, resolveTheme} from '../lib/theme';
import {getProjectEntry} from '../registry/projects';

export type ProjectCompositionProps = {
  projectSlug: string;
};

/**
 * Plays a registered project's resolved scenes in order.
 * Each scene runs inside its own Remotion <Sequence>, with a fade transition
 * provided by the motion/SceneTransition component.
 */
export const ProjectComposition: FC<ProjectCompositionProps> = ({projectSlug}) => {
  const project = getProjectEntry(projectSlug);
  const {manifest, resolvedPlan, components} = project;
  const theme = resolveTheme(manifest.style);

  return (
    <ThemeContext.Provider value={theme}>
      <AbsoluteFill style={{backgroundColor: theme.colors.background}}>
        {resolvedPlan.scenes.map((scene, index) => {
          const SceneComponent = components[scene.component];

          if (!SceneComponent) {
            throw new Error(
              `Project "${projectSlug}" has no scene component registered for "${scene.component}".`,
            );
          }

          return (
            <Sequence
              key={scene.id}
              from={scene.startFrame}
              durationInFrames={scene.durationInFrames}
              name={`${String(index + 1).padStart(2, '0')} · ${scene.title}`}
            >
              <SceneTransition durationInFrames={scene.durationInFrames}>
                <SceneComponent {...scene.props} />
              </SceneTransition>
            </Sequence>
          );
        })}
      </AbsoluteFill>
    </ThemeContext.Provider>
  );
};
