import type {
  StudioAudio,
  StudioDocumentContent,
  StudioOverlay,
  StudioScene,
  StudioTrack,
} from './studio-document';

export type StudioPreviewScenePlacement = {
  readonly key: string;
  readonly scene: StudioScene;
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly sourceStartFrame: number;
};

export type StudioPreviewOverlayPlacement = {
  readonly key: string;
  readonly overlay: StudioOverlay;
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly sourceStartFrame: number;
};

export type StudioPreviewAudioPlacement = {
  readonly key: string;
  readonly audio: StudioAudio;
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly sourceStartFrame: number;
};

export type StudioPreviewModel = {
  readonly durationInFrames: number;
  readonly scenes: readonly StudioPreviewScenePlacement[];
  readonly overlays: readonly StudioPreviewOverlayPlacement[];
  readonly audio: readonly StudioPreviewAudioPlacement[];
};

const compareStrings = (left: string, right: string): number => {
  return left < right ? -1 : left > right ? 1 : 0;
};

/**
 * Resolves a Studio document into deterministic frame placements for the
 * Studio preview. Scene clips on visible video tracks drive timing when present;
 * definitions without clips fall back to sequential/default placement so
 * minimally populated documents still preview usefully.
 */
export const resolveStudioPreview = (
  document: StudioDocumentContent,
): StudioPreviewModel => {
  const trackById = new Map<string, StudioTrack>(
    document.tracks.map((track) => [track.id, track]),
  );
  const sceneById = new Map<string, StudioScene>(
    document.scenes.map((scene) => [scene.id, scene]),
  );

  const scenes: StudioPreviewScenePlacement[] = [];
  const sceneClips = document.clips
    .filter((clip) => clip.kind === 'scene')
    .sort((left, right) => {
      const leftTrack = trackById.get(left.trackId);
      const rightTrack = trackById.get(right.trackId);
      const orderDiff = (leftTrack?.order ?? 0) - (rightTrack?.order ?? 0);
      if (orderDiff !== 0) {
        return orderDiff;
      }
      const startDiff = left.startFrame - right.startFrame;
      return startDiff !== 0 ? startDiff : compareStrings(left.id, right.id);
    });

  if (sceneClips.length > 0) {
    for (const clip of sceneClips) {
      const track = trackById.get(clip.trackId);
      if (track !== undefined && (track.hidden || track.kind !== 'video')) {
        continue;
      }
      const scene = sceneById.get(clip.refId);
      if (scene === undefined) {
        continue;
      }
      scenes.push({
        key: clip.id,
        scene,
        startFrame: clip.startFrame,
        durationInFrames: clip.durationInFrames,
        sourceStartFrame: clip.sourceStartFrame,
      });
    }
  } else {
    let cursor = 0;
    for (const scene of document.scenes) {
      scenes.push({
        key: scene.id,
        scene,
        startFrame: cursor,
        durationInFrames: scene.durationInFrames,
        sourceStartFrame: 0,
      });
      cursor += scene.durationInFrames;
    }
  }

  const overlays: StudioPreviewOverlayPlacement[] = [];
  for (const overlay of document.overlays) {
    const overlayClips = document.clips
      .filter(
        (clip) => clip.kind === 'overlay' && clip.refId === overlay.id,
      )
      .sort((left, right) => {
        const startDiff = left.startFrame - right.startFrame;
        return startDiff !== 0 ? startDiff : compareStrings(left.id, right.id);
      });
    if (overlayClips.length === 0) {
      overlays.push({
        key: `overlay:${overlay.id}`,
        overlay,
        startFrame: 0,
        durationInFrames: overlay.durationInFrames,
        sourceStartFrame: 0,
      });
      continue;
    }
    for (const clip of overlayClips) {
      const track = trackById.get(clip.trackId);
      if (track !== undefined && (track.hidden || track.kind !== 'overlay')) {
        continue;
      }
      overlays.push({
        key: clip.id,
        overlay,
        startFrame: clip.startFrame,
        durationInFrames: clip.durationInFrames,
        sourceStartFrame: clip.sourceStartFrame,
      });
    }
  }

  const audio: StudioPreviewAudioPlacement[] = [];
  for (const audioDefinition of document.audio) {
    const audioClips = document.clips
      .filter(
        (clip) =>
          clip.kind === 'audio' && clip.refId === audioDefinition.id,
      )
      .sort((left, right) => {
        const startDiff = left.startFrame - right.startFrame;
        return startDiff !== 0 ? startDiff : compareStrings(left.id, right.id);
      });
    if (audioClips.length === 0) {
      audio.push({
        key: `audio:${audioDefinition.id}`,
        audio: audioDefinition,
        startFrame: 0,
        durationInFrames: audioDefinition.durationInFrames,
        sourceStartFrame: 0,
      });
      continue;
    }
    for (const clip of audioClips) {
      const track = trackById.get(clip.trackId);
      if (
        track !== undefined &&
        (track.hidden || track.muted || track.kind !== 'audio')
      ) {
        continue;
      }
      audio.push({
        key: clip.id,
        audio: audioDefinition,
        startFrame: clip.startFrame,
        durationInFrames: clip.durationInFrames,
        sourceStartFrame: clip.sourceStartFrame,
      });
    }
  }

  let maxSceneEnd = 0;
  for (const placement of scenes) {
    maxSceneEnd = Math.max(
      maxSceneEnd,
      placement.startFrame + placement.durationInFrames,
    );
  }

  return {
    durationInFrames: Math.max(
      1,
      document.durationInFrames,
      maxSceneEnd,
    ),
    scenes,
    overlays,
    audio,
  };
};
