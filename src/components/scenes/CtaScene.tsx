import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {BodyCopy} from '../primitives/BodyCopy';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type CtaSceneProps = {
  eyebrow: string;
  headline: string;
  support: string;
  action: string;
  backgroundColor?: string;
};

/**
 * Reusable centered call to action with a single outlined accent action label.
 * Long headlines step down to the heading size.
 */
export const CtaScene: FC<CtaSceneProps> = ({
  eyebrow,
  headline,
  support,
  action,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const headlineSize = headline.length > 48 ? 'heading' : 'hero';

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
        <Reveal delay={0}>
          <Eyebrow>{eyebrow}</Eyebrow>
        </Reveal>

        <Reveal delay={8} style={{marginTop: theme.spacing.lg * scale}}>
          <SceneHeading size={headlineSize} maxWidth={1400} align="center">
            {headline}
          </SceneHeading>
        </Reveal>

        <Reveal delay={16} style={{marginTop: theme.spacing.lg * scale}}>
          <BodyCopy maxWidth={1000} align="center">
            {support}
          </BodyCopy>
        </Reveal>

        <Reveal delay={26} style={{marginTop: theme.spacing.xl * scale}}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              maxWidth: '100%',
              boxSizing: 'border-box',
              padding: `${18 * scale}px ${36 * scale}px`,
              border: `1px solid ${theme.colors.accent}`,
              backgroundColor: theme.colors.accentSoft,
              color: theme.colors.accent,
              fontFamily: theme.fonts.mono,
              fontSize: theme.typography.label.fontSize * scale,
              fontWeight: 600,
              lineHeight: 1.25,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              textAlign: 'center',
              overflowWrap: 'anywhere',
            }}
          >
            {action}
          </div>
        </Reveal>
      </div>
    </SceneShell>
  );
};
