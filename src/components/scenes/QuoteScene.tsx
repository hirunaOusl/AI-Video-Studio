import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {AccentRule} from '../primitives/AccentRule';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type QuoteSceneProps = {
  eyebrow?: string;
  quote: string;
  attribution: string;
  role?: string;
  backgroundColor?: string;
};

/**
 * Reusable pull-quote scene with a large accent mark, italic display quote,
 * rule, and attribution.
 */
export const QuoteScene: FC<QuoteSceneProps> = ({
  eyebrow,
  quote,
  attribution,
  role,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  return (
    <SceneShell backgroundColor={backgroundColor}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          width: '100%',
        }}
      >
        {eyebrow ? (
          <Reveal delay={0}>
            <Eyebrow>{eyebrow}</Eyebrow>
          </Reveal>
        ) : null}

        <Reveal
          delay={6}
          style={{marginTop: eyebrow ? theme.spacing.md * scale : 0}}
        >
          <div
            aria-hidden="true"
            style={{
              fontFamily: theme.fonts.display,
              fontSize: 150 * scale,
              fontWeight: 700,
              lineHeight: 0.82,
              height: 92 * scale,
              letterSpacing: '-0.04em',
              color: theme.colors.accent,
            }}
          >
            {'\u201C'}
          </div>
        </Reveal>

        <Reveal delay={12} style={{marginTop: theme.spacing.md * scale}}>
          <SceneHeading size="heading" maxWidth={1420} align="center">
            <span style={{fontStyle: 'italic'}}>{quote}</span>
          </SceneHeading>
        </Reveal>

        <Reveal
          delay={22}
          style={{
            marginTop: theme.spacing.xl * scale,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
          }}
        >
          <AccentRule width={56} />
          <div
            style={{
              marginTop: theme.spacing.md * scale,
              fontFamily: theme.fonts.body,
              fontSize: 30 * scale,
              fontWeight: 600,
              lineHeight: 1.3,
              color: theme.colors.text,
              overflowWrap: 'anywhere',
            }}
          >
            {attribution}
          </div>
          {role ? (
            <div
              style={{
                marginTop: 10 * scale,
                fontFamily: theme.fonts.mono,
                fontSize: 22 * scale,
                fontWeight: 600,
                lineHeight: 1.25,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: theme.colors.textMuted,
                overflowWrap: 'anywhere',
              }}
            >
              {role}
            </div>
          ) : null}
        </Reveal>
      </div>
    </SceneShell>
  );
};
