import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type ComparisonSide = {
  label: string;
  title: string;
  points: string[];
};

export type ComparisonSceneProps = {
  eyebrow?: string;
  heading: string;
  left: ComparisonSide;
  right: ComparisonSide;
  backgroundColor?: string;
};

/**
 * Reusable side-by-side comparison with labels, titles, and bullet points.
 * The right column receives the accent border and raised surface to mark the
 * preferred option.
 */
export const ComparisonScene: FC<ComparisonSceneProps> = ({
  eyebrow,
  heading,
  left,
  right,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const sides = [left, right] as const;

  return (
    <SceneShell backgroundColor={backgroundColor}>
      {eyebrow ? (
        <Reveal delay={0}>
          <Eyebrow>{eyebrow}</Eyebrow>
        </Reveal>
      ) : null}

      <Reveal
        delay={eyebrow ? 8 : 0}
        style={{marginTop: eyebrow ? theme.spacing.sm * scale : 0}}
      >
        <SceneHeading size="heading" maxWidth={1400}>
          {heading}
        </SceneHeading>
      </Reveal>

      <div
        style={{
          display: 'flex',
          alignItems: 'stretch',
          gap: 28 * scale,
          width: '100%',
          marginTop: theme.spacing.xl * scale,
        }}
      >
        {sides.map((side, index) => {
          const isPreferred = index === 1;

          return (
            <Reveal
              key={index === 0 ? 'left' : 'right'}
              delay={18 + index * 10}
              style={{flex: 1, minWidth: 0}}
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  height: '100%',
                  minHeight: 360 * scale,
                  padding: 34 * scale,
                  boxSizing: 'border-box',
                  backgroundColor: isPreferred
                    ? theme.colors.surfaceRaised
                    : theme.colors.surface,
                  border: `1px solid ${
                    isPreferred ? theme.colors.accent : theme.colors.border
                  }`,
                  boxShadow: `0 18px 40px ${theme.colors.shadow}`,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12 * scale,
                    fontFamily: theme.fonts.mono,
                    fontSize: theme.typography.label.fontSize * scale,
                    fontWeight: 600,
                    lineHeight: theme.typography.label.lineHeight,
                    letterSpacing: '0.14em',
                    textTransform: 'uppercase',
                    color: isPreferred
                      ? theme.colors.accent
                      : theme.colors.textMuted,
                    overflowWrap: 'anywhere',
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 8 * scale,
                      height: 8 * scale,
                      borderRadius: '50%',
                      backgroundColor: isPreferred
                        ? theme.colors.accent
                        : theme.colors.textMuted,
                      flexShrink: 0,
                    }}
                  />
                  {side.label}
                </div>

                <div
                  style={{
                    marginTop: 14 * scale,
                    fontFamily: theme.fonts.display,
                    fontSize: 40 * scale,
                    fontWeight: 600,
                    lineHeight: 1.15,
                    letterSpacing: '-0.015em',
                    color: theme.colors.text,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {side.title}
                </div>

                <div
                  style={{
                    marginTop: 20 * scale,
                    paddingTop: 20 * scale,
                    borderTop: `1px solid ${theme.colors.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12 * scale,
                  }}
                >
                  {side.points.map((point, pointIndex) => (
                    <div
                      key={`${pointIndex}-${point}`}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 14 * scale,
                      }}
                    >
                      <span
                        style={{
                          flexShrink: 0,
                          fontFamily: theme.fonts.mono,
                          fontSize: theme.typography.label.fontSize * scale,
                          fontWeight: 600,
                          lineHeight: 1.5,
                          letterSpacing: '0.08em',
                          color: isPreferred
                            ? theme.colors.accent
                            : theme.colors.textMuted,
                        }}
                      >
                        {String(pointIndex + 1).padStart(2, '0')}
                      </span>
                      <span
                        style={{
                          fontFamily: theme.fonts.body,
                          fontSize: 30 * scale,
                          fontWeight: 400,
                          lineHeight: 1.32,
                          letterSpacing: theme.typography.body.letterSpacing,
                          color: theme.colors.text,
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {point}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </Reveal>
          );
        })}
      </div>
    </SceneShell>
  );
};
