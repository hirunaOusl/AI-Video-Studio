import type {CSSProperties, FC, ReactNode} from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import {
  easeOutFromBezier,
  getRevealProgress,
  scaleFramesForFps,
} from '../../lib/animation';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';

export type RevealProps = {
  children: ReactNode;
  /** Delay before the reveal starts, in frames at the active fps. */
  delay?: number;
  /** Reveal length in frames; defaults to the theme's medium motion token. */
  durationInFrames?: number;
  /** Rise distance at the 1920x1080 reference size. */
  distance?: number;
  style?: CSSProperties;
};

/** Fade-and-rise entrance built on Remotion's frame-driven interpolation. */
export const Reveal: FC<RevealProps> = ({
  children,
  delay = 0,
  durationInFrames,
  distance = 24,
  style,
}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const theme = useStudioTheme();
  const scale = getLayoutScale(width, height);

  const duration =
    durationInFrames ?? scaleFramesForFps(theme.motion.medium, fps);
  const progress = getRevealProgress({
    frame,
    delayInFrames: delay,
    durationInFrames: Math.max(1, duration),
    easing: easeOutFromBezier(theme.motion.easeOut),
  });

  return (
    <div
      style={{
        opacity: progress,
        transform: `translateY(${(1 - progress) * distance * scale}px)`,
        ...style,
      }}
    >
      {children}
    </div>
  );
};
