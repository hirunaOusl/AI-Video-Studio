import type {FC} from 'react';
import {
  AbsoluteFill,
  Easing,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {cinematicDark} from '../../styles/cinematic-dark/tokens';

/**
 * Phase 1A foundation composition.
 * It renders a static status card to prove that Remotion, React, TypeScript,
 * and the cinematic-dark tokens are wired together. It is not a video project.
 */
export type ProjectCompositionProps = {
  eyebrow: string;
  title: string;
  subtitle: string;
};

export const ProjectComposition: FC<ProjectCompositionProps> = ({
  eyebrow,
  title,
  subtitle,
}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();

  const {
    colors,
    fonts,
    typography,
    safeArea,
    spacing,
  } = cinematicDark;

  // Scale the 1920x1080 layout proportionally for other frame sizes.
  const layoutScale = Math.min(width / 1920, height / 1080);
  const revealFrames = Math.max(1, Math.round(fps * 0.8));
  const reveal = interpolate(frame, [0, revealFrames], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.bezier(...cinematicDark.motion.easeOut),
  });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: colors.background,
        color: colors.text,
        fontFamily: fonts.body,
      }}
    >
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at 18% 12%, ${colors.accentSoft}, transparent 46%), linear-gradient(155deg, ${colors.background} 0%, ${colors.surface} 100%)`,
        }}
      />

      <div
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          height: '100%',
          padding: `${safeArea.y * layoutScale}px ${safeArea.x * layoutScale}px`,
        }}
      >
        <div
          style={{
            opacity: reveal,
            transform: `translateY(${(1 - reveal) * 28 * layoutScale}px)`,
          }}
        >
          <div
            style={{
              ...typography.label,
              fontFamily: fonts.mono,
              fontSize: typography.label.fontSize * layoutScale,
              color: colors.accent,
              marginBottom: spacing.lg * layoutScale,
              textTransform: 'uppercase',
            }}
          >
            {eyebrow}
          </div>

          <h1
            style={{
              ...typography.hero,
              fontSize: typography.hero.fontSize * layoutScale,
              margin: 0,
              maxWidth: 1580 * layoutScale,
            }}
          >
            {title}
          </h1>

          <p
            style={{
              ...typography.body,
              fontSize: typography.body.fontSize * layoutScale,
              color: colors.textMuted,
              margin: `${spacing.lg * layoutScale}px 0 0`,
              maxWidth: 1180 * layoutScale,
            }}
          >
            {subtitle}
          </p>

          <div
            style={{
              marginTop: spacing.xl * layoutScale,
              width: 96 * layoutScale,
              height: Math.max(2, 4 * layoutScale),
              backgroundColor: colors.accent,
              transform: `scaleX(${reveal})`,
              transformOrigin: 'left center',
            }}
          />
        </div>
      </div>

      <div
        style={{
          position: 'absolute',
          left: safeArea.x * layoutScale,
          bottom: safeArea.y * layoutScale,
          ...typography.caption,
          fontFamily: fonts.mono,
          fontSize: typography.caption.fontSize * layoutScale,
          color: colors.textMuted,
        }}
      >
        Phase 1A · Studio foundation · No project loaded
      </div>
    </AbsoluteFill>
  );
};
