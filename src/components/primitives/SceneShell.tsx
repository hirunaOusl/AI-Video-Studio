import type {FC, ReactNode} from 'react';
import {AbsoluteFill, useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';

export type SceneShellProps = {
  children: ReactNode;
  /** Vertical placement of the scene content inside the safe area. */
  align?: 'center' | 'flex-start';
};

/**
 * Shared frame for every scene: cinematic-dark background, safe-area padding,
 * and a restrained mono footer. All values come from style tokens.
 */
export const SceneShell: FC<SceneShellProps> = ({children, align = 'center'}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const paddingX = theme.safeArea.x * scale;
  const paddingY = theme.safeArea.y * scale;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: theme.colors.background,
        color: theme.colors.text,
        fontFamily: theme.fonts.body,
        overflow: 'hidden',
      }}
    >
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at 16% 10%, ${theme.colors.accentSoft}, transparent 44%), linear-gradient(155deg, ${theme.colors.background} 0%, ${theme.colors.surface} 100%)`,
        }}
      />

      <div
        style={{
          position: 'relative',
          zIndex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: align,
          height: '100%',
          padding: `${paddingY}px ${paddingX}px`,
          boxSizing: 'border-box',
        }}
      >
        {children}
      </div>

      <div
        style={{
          position: 'absolute',
          zIndex: 1,
          left: paddingX,
          right: paddingX,
          bottom: paddingY,
          display: 'flex',
          justifyContent: 'space-between',
          ...theme.typography.caption,
          fontFamily: theme.fonts.mono,
          fontSize: theme.typography.caption.fontSize * scale,
          letterSpacing: theme.typography.caption.letterSpacing,
          color: theme.colors.textMuted,
          textTransform: 'uppercase',
        }}
      >
        <span>AI Video Studio</span>
        <span>{theme.name}</span>
      </div>
    </AbsoluteFill>
  );
};
