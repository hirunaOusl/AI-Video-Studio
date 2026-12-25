import type {FC} from 'react';
import {Img, staticFile, useVideoConfig} from 'remotion';
import {getLayoutScale, useStudioTheme} from '../../lib/theme';
import {Reveal} from '../motion/Reveal';
import {Eyebrow} from '../primitives/Eyebrow';
import {SceneHeading} from '../primitives/SceneHeading';
import {SceneShell} from '../primitives/SceneShell';

export type ImageSceneProps = {
  src: string;
  alt: string;
  eyebrow?: string;
  title?: string;
  caption?: string;
};

/**
 * Reusable image scene for local project assets. Uses Remotion's Img and
 * staticFile so images are preloaded before rendering. Assets are resolved
 * from public/projects/<slug>/... and are never fetched from remote URLs.
 */
export const ImageScene: FC<ImageSceneProps> = ({
  src,
  alt,
  eyebrow,
  title,
  caption,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const scale = getLayoutScale(width, height);

  const hasHeaderCopy = Boolean(eyebrow || title);
  const imageHeight = (hasHeaderCopy ? 690 : 720) * scale;
  const captionStyle = {
    margin: 0,
    fontFamily: theme.fonts.body,
    fontSize: 22 * scale,
    lineHeight: 1.4,
    letterSpacing: theme.typography.caption.letterSpacing,
    color: theme.colors.textMuted,
    overflowWrap: 'anywhere' as const,
  };

  const imagePanel = (
    <div
      style={{
        position: 'relative',
        width: '100%',
        maxWidth: hasHeaderCopy ? undefined : 1280 * scale,
        height: imageHeight,
        backgroundColor: theme.colors.surfaceRaised,
        border: `1px solid ${theme.colors.border}`,
        boxShadow: `0 24px 60px ${theme.colors.shadow}`,
        overflow: 'hidden',
      }}
    >
      <Img
        src={staticFile(src)}
        alt={alt}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          objectFit: 'cover',
        }}
      />
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          boxShadow: `inset 0 0 0 1px ${theme.colors.border}`,
          pointerEvents: 'none',
        }}
      />
    </div>
  );

  if (!hasHeaderCopy) {
    return (
      <SceneShell>
        <div
          style={{
            width: '100%',
            maxWidth: 1280 * scale,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <Reveal delay={0} style={{width: '100%'}}>
            {imagePanel}
          </Reveal>
          {caption ? (
            <Reveal delay={12} style={{marginTop: theme.spacing.md * scale}}>
              <p style={captionStyle}>{caption}</p>
            </Reveal>
          ) : null}
        </div>
      </SceneShell>
    );
  }

  return (
    <SceneShell>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 56 * scale,
          width: '100%',
        }}
      >
        <div
          style={{
            flex: '0 0 34%',
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {eyebrow ? (
            <Reveal delay={0}>
              <Eyebrow>{eyebrow}</Eyebrow>
            </Reveal>
          ) : null}

          {title ? (
            <Reveal
              delay={8}
              style={{marginTop: eyebrow ? theme.spacing.md * scale : 0}}
            >
              <SceneHeading size="heading" maxWidth={560}>
                {title}
              </SceneHeading>
            </Reveal>
          ) : null}

          {caption ? (
            <Reveal delay={18} style={{marginTop: theme.spacing.lg * scale}}>
              <p style={captionStyle}>{caption}</p>
            </Reveal>
          ) : null}
        </div>

        <Reveal delay={8} style={{flex: 1, minWidth: 0}}>
          {imagePanel}
        </Reveal>
      </div>
    </SceneShell>
  );
};
