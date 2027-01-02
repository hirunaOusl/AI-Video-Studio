import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type StatisticItem = {
  value: string;
  label: string;
};

export type StatisticsSceneProps = {
  eyebrow?: string;
  heading: string;
  stats: StatisticItem[];
  backgroundColor?: string;
};

/**
 * Reusable statistics scene with one to three metric cards. Value font size
 * adapts to card count and value length so schema-valid values stay on one line.
 */
export const StatisticsScene: FC<StatisticsSceneProps> = ({
  eyebrow,
  heading,
  stats,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const cardCount = Math.max(stats.length, 1);
  const baseValueFontSize =
    cardCount === 1 ? 128 : cardCount === 2 ? 116 : 92;
  const singleCard = stats.length === 1;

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

      {stats.length > 0 ? (
        <div
          style={{
            display: 'flex',
            gap: 28 * scale,
            width: '100%',
            marginTop: theme.spacing.xl * scale,
            justifyContent: singleCard ? 'center' : 'flex-start',
          }}
        >
          {stats.map((stat, index) => {
            const valueFontSize =
              baseValueFontSize *
              Math.min(1, 5 / Math.max(stat.value.length, 5)) *
              scale;

            return (
              <Reveal
                key={`${index}-${stat.label}`}
                delay={16 + index * 8}
                style={{
                  flex: singleCard ? `0 1 ${700 * scale}px` : 1,
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    height: '100%',
                    minHeight: (singleCard ? 340 : 300) * scale,
                    padding: theme.spacing.lg * scale,
                    boxSizing: 'border-box',
                    backgroundColor: theme.colors.surface,
                    border: `1px solid ${theme.colors.border}`,
                    boxShadow: `0 18px 40px ${theme.colors.shadow}`,
                  }}
                >
                  <div
                    style={{
                      width: 44 * scale,
                      height: Math.max(2, 4 * scale),
                      backgroundColor: theme.colors.accent,
                    }}
                  />

                  <div
                    style={{
                      marginTop: 28 * scale,
                      fontFamily: theme.fonts.display,
                      fontSize: valueFontSize,
                      fontWeight: 700,
                      lineHeight: 1,
                      letterSpacing: '-0.04em',
                      fontVariantNumeric: 'tabular-nums',
                      color: theme.colors.accent,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {stat.value}
                  </div>

                  <div
                    style={{
                      marginTop: 18 * scale,
                      fontFamily: theme.fonts.body,
                      fontSize: 30 * scale,
                      fontWeight: 400,
                      lineHeight: 1.4,
                      letterSpacing: theme.typography.body.letterSpacing,
                      color: theme.colors.textMuted,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {stat.label}
                  </div>
                </div>
              </Reveal>
            );
          })}
        </div>
      ) : null}
    </SceneShell>
  );
};
