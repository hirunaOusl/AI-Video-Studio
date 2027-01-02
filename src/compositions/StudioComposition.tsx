import type {CSSProperties, FC, ReactNode} from 'react';
import {
  AbsoluteFill,
  Audio,
  Img,
  Sequence,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {SceneTransition} from '../components/motion/SceneTransition';
import {
  getLayoutScale,
  ThemeContext,
  resolveTheme,
  useStudioTheme,
} from '../lib/theme';
import {getProjectEntry} from '../registry/projects';
import type {StudioDocumentContent, StudioOverlay} from '../../studio/shared/studio-document';
import {
  resolveStudioPreview,
  type StudioPreviewAudioPlacement,
  type StudioPreviewOverlayPlacement,
  type StudioPreviewScenePlacement,
} from '../../studio/shared/studio-preview';
import {
  getStudioEdgeFadeOpacity,
  getStudioSceneAnimationTransform,
  getStudioTransitionFrameState,
  getStudioTransitionProgress,
  normalizeStudioSceneAnimation,
  resolveStudioMotionPlan,
  type ResolvedStudioBoundaryTransition,
  type ResolvedStudioClipFade,
  type ResolvedStudioSceneAnimation,
} from '../../studio/shared/studio-motion';

export type StudioCompositionProps = {
  readonly projectSlug: string;
  readonly studioDocument: StudioDocumentContent;
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
};

const clampUnit = (value: number): number => {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
};

const StudioMotionScene: FC<{
  readonly placement: StudioPreviewScenePlacement;
  readonly animation: ResolvedStudioSceneAnimation | null;
  readonly clipFade: ResolvedStudioClipFade | null;
  readonly incomingTransition: ResolvedStudioBoundaryTransition | null;
  readonly outgoingTransition: ResolvedStudioBoundaryTransition | null;
  readonly children: ReactNode;
}> = ({
  placement,
  animation,
  clipFade,
  incomingTransition,
  outgoingTransition,
  children,
}) => {
  const frame = useCurrentFrame();
  const base = animation
    ? getStudioSceneAnimationTransform(
        animation,
        frame,
        placement.durationInFrames,
      )
    : {
        opacity: 1,
        translateXPercent: 0,
        translateYPercent: 0,
        scale: 1,
      };
  let opacity = base.opacity;
  let translateXPercent = base.translateXPercent;
  let translateYPercent = base.translateYPercent;
  let scale = base.scale;
  let clipPath: string | undefined;

  if (clipFade !== null) {
    opacity *= getStudioEdgeFadeOpacity(
      frame,
      placement.durationInFrames,
      clipFade.fadeInFrames,
      0,
      clipFade.fadeInEasing,
    );
    opacity *= getStudioEdgeFadeOpacity(
      frame,
      placement.durationInFrames,
      0,
      clipFade.fadeOutFrames,
      clipFade.fadeOutEasing,
    );
  }

  if (
    incomingTransition !== null &&
    frame >= 0 &&
    frame < incomingTransition.durationInFrames
  ) {
    const progress = getStudioTransitionProgress(
      frame,
      incomingTransition.durationInFrames,
    );
    const state = getStudioTransitionFrameState(
      incomingTransition.kind,
      progress,
      incomingTransition.direction,
      incomingTransition.easing,
    );
    opacity *= state.incomingOpacity;
    translateXPercent += state.incomingTranslateXPercent;
    translateYPercent += state.incomingTranslateYPercent;
    if (state.incomingClipPath !== null) {
      clipPath = state.incomingClipPath;
    }
  }

  if (outgoingTransition !== null) {
    const localFrame = frame - placement.durationInFrames;
    if (localFrame >= 0 && localFrame < outgoingTransition.durationInFrames) {
      const progress = getStudioTransitionProgress(
        localFrame,
        outgoingTransition.durationInFrames,
      );
      const state = getStudioTransitionFrameState(
        outgoingTransition.kind,
        progress,
        outgoingTransition.direction,
        outgoingTransition.easing,
      );
      opacity *= state.outgoingOpacity;
      translateXPercent += state.outgoingTranslateXPercent;
      translateYPercent += state.outgoingTranslateYPercent;
    }
  }

  const style: CSSProperties = {
    opacity: clampUnit(opacity),
    transform: `translate(${translateXPercent}%, ${translateYPercent}%) scale(${scale})`,
    transformOrigin: 'center center',
    ...(clipPath !== undefined ? {clipPath} : {}),
  };
  return <AbsoluteFill style={style}>{children}</AbsoluteFill>;
};

const StudioOverlayLayer: FC<{
  readonly placement: StudioPreviewOverlayPlacement;
}> = ({placement}) => {
  const {width, height} = useVideoConfig();
  const theme = useStudioTheme();
  const scale = getLayoutScale(width, height);
  const {overlay} = placement;
  const opacity =
    overlay.opacity === undefined ? 1 : clampUnit(overlay.opacity);
  const position = overlay.position;
  const containerStyle: CSSProperties = {
    position: 'absolute',
    left: `${position.x * 100}%`,
    top: `${position.y * 100}%`,
    width: `${position.width * 100}%`,
    height: `${position.height * 100}%`,
    opacity,
    overflow: 'hidden',
    boxSizing: 'border-box',
  };

  if (overlay.kind === 'text') {
    const align = overlay.style?.align ?? 'left';
    const justifyContent =
      align === 'center'
        ? 'center'
        : align === 'right'
          ? 'flex-end'
          : 'flex-start';
    return (
      <div
        style={{
          ...containerStyle,
          display: 'flex',
          flexDirection: 'column',
          justifyContent,
          color: overlay.style?.color ?? theme.colors.text,
          fontSize: `${(overlay.style?.fontSize ?? 48) * scale}px`,
          lineHeight: 1.15,
          fontFamily: theme.fonts.body,
          fontWeight: 600,
          textAlign: align,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {overlay.text}
      </div>
    );
  }

  if (overlay.kind === 'image') {
    return (
      <Img
        src={staticFile(overlay.src)}
        alt={overlay.alt}
        style={{
          ...containerStyle,
          display: 'block',
          objectFit: 'cover',
        }}
      />
    );
  }

  const color = overlay.color ?? theme.colors.accent;
  const shapeStyle: CSSProperties = {
    ...containerStyle,
    backgroundColor: overlay.shape === 'line' ? 'transparent' : color,
    borderTop:
      overlay.shape === 'line'
        ? `${Math.max(2, 4 * scale)}px solid ${color}`
        : undefined,
    borderRadius:
      overlay.shape === 'ellipse'
        ? '50%'
        : overlay.shape === 'rounded-rectangle'
          ? `${16 * scale}px`
          : undefined,
  };
  return <div style={shapeStyle} />;
};

const StudioAudioLayer: FC<{
  readonly placement: StudioPreviewAudioPlacement;
}> = ({placement}) => {
  const {audio, durationInFrames, sourceStartFrame} = placement;
  const baseVolume = clampUnit(audio.volume ?? 1);
  const fadeIn = Math.max(0, audio.fadeInFrames ?? 0);
  const fadeOut = Math.max(0, audio.fadeOutFrames ?? 0);
  return (
    <Sequence
      from={placement.startFrame}
      durationInFrames={placement.durationInFrames}
      name={`Audio · ${audio.title ?? audio.id}`}
    >
      <Audio
        src={staticFile(audio.src)}
        trimBefore={sourceStartFrame}
        durationInFrames={durationInFrames}
        loop={audio.loop ?? false}
        volume={(frame) => {
          let volume = baseVolume;
          if (fadeIn > 0 && frame < fadeIn) {
            volume *= Math.max(0, frame / fadeIn);
          }
          if (fadeOut > 0 && frame > durationInFrames - fadeOut) {
            volume *= Math.max(
              0,
              (durationInFrames - frame) / fadeOut,
            );
          }
          return Math.min(1, Math.max(0, volume));
        }}
      />
    </Sequence>
  );
};

/**
 * Studio-document-driven preview composition. Renders editable Studio scenes,
 * overlays, and audio without reading or mutating canonical project files.
 */
export const StudioComposition: FC<StudioCompositionProps> = ({
  projectSlug,
  studioDocument,
}) => {
  const project = getProjectEntry(projectSlug);
  const {manifest, components} = project;
  const theme = resolveTheme(manifest.style);
  const preview = resolveStudioPreview(studioDocument);
  const motionPlan = resolveStudioMotionPlan(studioDocument);

  return (
    <ThemeContext.Provider value={theme}>
      <AbsoluteFill style={{backgroundColor: theme.colors.background}}>
        {motionPlan.transitions
          .filter((transition) => transition.kind === 'fade-black')
          .map((transition) => (
            <Sequence
              key={`fade-black-backdrop-${transition.id}`}
              from={transition.boundaryFrame}
              durationInFrames={transition.durationInFrames}
              name={`Fade through black · ${transition.id}`}
            >
              <AbsoluteFill style={{backgroundColor: '#000000'}} />
            </Sequence>
          ))}
        {preview.scenes.map((placement) => {
          const SceneComponent = components[placement.scene.component];
          if (!SceneComponent) {
            throw new Error(
              `Studio scene "${placement.scene.id}" references unknown component "${placement.scene.component}".`,
            );
          }
          const animation = normalizeStudioSceneAnimation(
            placement.scene.animation,
            placement.durationInFrames,
          );
          const clipFade =
            motionPlan.clipFades[placement.key] ?? null;
          const incomingTransition =
            motionPlan.transitions.find(
              (transition) => transition.trailingClipId === placement.key,
            ) ?? null;
          const outgoingTransition =
            motionPlan.transitions.find(
              (transition) => transition.leadingClipId === placement.key,
            ) ?? null;
          const extension = outgoingTransition?.durationInFrames ?? 0;
          const sequenceDuration = placement.durationInFrames + extension;
          const hasExplicitMotion =
            animation !== null ||
            clipFade !== null ||
            incomingTransition !== null ||
            outgoingTransition !== null;
          const sceneContent = <SceneComponent {...placement.scene.props} />;
          return (
            <Sequence
              key={placement.key}
              from={placement.startFrame}
              durationInFrames={sequenceDuration}
              name={`${placement.scene.title} · ${placement.scene.component}`}
            >
              {hasExplicitMotion ? (
                <StudioMotionScene
                  placement={placement}
                  animation={animation}
                  clipFade={clipFade}
                  incomingTransition={incomingTransition}
                  outgoingTransition={outgoingTransition}
                >
                  {sceneContent}
                </StudioMotionScene>
              ) : (
                <SceneTransition durationInFrames={placement.durationInFrames}>
                  {sceneContent}
                </SceneTransition>
              )}
            </Sequence>
          );
        })}
        {preview.overlays.map((placement) => (
          <Sequence
            key={placement.key}
            from={placement.startFrame}
            durationInFrames={placement.durationInFrames}
            name={`Overlay · ${placement.overlay.kind} · ${placement.overlay.id}`}
          >
            <StudioOverlayLayer placement={placement} />
          </Sequence>
        ))}
        {preview.audio.map((placement) => (
          <StudioAudioLayer key={placement.key} placement={placement} />
        ))}
      </AbsoluteFill>
    </ThemeContext.Provider>
  );
};
