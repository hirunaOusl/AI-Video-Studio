import type {StudioDocumentContent} from './studio-document';
import {resolveStudioPreview} from './studio-preview';

export const STUDIO_RENDER_COMPOSITION_ID = 'StudioDocument';

export const STUDIO_EXPORT_RESOLUTIONS = ['1080p', '720p'] as const;
export type StudioExportResolution =
  (typeof STUDIO_EXPORT_RESOLUTIONS)[number];

export const STUDIO_EXPORT_ASPECT_RATIOS = ['16:9', '9:16', '1:1'] as const;
export type StudioExportAspectRatio =
  (typeof STUDIO_EXPORT_ASPECT_RATIOS)[number];

export const STUDIO_EXPORT_MIN_FPS = 1;
export const STUDIO_EXPORT_MAX_FPS = 60;

export type StudioRenderProps = {
  readonly projectSlug: string;
  readonly studioDocument: StudioDocumentContent;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
};

export const getStudioExportDimensions = (
  resolution: StudioExportResolution,
  aspectRatio: StudioExportAspectRatio,
): {readonly width: number; readonly height: number} => {
  const shortSide = resolution === '1080p' ? 1080 : 720;
  if (aspectRatio === '9:16') {
    return {width: shortSide, height: (shortSide / 9) * 16};
  }
  if (aspectRatio === '1:1') {
    return {width: shortSide, height: shortSide};
  }
  return {width: (shortSide / 9) * 16, height: shortSide};
};

export const calculateStudioRenderMetadata = (props: {
  readonly projectSlug: string;
  readonly studioDocument: StudioDocumentContent;
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
}): {
  readonly durationInFrames: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
} => {
  const preview = resolveStudioPreview(props.studioDocument);
  const requestedFps = props.fps ?? 30;
  const fps = Math.min(
    STUDIO_EXPORT_MAX_FPS,
    Math.max(
      STUDIO_EXPORT_MIN_FPS,
      Math.round(Number.isFinite(requestedFps) ? requestedFps : 30),
    ),
  );
  const requestedWidth = props.width ?? 1920;
  const requestedHeight = props.height ?? 1080;
  const width = Math.min(
    3840,
    Math.max(320, Math.round(Number.isFinite(requestedWidth) ? requestedWidth : 1920)),
  );
  const height = Math.min(
    3840,
    Math.max(320, Math.round(Number.isFinite(requestedHeight) ? requestedHeight : 1080)),
  );
  return {
    durationInFrames: Math.max(1, preview.durationInFrames),
    fps,
    width,
    height,
  };
};
