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

export type TitleSceneProps = {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  backgroundColor?: string;
};

/**
 * Reusable centered title card: short accent rule, optional eyebrow, title,
 * and optional subtitle. Long titles step down to the heading size.
 */
export const TitleScene: FC<TitleSceneProps> = ({
  eyebrow,
  title,
  subtitle,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const ruleDuration = scaleFramesForFps(theme.motion.medium, fps);
  const ruleProgress = interpolate(frame, [0, ruleDuration], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: easeOutFromBezier(theme.motion.easeOut),
  });

  const titleSize = title.length > 48 ? 'heading' : 'hero';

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
          <AccentRule width={72} progress={ruleProgress} />
        </Reveal>

        {eyebrow ? (
          <Reveal delay={6} style={{marginTop: theme.spacing.lg * scale}}>
            <Eyebrow>{eyebrow}</Eyebrow>
          </Reveal>
        ) : null}

        <Reveal delay={12} style={{marginTop: theme.spacing.md * scale}}>
          <SceneHeading size={titleSize} maxWidth={1400} align="center">
            {title}
          </SceneHeading>
        </Reveal>

        {subtitle ? (
          <Reveal delay={20} style={{marginTop: theme.spacing.lg * scale}}>
            <BodyCopy maxWidth={1100} align="center">
              {subtitle}
            </BodyCopy>
          </Reveal>
        ) : null}
      </div>
    </SceneShell>
  );
};
