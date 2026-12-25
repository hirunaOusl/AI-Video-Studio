import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {Reveal} from '../../../src/components/motion/Reveal';
import {BodyCopy} from '../../../src/components/primitives/BodyCopy';
import {Eyebrow} from '../../../src/components/primitives/Eyebrow';
import {SceneHeading} from '../../../src/components/primitives/SceneHeading';
import {SceneShell} from '../../../src/components/primitives/SceneShell';
import {getLayoutScale, useStudioTheme} from '../../../src/lib/theme';

export type S02ProblemProps = {
  eyebrow: string;
  headline: string;
  points: string[];
  closing: string;
};

/** Scene 2 — headline on the left and numbered pain points revealing on the right. */
export const S02Problem: FC<S02ProblemProps> = ({
  eyebrow,
  headline,
  points,
  closing,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  return (
    <SceneShell>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 88 * scale,
          width: '100%',
        }}
      >
        <div style={{flex: '0 0 43%', minWidth: 0}}>
          <Reveal delay={0}>
            <Eyebrow>{eyebrow}</Eyebrow>
          </Reveal>

          <Reveal delay={8} style={{marginTop: theme.spacing.xl}}>
            <SceneHeading size="heading" maxWidth={700}>
              {headline}
            </SceneHeading>
          </Reveal>

          <Reveal delay={16} style={{marginTop: theme.spacing.xl}}>
            <BodyCopy maxWidth={640}>{closing}</BodyCopy>
          </Reveal>
        </div>

        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {points.map((point, index) => (
            <Reveal
              key={point}
              delay={20 + index * 8}
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: theme.spacing.md,
                padding: `${theme.spacing.md}px 0`,
                borderBottom: `1px solid ${theme.colors.border}`,
              }}
            >
              <span
                style={{
                  flexShrink: 0,
                  fontFamily: theme.fonts.mono,
                  fontSize: theme.typography.label.fontSize * scale,
                  fontWeight: 600,
                  letterSpacing: '0.12em',
                  color: theme.colors.accent,
                }}
              >
                {String(index + 1).padStart(2, '0')}
              </span>
              <span
                style={{
                  fontFamily: theme.fonts.body,
                  fontSize: 36 * scale,
                  lineHeight: 1.3,
                  color: theme.colors.text,
                }}
              >
                {point}
              </span>
            </Reveal>
          ))}
        </div>
      </div>
    </SceneShell>
  );
};
