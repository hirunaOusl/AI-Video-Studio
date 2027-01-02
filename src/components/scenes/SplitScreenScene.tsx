import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type SplitScreenPanel = {
  title: string;
  body?: string;
};

export type SplitScreenSceneProps = {
  eyebrow?: string;
  heading?: string;
  left: SplitScreenPanel;
  right: SplitScreenPanel;
  backgroundColor?: string;
};

/**
 * Reusable two-panel split layout for parallel ideas. Each panel has a title
 * and optional body, with the right panel slightly raised for hierarchy.
 */
export const SplitScreenScene: FC<SplitScreenSceneProps> = ({
  eyebrow,
  heading,
  left,
  right,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const hasHeader = Boolean(eyebrow || heading);
  const baseDelay = hasHeader ? 18 : 0;
  const panels = [left, right] as const;

  return (
    <SceneShell backgroundColor={backgroundColor}>
      {eyebrow ? (
        <Reveal delay={0}>
          <Eyebrow>{eyebrow}</Eyebrow>
        </Reveal>
      ) : null}

      {heading ? (
        <Reveal
          delay={eyebrow ? 8 : 0}
          style={{marginTop: eyebrow ? theme.spacing.sm * scale : 0}}
        >
          <SceneHeading size="heading" maxWidth={1340}>
            {heading}
          </SceneHeading>
        </Reveal>
      ) : null}

      <div
        style={{
          display: 'flex',
          gap: 28 * scale,
          width: '100%',
          marginTop: hasHeader ? theme.spacing.xl * scale : 0,
        }}
      >
        {panels.map((panel, index) => {
          const isRaised = index === 1;

          return (
            <Reveal
              key={index === 0 ? 'left' : 'right'}
              delay={baseDelay + index * 8}
              style={{flex: 1, minWidth: 0}}
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  height: '100%',
                  minHeight: 300 * scale,
                  padding: theme.spacing.lg * scale,
                  boxSizing: 'border-box',
                  backgroundColor: isRaised
                    ? theme.colors.surfaceRaised
                    : theme.colors.surface,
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
                    marginTop: theme.spacing.md * scale,
                    fontFamily: theme.fonts.display,
                    fontSize: 40 * scale,
                    fontWeight: 600,
                    lineHeight: 1.15,
                    letterSpacing: '-0.015em',
                    color: theme.colors.text,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {panel.title}
                </div>

                {panel.body ? (
                  <p
                    style={{
                      margin: `${theme.spacing.sm * scale}px 0 0`,
                      fontFamily: theme.fonts.body,
                      fontSize: 30 * scale,
                      fontWeight: 400,
                      lineHeight: 1.4,
                      letterSpacing: theme.typography.body.letterSpacing,
                      color: theme.colors.textMuted,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {panel.body}
                  </p>
                ) : null}
              </div>
            </Reveal>
          );
        })}
      </div>
    </SceneShell>
  );
};
