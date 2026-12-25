import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';

export type AccentRuleProps = {
  /** Width at the 1920x1080 reference size. */
  width?: number;
  /** Thickness at the 1920x1080 reference size. */
  height?: number;
  /** 0 -> 1 draw progress; defaults to fully drawn. */
  progress?: number;
};

/** The single gold accent rule used across cinematic-dark scenes. */
export const AccentRule: FC<AccentRuleProps> = ({
  width = 96,
  height = 4,
  progress = 1,
}) => {
  const theme = useStudioTheme();
  const {width: frameWidth, height: frameHeight} = useVideoConfig();
  const scale = getLayoutScale(frameWidth, frameHeight);
  const clampedProgress = Math.min(1, Math.max(0, progress));

  return (
    <div
      style={{
        width: width * scale,
        height: Math.max(2, height * scale),
        backgroundColor: theme.colors.accent,
        transform: `scaleX(${clampedProgress})`,
        transformOrigin: 'left center',
      }}
    />
  );
};
