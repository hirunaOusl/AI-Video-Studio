/**
 * Browser-safe Studio document types.
 *
 * This module has no runtime imports and contains no filesystem, Ajv, server,
 * React, or Remotion dependencies. StudioDocumentContent is the untrusted edit
 * payload without a revision; StudioDocument is the persisted document with a
 * server-owned revision.
 */

export type StudioDocumentSchemaVersion = 1;

/** Document-local identifier. Validated in schema as ^[A-Za-z][A-Za-z0-9_-]*$. */
export type StudioId = string;

export type StudioDocumentContent = {
  readonly schemaVersion: StudioDocumentSchemaVersion;
  readonly kind: 'studio-document';
  readonly projectSlug: string;
  readonly durationInFrames: number;
  readonly scenes: readonly StudioScene[];
  readonly tracks: readonly StudioTrack[];
  readonly clips: readonly StudioClip[];
  readonly overlays: readonly StudioOverlay[];
  readonly transitions: readonly StudioTransition[];
  readonly audio: readonly StudioAudio[];
  /** Optional for backward compatibility; absent in pre-voiceover documents. */
  readonly voiceovers?: readonly StudioVoiceover[];
  /** Optional scene image-generation planning metadata (backward compatible). */
  readonly imagePlans?: readonly StudioImagePlan[];
};

export type StudioDocument = StudioDocumentContent & {
  readonly revision: number;
};

export type StudioScene = {
  readonly id: StudioId;
  readonly component: string;
  readonly slot?: string;
  readonly title: string;
  readonly durationInFrames: number;
  readonly props: Readonly<Record<string, unknown>>;
  readonly notes?: string;
  readonly sourceSceneId?: string;
  readonly animation?: StudioSceneAnimation;
};

export type StudioTrack = {
  readonly id: StudioId;
  readonly kind: 'video' | 'overlay' | 'audio';
  readonly name: string;
  readonly order: number;
  readonly locked: boolean;
  readonly hidden: boolean;
  readonly muted: boolean;
};

export type StudioClip = {
  readonly id: StudioId;
  readonly trackId: StudioId;
  readonly kind: 'scene' | 'overlay' | 'audio';
  readonly refId: StudioId;
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly sourceStartFrame: number;
};

type StudioOverlayBase = {
  readonly id: StudioId;
  readonly durationInFrames: number;
  readonly position: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly opacity?: number;
};

export type StudioOverlay =
  | (StudioOverlayBase & {
      readonly kind: 'text';
      readonly text: string;
      readonly style?: {
        readonly color?: string;
        readonly fontSize?: number;
        readonly align?: 'left' | 'center' | 'right';
      };
    })
  | (StudioOverlayBase & {
      readonly kind: 'image';
      readonly src: string;
      readonly alt: string;
    })
  | (StudioOverlayBase & {
      readonly kind: 'shape';
      readonly shape: 'rectangle' | 'rounded-rectangle' | 'ellipse' | 'line';
      readonly color?: string;
    });

export type StudioAnimationEffect = 'none' | 'fade' | 'slide' | 'scale' | 'zoom';

export type StudioAnimationDirection = 'left' | 'right' | 'up' | 'down';

export type StudioAnimationEasing =
  | 'linear'
  | 'ease-in'
  | 'ease-out'
  | 'ease-in-out';

export type StudioSceneAnimation = {
  readonly entrance?: StudioAnimationEffect;
  readonly exit?: StudioAnimationEffect;
  readonly durationInFrames?: number;
  readonly easing?: StudioAnimationEasing;
  readonly direction?: StudioAnimationDirection;
  readonly delayInFrames?: number;
};

export type StudioTransitionKind =
  | 'fade'
  | 'crossfade'
  | 'fade-black'
  | 'fade-through-black'
  | 'slide'
  | 'wipe'
  | 'cut'
  | 'none';

export type StudioResolvedTransitionKind =
  | 'fade'
  | 'crossfade'
  | 'fade-black'
  | 'slide'
  | 'wipe'
  | 'cut';

export type StudioTransition = {
  readonly id: StudioId;
  readonly clipId: StudioId;
  readonly edge: 'in' | 'out';
  readonly kind: StudioTransitionKind;
  readonly durationInFrames: number;
  readonly direction?: StudioAnimationDirection;
  readonly easing?: StudioAnimationEasing;
};

export type StudioAudio = {
  readonly id: StudioId;
  readonly src: string;
  readonly durationInFrames: number;
  readonly title?: string;
  readonly volume?: number;
  readonly fadeInFrames?: number;
  readonly fadeOutFrames?: number;
  readonly loop?: boolean;
};

export type StudioVoiceoverStatus = 'draft' | 'ready' | 'failed';

/**
 * Narration metadata for one or more scenes. Generated audio playback lives in
 * the standard StudioAudio definition plus its audio track/clip so Audio
 * Studio, timeline editing, preview, and Remotion export reuse one path.
 */
export type StudioVoiceover = {
  readonly id: StudioId;
  readonly text: string;
  readonly provider: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly pitch: number;
  readonly sceneIds: readonly StudioId[];
  readonly status: StudioVoiceoverStatus;
  readonly audioId?: StudioId;
  readonly audioAssetPath?: string;
  readonly durationInFrames?: number;
  readonly error?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly generatedAt?: string;
};

export type StudioImageStyle =
  | 'cinematic'
  | 'documentary'
  | 'educational'
  | 'explainer'
  | 'promotional'
  | 'minimal';

export type StudioImageAspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:2';

export type StudioImageFormat = 'png' | 'jpg' | 'webp';

export type StudioImagePlanStatus = 'draft' | 'ready' | 'failed';

export type StudioImageAlternativeStatus = 'pending' | 'approved' | 'rejected';

export type StudioImageAlternative = {
  readonly id: StudioId;
  readonly assetPath: string;
  readonly prompt: string;
  readonly width: number;
  readonly height: number;
  readonly format: StudioImageFormat;
  readonly provider: string;
  readonly status: StudioImageAlternativeStatus;
  readonly createdAt: string;
};

/**
 * Per-scene visual prompt and generated-image alternative metadata. Generated
 * images themselves are referenced only through project-local asset paths.
 */
export type StudioImagePlan = {
  readonly id: StudioId;
  readonly sceneId: StudioId;
  readonly prompt: string;
  readonly promptVariants: readonly string[];
  readonly style: StudioImageStyle;
  readonly aspectRatio: StudioImageAspectRatio;
  readonly width: number;
  readonly height: number;
  readonly status: StudioImagePlanStatus;
  readonly alternatives: readonly StudioImageAlternative[];
  readonly approvedAlternativeId?: StudioId;
  readonly error?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};
