import type {FC} from 'react';
import {Reveal} from '../../../src/components/motion/Reveal';
import {AccentRule} from '../../../src/components/primitives/AccentRule';
import {BodyCopy} from '../../../src/components/primitives/BodyCopy';
import {Eyebrow} from '../../../src/components/primitives/Eyebrow';
import {SceneHeading} from '../../../src/components/primitives/SceneHeading';
import {SceneShell} from '../../../src/components/primitives/SceneShell';
import {useStudioTheme} from '../../../src/lib/theme';

export type S01HookProps = {
  eyebrow: string;
  headline: string;
  support: string;
};

/** Scene 1 — hero statement that opens the explainer. */
export const S01Hook: FC<S01HookProps> = ({eyebrow, headline, support}) => {
  const theme = useStudioTheme();

  return (
    <SceneShell>
      <Reveal delay={0}>
        <Eyebrow>{eyebrow}</Eyebrow>
      </Reveal>

      <Reveal delay={8} style={{marginTop: theme.spacing.lg}}>
        <SceneHeading size="hero" maxWidth={1500}>
          {headline}
        </SceneHeading>
      </Reveal>

      <Reveal delay={16} style={{marginTop: theme.spacing.lg}}>
        <BodyCopy maxWidth={1120}>{support}</BodyCopy>
      </Reveal>

      <Reveal delay={24} style={{marginTop: theme.spacing.xl}}>
        <AccentRule width={128} />
      </Reveal>
    </SceneShell>
  );
};
