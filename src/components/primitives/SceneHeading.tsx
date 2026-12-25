import type {FC, ReactNode} from 'react';
import {useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';

export type SceneHeadingProps = {
  children: ReactNode;
  size?: 'hero' | 'heading';
  /** Maximum width at the 1920x1080 reference size; scaled for other sizes. */
  maxWidth?: number;
  align?: 'left' | 'center';
};

/** Large display heading driven by the active style's typography tokens. */
export const SceneHeading: FC<SceneHeadingProps> = ({
  children,
  size = 'heading',
  maxWidth,
  align = 'left',
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);
  const token = theme.typography[size];
  const Tag = size === 'hero' ? 'h1' : 'h2';

  return (
    <Tag
      style={{
        margin: 0,
        fontFamily: theme.fonts.display,
        color: theme.colors.text,
        fontSize: token.fontSize * scale,
        fontWeight: token.fontWeight,
        lineHeight: token.lineHeight,
        letterSpacing: token.letterSpacing,
        maxWidth: maxWidth === undefined ? undefined : maxWidth * scale,
        textAlign: align,
      }}
    >
      {children}
    </Tag>
  );
};
