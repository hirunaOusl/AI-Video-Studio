import type {FC, ReactNode} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';

export type EyebrowProps = {
  children: ReactNode;
};

/** Small uppercase mono label with a gold dot, the opening beat of a scene. */
export const Eyebrow: FC<EyebrowProps> = ({children}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: theme.spacing.sm * scale,
        ...theme.typography.label,
        fontFamily: theme.fonts.mono,
        fontSize: theme.typography.label.fontSize * scale,
        letterSpacing: theme.typography.label.letterSpacing,
        lineHeight: theme.typography.label.lineHeight,
        color: theme.colors.accent,
        textTransform: 'uppercase',
      }}
    >
      <span
        style={{
          display: 'inline-block',
          width: 8 * scale,
          height: 8 * scale,
          borderRadius: '50%',
          backgroundColor: theme.colors.accent,
          flexShrink: 0,
        }}
      />
      {children}
    </div>
  );
};
