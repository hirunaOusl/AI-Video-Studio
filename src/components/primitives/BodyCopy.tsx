import type {FC, ReactNode} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';

export type BodyCopyProps = {
  children: ReactNode;
  /** Maximum width at the 1920x1080 reference size; scaled for other sizes. */
  maxWidth?: number;
  tone?: 'default' | 'muted';
  align?: 'left' | 'center';
};

/** Supporting paragraph text styled from the active style's body tokens. */
export const BodyCopy: FC<BodyCopyProps> = ({
  children,
  maxWidth,
  tone = 'muted',
  align = 'left',
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);
  const token = theme.typography.body;

  return (
    <p
      style={{
        margin: 0,
        fontFamily: theme.fonts.body,
        color: tone === 'muted' ? theme.colors.textMuted : theme.colors.text,
        fontSize: token.fontSize * scale,
        fontWeight: token.fontWeight,
        lineHeight: token.lineHeight,
        letterSpacing: token.letterSpacing,
        maxWidth: maxWidth === undefined ? undefined : maxWidth * scale,
        textAlign: align,
      }}
    >
      {children}
    </p>
  );
};
