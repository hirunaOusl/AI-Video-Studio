import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {BodyCopy} from '../primitives/BodyCopy';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type TextSceneProps = {
  eyebrow?: string;
  heading: string;
  body: string;
  bullets?: string[];
  backgroundColor?: string;
};

/**
 * Reusable editorial text scene. A single body column becomes a two-column
 * layout when bullets are provided, keeping long copy inside the safe area.
 */
export const TextScene: FC<TextSceneProps> = ({
  eyebrow,
  heading,
  body,
  bullets,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const bulletItems = bullets ?? [];
  const hasBullets = bulletItems.length > 0;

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

      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: theme.spacing.xl * scale,
          marginTop: theme.spacing.xl * scale,
          width: '100%',
        }}
      >
        <Reveal
          delay={16}
          style={{
            flex: hasBullets ? '1 1 0' : '1 1 100%',
            minWidth: 0,
          }}
        >
          <BodyCopy maxWidth={hasBullets ? 760 : 1280}>{body}</BodyCopy>
        </Reveal>

        {hasBullets ? (
          <div
            style={{
              flex: '1 1 0',
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: theme.spacing.md * scale,
              paddingLeft: theme.spacing.xl * scale,
              borderLeft: `1px solid ${theme.colors.border}`,
            }}
          >
            {bulletItems.map((bullet, index) => (
              <Reveal
                key={`${index}-${bullet}`}
                delay={24 + index * 6}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: theme.spacing.sm * scale,
                }}
              >
                <span
                  style={{
                    width: 8 * scale,
                    height: 8 * scale,
                    borderRadius: '50%',
                    backgroundColor: theme.colors.accent,
                    marginTop: 15 * scale,
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontFamily: theme.fonts.body,
                    fontSize: 30 * scale,
                    fontWeight: 400,
                    lineHeight: 1.35,
                    letterSpacing: theme.typography.body.letterSpacing,
                    color: theme.colors.text,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {bullet}
                </span>
              </Reveal>
            ))}
          </div>
        ) : null}
      </div>
    </SceneShell>
  );
};
