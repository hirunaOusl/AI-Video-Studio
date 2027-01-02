import type {FC} from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {easeOutFromBezier, scaleFramesForFps} from '../../lib/animation';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {AccentRule} from '../primitives/AccentRule';
import {BodyCopy} from '../primitives/BodyCopy';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type HookSceneProps = {
  eyebrow: string;
  headline: string;
  support: string;
  backgroundColor?: string;
};

/**
 * Reusable opening statement: eyebrow, hero headline, supporting line, and a
 * drawn accent rule. Long headlines step down to the heading size.
 */
export const HookScene: FC<HookSceneProps> = ({
  eyebrow,
  headline,
  support,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const ruleStart = scaleFramesForFps(18, fps);
  const ruleDuration = scaleFramesForFps(theme.motion.medium, fps);
  const ruleProgress = interpolate(
    frame,
    [ruleStart, ruleStart + ruleDuration],
    [0, 1],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
      easing: easeOutFromBezier(theme.motion.easeOut),
    },
  );

  const headlineSize = headline.length > 70 ? 'heading' : 'hero';

  return (
    <SceneShell backgroundColor={backgroundColor}>
      <Reveal delay={0}>
        <Eyebrow>{eyebrow}</Eyebrow>
      </Reveal>

      <Reveal delay={8} style={{marginTop: theme.spacing.lg * scale}}>
        <SceneHeading size={headlineSize} maxWidth={1500}>
          {headline}
        </SceneHeading>
      </Reveal>

      <Reveal delay={16} style={{marginTop: theme.spacing.lg * scale}}>
        <BodyCopy maxWidth={1120}>{support}</BodyCopy>
      </Reveal>

      <Reveal delay={ruleStart} style={{marginTop: theme.spacing.xl * scale}}>
        <AccentRule width={128} progress={ruleProgress} />
      </Reveal>
    </SceneShell>
  );
};
