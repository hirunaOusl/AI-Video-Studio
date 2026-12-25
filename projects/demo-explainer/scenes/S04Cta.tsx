import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {Reveal} from '../../../src/components/motion/Reveal';
import {BodyCopy} from '../../../src/components/primitives/BodyCopy';
import {Eyebrow} from '../../../src/components/primitives/Eyebrow';
import {SceneHeading} from '../../../src/components/primitives/SceneHeading';
import {SceneShell} from '../../../src/components/primitives/SceneShell';
import {getLayoutScale, useStudioTheme} from '../../../src/lib/theme';

export type S04CtaProps = {
  eyebrow: string;
  headline: string;
  support: string;
  action: string;
};

/** Scene 4 — centered closing statement with one gold action label. */
export const S04Cta: FC<S04CtaProps> = ({
  eyebrow,
  headline,
  support,
  action,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  return (
    <SceneShell>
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

        <Reveal delay={8} style={{marginTop: theme.spacing.lg}}>
          <SceneHeading size="hero" maxWidth={1400} align="center">
            {headline}
          </SceneHeading>
        </Reveal>

        <Reveal delay={16} style={{marginTop: theme.spacing.lg}}>
          <BodyCopy maxWidth={1000} align="center">
            {support}
          </BodyCopy>
        </Reveal>

        <Reveal delay={26} style={{marginTop: theme.spacing.xl}}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: `${18 * scale}px ${36 * scale}px`,
              border: `1px solid ${theme.colors.accent}`,
              backgroundColor: theme.colors.accentSoft,
              color: theme.colors.accent,
              fontFamily: theme.fonts.mono,
              fontSize: theme.typography.label.fontSize * scale,
              fontWeight: 600,
              lineHeight: 1.2,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
            }}
          >
            {action}
          </div>
        </Reveal>
      </div>
    </SceneShell>
  );
};
