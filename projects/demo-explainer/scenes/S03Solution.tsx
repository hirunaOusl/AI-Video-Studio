import type {FC} from 'react';
import {useVideoConfig} from 'remotion';
import {Reveal} from '../../../src/components/motion/Reveal';
import {AccentRule} from '../../../src/components/primitives/AccentRule';
import {Eyebrow} from '../../../src/components/primitives/Eyebrow';
import {SceneHeading} from '../../../src/components/primitives/SceneHeading';
import {SceneShell} from '../../../src/components/primitives/SceneShell';
import {getLayoutScale, useStudioTheme} from '../../../src/lib/theme';

export type S03SolutionPillar = {
  label: string;
  title: string;
  description: string;
};

export type S03SolutionProps = {
  eyebrow: string;
  headline: string;
  pillars: S03SolutionPillar[];
  proof: string;
};

/** Scene 3 — three reusable layers, followed by the folded proof line. */
export const S03Solution: FC<S03SolutionProps> = ({
  eyebrow,
  headline,
  pillars,
  proof,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  return (
    <SceneShell>
      <Reveal delay={0}>
        <Eyebrow>{eyebrow}</Eyebrow>
      </Reveal>

      <Reveal delay={8} style={{marginTop: theme.spacing.md}}>
        <SceneHeading size="heading" maxWidth={1340}>
          {headline}
        </SceneHeading>
      </Reveal>

      <div
        style={{
          display: 'flex',
          gap: 28 * scale,
          marginTop: theme.spacing.xl,
        }}
      >
        {pillars.map((pillar, index) => (
          <Reveal
            key={pillar.label}
            delay={16 + index * 8}
            style={{flex: 1, minWidth: 0}}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                minHeight: 290 * scale,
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
                  marginTop: theme.spacing.md,
                  fontFamily: theme.fonts.mono,
                  fontSize: theme.typography.label.fontSize * scale,
                  fontWeight: 600,
                  letterSpacing: '0.14em',
                  color: theme.colors.accent,
                }}
              >
                {pillar.label}
              </div>

              <div
                style={{
                  marginTop: 12 * scale,
                  fontFamily: theme.fonts.display,
                  fontSize: 40 * scale,
                  fontWeight: 600,
                  lineHeight: 1.15,
                  letterSpacing: '-0.015em',
                  color: theme.colors.text,
                }}
              >
                {pillar.title}
              </div>

              <div
                style={{
                  marginTop: 14 * scale,
                  fontFamily: theme.fonts.body,
                  fontSize: 30 * scale,
                  lineHeight: 1.4,
                  color: theme.colors.textMuted,
                }}
              >
                {pillar.description}
              </div>
            </div>
          </Reveal>
        ))}
      </div>

      <Reveal delay={44} style={{marginTop: theme.spacing.xl}}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: theme.spacing.md,
          }}
        >
          <AccentRule width={56} />
          <span
            style={{
              fontFamily: theme.fonts.body,
              fontSize: 30 * scale,
              lineHeight: 1.4,
              color: theme.colors.text,
            }}
          >
            {proof}
          </span>
        </div>
      </Reveal>
    </SceneShell>
  );
};
