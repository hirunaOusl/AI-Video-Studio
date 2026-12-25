import {Easing, interpolate} from 'remotion';

/** Token motion values are authored for 30 fps; scale them to the active fps. */
export const scaleFramesForFps = (framesAt30Fps: number, fps: number): number => {
  return Math.max(1, Math.round((framesAt30Fps * fps) / 30));
};

export type EaseOutBezier = readonly [number, number, number, number];

export const easeOutFromBezier = (bezier: EaseOutBezier) => {
  return Easing.bezier(bezier[0], bezier[1], bezier[2], bezier[3]);
};

export type RevealProgressOptions = {
  frame: number;
  delayInFrames: number;
  durationInFrames: number;
  easing: (input: number) => number;
};

/** 0 -> 1 reveal progress that starts after `delayInFrames` and clamps at both ends. */
export const getRevealProgress = ({
  frame,
  delayInFrames,
  durationInFrames,
  easing,
}: RevealProgressOptions): number => {
  return interpolate(
    frame,
    [delayInFrames, delayInFrames + durationInFrames],
    [0, 1],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
      easing,
    },
  );
};

export type SceneOpacityOptions = {
  frame: number;
  durationInFrames: number;
  fadeInFrames: number;
  fadeOutFrames: number;
};

/** Fade-in at the start of a scene and fade-out at the end, clamped to [0, 1]. */
export const getSceneOpacity = ({
  frame,
  durationInFrames,
  fadeInFrames,
  fadeOutFrames,
}: SceneOpacityOptions): number => {
  const fadeIn =
    fadeInFrames > 0
      ? interpolate(frame, [0, fadeInFrames], [0, 1], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 1;

  const fadeOutEnd = Math.max(1, durationInFrames - 1);
  const fadeOutStart = Math.max(0, durationInFrames - fadeOutFrames);
  const fadeOut =
    fadeOutFrames > 0
      ? interpolate(frame, [fadeOutStart, fadeOutEnd], [1, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 1;

  return Math.min(fadeIn, fadeOut);
};
