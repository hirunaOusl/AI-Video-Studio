import type {FC, ReactNode} from 'react';
import {AbsoluteFill, useCurrentFrame, useVideoConfig} from 'remotion';
import {getSceneOpacity, scaleFramesForFps} from '../../lib/animation';
import {useStudioTheme} from '../../lib/theme';

export type SceneTransitionProps = {
  children: ReactNode;
  durationInFrames: number;
};

/**
 * Remotion-native scene transition: fades the scene in from the composition
 * background and back out before its Sequence ends.
 */
export const SceneTransition: FC<SceneTransitionProps> = ({
  children,
  durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const theme = useStudioTheme();

  const baseFadeFrames = scaleFramesForFps(theme.motion.fast, fps);
  const fadeFrames = Math.min(baseFadeFrames, Math.floor(durationInFrames / 2));

  const opacity = getSceneOpacity({
    frame,
    durationInFrames,
    fadeInFrames: fadeFrames,
    fadeOutFrames: fadeFrames,
  });

  return <AbsoluteFill style={{opacity}}>{children}</AbsoluteFill>;
};
