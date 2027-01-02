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
  fit?: 'cover' | 'contain' | 'fill';
  positionX?: number;
  positionY?: number;
  scale?: number;
  cropTop?: number;
  cropRight?: number;
  cropBottom?: number;
  cropLeft?: number;
  backgroundColor?: string;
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
  fit = 'cover',
  positionX = 50,
  positionY = 50,
  scale = 1,
  cropTop = 0,
  cropRight = 0,
  cropBottom = 0,
  cropLeft = 0,
  backgroundColor,
}) => {
  const theme = useStudioTheme();
  const {width, height} = useVideoConfig();
  const layoutScale = getLayoutScale(width, height);
  const clamp = (value: number, minimum: number, maximum: number): number => {
    return Number.isFinite(value)
      ? Math.min(maximum, Math.max(minimum, value))
      : minimum;
  };
  const safeFit: 'cover' | 'contain' | 'fill' =
    fit === 'contain' || fit === 'fill' ? fit : 'cover';
  const safePositionX = clamp(positionX, 0, 100);
  const safePositionY = clamp(positionY, 0, 100);
  const safeScale = clamp(scale, 0.25, 3);
  const safeCropTop = clamp(cropTop, 0, 45);
  const safeCropRight = clamp(cropRight, 0, 45);
  const safeCropBottom = clamp(cropBottom, 0, 45);
  const safeCropLeft = clamp(cropLeft, 0, 45);
  const cropX = safeCropLeft / 100;
  const cropY = safeCropTop / 100;
  const cropWidth = Math.max(
    0.1,
    1 - (safeCropLeft + safeCropRight) / 100,
  );
  const cropHeight = Math.max(
    0.1,
    1 - (safeCropTop + safeCropBottom) / 100,
  );

  const hasHeaderCopy = Boolean(eyebrow || title);
  const imageHeight = (hasHeaderCopy ? 690 : 720) * layoutScale;
  const captionStyle = {
    margin: 0,
    fontFamily: theme.fonts.body,
    fontSize: 22 * layoutScale,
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
        maxWidth: hasHeaderCopy ? undefined : 1280 * layoutScale,
        height: imageHeight,
        backgroundColor: theme.colors.surfaceRaised,
        border: `1px solid ${theme.colors.border}`,
        boxShadow: `0 24px 60px ${theme.colors.shadow}`,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: `${(-cropX / cropWidth) * 100}%`,
            top: `${(-cropY / cropHeight) * 100}%`,
            width: '100%',
            height: '100%',
            transform: `scale(${1 / cropWidth}, ${1 / cropHeight})`,
            transformOrigin: '0 0',
          }}
        >
          <Img
            src={staticFile(src)}
            alt={alt}
            style={{
              display: 'block',
              width: '100%',
              height: '100%',
              objectFit: safeFit,
              objectPosition: `${safePositionX}% ${safePositionY}%`,
              transform: `scale(${safeScale})`,
              transformOrigin: `${safePositionX}% ${safePositionY}%`,
            }}
          />
        </div>
      </div>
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
      <SceneShell backgroundColor={backgroundColor}>
        <div
          style={{
            width: '100%',
            maxWidth: 1280 * layoutScale,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <Reveal delay={0} style={{width: '100%'}}>
            {imagePanel}
          </Reveal>
          {caption ? (
            <Reveal delay={12} style={{marginTop: theme.spacing.md * layoutScale}}>
              <p style={captionStyle}>{caption}</p>
            </Reveal>
          ) : null}
        </div>
      </SceneShell>
    );
  }

  return (
    <SceneShell backgroundColor={backgroundColor}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 56 * layoutScale,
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
              style={{marginTop: eyebrow ? theme.spacing.md * layoutScale : 0}}
            >
              <SceneHeading size="heading" maxWidth={560}>
                {title}
              </SceneHeading>
            </Reveal>
          ) : null}

          {caption ? (
            <Reveal delay={18} style={{marginTop: theme.spacing.lg * layoutScale}}>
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
