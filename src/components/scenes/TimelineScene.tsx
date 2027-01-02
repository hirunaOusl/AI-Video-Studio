import type {FC} from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {easeOutFromBezier, scaleFramesForFps} from '../../lib/animation';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type TimelineStep = {
  label: string;
  title: string;
  description?: string;
};

export type TimelineSceneProps = {
  eyebrow?: string;
  heading: string;
  steps: TimelineStep[];
  backgroundColor?: string;
};

/**
 * Reusable horizontal timeline. The connecting accent line is drawn with
 * Remotion's frame-driven interpolation, then each step reveals in sequence.
 */
export const TimelineScene: FC<TimelineSceneProps> = ({
  eyebrow,
  heading,
  steps,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const lineStart = scaleFramesForFps(14, fps);
  const lineDuration = scaleFramesForFps(theme.motion.slow, fps);
  const lineProgress = interpolate(
    frame,
    [lineStart, lineStart + lineDuration],
    [0, 1],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
      easing: easeOutFromBezier(theme.motion.easeOut),
    },
  );

  const stepCount = Math.max(steps.length, 1);
  const edgeOffset = `${50 / stepCount}%`;
  const nodeSize = 20 * scale;
  const lineHeight = Math.max(2, 2 * scale);
  const lineTop = (nodeSize - lineHeight) / 2;

  return (
    <SceneShell backgroundColor={backgroundColor}>
      {eyebrow ? (
        <Reveal delay={0}>
          <Eyebrow>{eyebrow}</Eyebrow>
        </Reveal>
      ) : null}

      <Reveal
        delay={eyebrow ? 8 : 0}
        style={{marginTop: eyebrow ? theme.spacing.md * scale : 0}}
      >
        <SceneHeading size="heading" maxWidth={1400}>
          {heading}
        </SceneHeading>
      </Reveal>

      {steps.length > 0 ? (
        <div
          style={{
            position: 'relative',
            display: 'flex',
            width: '100%',
            marginTop: theme.spacing['2xl'] * scale,
          }}
        >
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              top: lineTop,
              left: edgeOffset,
              right: edgeOffset,
              height: lineHeight,
              backgroundColor: theme.colors.border,
            }}
          >
            <div
              style={{
                width: `${Math.min(1, Math.max(0, lineProgress)) * 100}%`,
                height: '100%',
                backgroundColor: theme.colors.accent,
              }}
            />
          </div>

          {steps.map((step, index) => (
            <div
              key={`${index}-${step.label}`}
              style={{
                flex: 1,
                minWidth: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                paddingLeft: 12 * scale,
                paddingRight: 12 * scale,
                boxSizing: 'border-box',
              }}
            >
              <Reveal
                delay={16 + index * 6}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  width: '100%',
                }}
              >
                <div
                  style={{
                    width: nodeSize,
                    height: nodeSize,
                    borderRadius: '50%',
                    boxSizing: 'border-box',
                    backgroundColor: theme.colors.background,
                    border: `${Math.max(2, 3 * scale)}px solid ${theme.colors.accent}`,
                    position: 'relative',
                    zIndex: 1,
                    flexShrink: 0,
                  }}
                />

                <div
                  style={{
                    marginTop: theme.spacing.md * scale,
                    fontFamily: theme.fonts.mono,
                    fontSize: theme.typography.label.fontSize * scale,
                    fontWeight: 600,
                    lineHeight: theme.typography.label.lineHeight,
                    letterSpacing: '0.12em',
                    textTransform: 'uppercase',
                    color: theme.colors.accent,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {step.label}
                </div>

                <div
                  style={{
                    marginTop: 10 * scale,
                    maxWidth: 420 * scale,
                    fontFamily: theme.fonts.display,
                    fontSize: 36 * scale,
                    fontWeight: 600,
                    lineHeight: 1.15,
                    letterSpacing: '-0.015em',
                    color: theme.colors.text,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {step.title}
                </div>

                {step.description ? (
                  <p
                    style={{
                      margin: `${12 * scale}px 0 0`,
                      maxWidth: 420 * scale,
                      fontFamily: theme.fonts.body,
                      fontSize: 30 * scale,
                      fontWeight: 400,
                      lineHeight: 1.35,
                      letterSpacing: theme.typography.body.letterSpacing,
                      color: theme.colors.textMuted,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {step.description}
                  </p>
                ) : null}
              </Reveal>
            </div>
          ))}
        </div>
      ) : null}
    </SceneShell>
  );
};
