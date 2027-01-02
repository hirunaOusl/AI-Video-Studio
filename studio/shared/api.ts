import type {
  StudioDocument,
  StudioDocumentContent,
  StudioImageFormat,
} from './studio-document';
import type {
  StudioExportAspectRatio,
  StudioExportResolution,
} from './studio-render';

export type StudioHealthResponse = {
  readonly status: 'ok';
  readonly service: 'ai-video-studio';
  readonly readOnly: true;
};

export type StudioProjectSummary = {
  readonly slug: string;
  readonly title: string;
  readonly description?: string;
  readonly template: string;
  readonly style: string;
  readonly compositionId: string;
  readonly planKind: 'script' | 'scenePlan';
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: string;
  readonly durationInFrames: number;
  readonly durationSeconds: number;
  readonly sceneCount: number;
  readonly valid: true;
  readonly errors: readonly string[];
  readonly previewAvailable: boolean;
  readonly hasStudioDocument: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type StudioInvalidProjectSummary = {
  readonly slug: string;
  readonly valid: false;
  readonly errors: readonly string[];
  readonly previewAvailable: false;
};

export type StudioProjectsResponse = {
  readonly projects: readonly StudioProjectSummary[];
  readonly invalidProjects: readonly StudioInvalidProjectSummary[];
  readonly registry: {
    readonly upToDate: boolean;
  };
};

export type StudioValidationStatus = {
  readonly slug: string;
  readonly valid: boolean;
  readonly errors: readonly string[];
};

export type StudioProjectCreateRequest = {
  readonly slug: string;
  readonly title: string;
  readonly description?: string;
  readonly template?: string;
  readonly style?: string;
  readonly aspectRatio?: string;
  readonly resolution?: string;
  readonly fps?: number;
};

export type StudioProjectRenameRequest = {
  readonly newSlug?: string;
  readonly title?: string;
};

export type StudioProjectDuplicateRequest = {
  readonly newSlug: string;
  readonly newTitle: string;
};

export type StudioProjectDeleteRequest = {
  readonly confirmSlug: string;
};

export type StudioProjectMutationResponse = {
  readonly project: StudioProjectSummary;
  readonly registrySynced: boolean;
  readonly backupPath?: string;
};

export type StudioProjectDeleteResponse = {
  readonly deletedSlug: string;
  readonly registrySynced: boolean;
  readonly backupPath: string;
};

export type StudioProjectRegistrySyncResponse = {
  readonly synchronized: boolean;
  readonly wrote: boolean;
  readonly validProjectCount: number;
  readonly invalidProjectCount: number;
};

export type StudioProjectDetailResponse =
  | {
      readonly valid: true;
      readonly project: StudioProjectSummary;
      readonly validation: StudioValidationStatus;
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly errors: readonly string[];
      readonly validation: StudioValidationStatus;
    };

export type StudioSceneMetadata = {
  readonly id: string;
  readonly component: string;
  readonly slot: string;
  readonly title: string;
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly notes?: string;
};

export type StudioScenesResponse =
  | {
      readonly valid: true;
      readonly slug: string;
      readonly title: string;
      readonly template: string;
      readonly style: string;
      readonly compositionId: string;
      readonly planKind: 'script' | 'scenePlan';
      readonly fps: number;
      readonly width: number;
      readonly height: number;
      readonly durationInFrames: number;
      readonly durationSeconds: number;
      readonly scenes: readonly StudioSceneMetadata[];
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly errors: readonly string[];
    };

export type StudioImageAsset = {
  readonly path: string;
  readonly relativePath: string;
  readonly name: string;
};

export type StudioProjectAssetsResponse = {
  readonly slug: string;
  readonly assets: readonly StudioImageAsset[];
};

export type StudioAudioAsset = {
  readonly path: string;
  readonly relativePath: string;
  readonly name: string;
};

export type StudioProjectAudioAssetsResponse = {
  readonly slug: string;
  readonly assets: readonly StudioAudioAsset[];
};

export type StudioAssetKind = 'image' | 'audio';

export type StudioAssetImportRequest = {
  readonly kind: StudioAssetKind;
  readonly fileName: string;
  readonly dataBase64: string;
  readonly targetPath?: string;
};

export type StudioAssetImportResponse = {
  readonly slug: string;
  readonly kind: StudioAssetKind;
  readonly asset: {
    readonly path: string;
    readonly relativePath: string;
    readonly name: string;
    readonly sizeBytes: number;
  };
  readonly replaced: boolean;
};

export type StudioAssetRemovalRequest = {
  readonly kind: StudioAssetKind;
  readonly path: string;
};

export type StudioAssetRemovalResponse = {
  readonly slug: string;
  readonly kind: StudioAssetKind;
  readonly removedPath: string;
};

export type StudioAiStatus = {
  readonly configured: boolean;
  readonly available: boolean;
  readonly status:
    | 'ready'
    | 'api-key-missing'
    | 'config-missing'
    | 'config-invalid'
    | 'unavailable';
  readonly provider: string | null;
  readonly model: string | null;
  readonly modelId: string | null;
  readonly apiKeyEnvVar: string | null;
  readonly apiKeyPresent: boolean;
  readonly message: string;
};

export type StudioDocumentResponse = {
  readonly document: StudioDocument;
  readonly revision: number;
  readonly hash: string;
};

export type StudioDocumentWriteRequest = {
  readonly content: StudioDocumentContent;
  readonly expectedRevision: number | null;
  readonly expectedHash?: string;
};

export type StudioDocumentWriteResponse = StudioDocumentResponse & {
  readonly created: boolean;
};

export type StudioPublishResponse = {
  readonly slug: string;
  readonly planKind: 'script' | 'scenePlan';
  readonly durationInFrames: number;
  readonly updatedFiles: readonly string[];
  readonly backupPath: string;
  readonly warnings: readonly string[];
};

export type StudioAiDraftGenerateRequest = {
  readonly slug: string;
  readonly title: string;
  readonly brief: string;
  readonly template?: string;
  readonly style?: string;
};

export type StudioAiDraftSceneSummary = {
  readonly id: string;
  readonly component: string;
  readonly slot: string;
  readonly title: string;
  readonly durationInFrames: number;
};

export type StudioAiDraftSummary = {
  readonly slug: string;
  readonly draftId: string;
  readonly relativeDirectory: string;
  readonly title: string;
  readonly template: string;
  readonly style: string;
  readonly compositionId: string;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: string;
  readonly durationInFrames: number;
  readonly durationSeconds: number;
  readonly sceneCount: number;
  readonly scenes: readonly StudioAiDraftSceneSummary[];
};

export type StudioAiDraftFailure = {
  readonly valid: false;
  readonly slug: string;
  readonly errors: readonly string[];
};

export type StudioAiDraftGenerateResponse =
  | {
      readonly valid: true;
      readonly slug: string;
      readonly draftId: string;
      readonly relativeDirectory: string;
      readonly summary: StudioAiDraftSummary;
    }
  | StudioAiDraftFailure;

export type StudioAiDraftInspectResponse =
  | {readonly valid: true; readonly summary: StudioAiDraftSummary}
  | StudioAiDraftFailure;

export type StudioAiDraftApproveResponse =
  | {
      readonly valid: true;
      readonly slug: string;
      readonly draftId: string;
      readonly approvalRelativePath: string;
    }
  | StudioAiDraftFailure;

export type StudioAiDraftApplyRequest = {
  readonly draftId: string;
  readonly check?: boolean;
};

export type StudioAiDraftApplyResponse =
  | {
      readonly valid: true;
      readonly slug: string;
      readonly draftId: string;
      readonly applied: boolean;
      readonly targetRelativePath: string;
      readonly registryRelativePath: string;
      readonly approvalConsumed?: boolean;
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly draftId: string | null;
      readonly applied: boolean;
      readonly errors: readonly string[];
      readonly recoveryRequired?: boolean;
    };

export type StudioExportJobStatus =
  | 'queued'
  | 'rendering'
  | 'postprocessing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type StudioExportJobPhase =
  | 'queued'
  | 'rendering'
  | 'postprocessing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type StudioExportJob = {
  readonly id: string;
  readonly projectSlug: string;
  readonly status: StudioExportJobStatus;
  readonly phase: StudioExportJobPhase;
  readonly resolution: StudioExportResolution;
  readonly aspectRatio: StudioExportAspectRatio;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly totalFrames: number;
  readonly progressPercent: number;
  readonly message: string;
  readonly error: string | null;
  readonly outputRelativePath: string | null;
  readonly outputSizeBytes: number | null;
  readonly studioRevision: number;
  readonly studioHash: string;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly updatedAt: number;
  readonly retryOfJobId: string | null;
};

export type StudioExportJobCreateRequest = {
  readonly resolution: StudioExportResolution;
  readonly aspectRatio: StudioExportAspectRatio;
  readonly fps: number;
};

export type StudioExportJobsResponse = {
  readonly jobs: readonly StudioExportJob[];
};

export type StudioExportJobResponse = {
  readonly job: StudioExportJob;
};

export type StudioApiError = {
  readonly error: string;
  readonly message: string;
};

export type StudioTtsVoice = {
  readonly id: string;
  readonly name: string;
  readonly language: string;
};

export type StudioTtsSpeedCapability = {
  readonly min: number;
  readonly max: number;
  readonly default: number;
};

export type StudioTtsPitchCapability = {
  readonly supported: boolean;
  readonly min: number;
  readonly max: number;
  readonly default: number;
};

export type StudioTtsCapabilities = {
  readonly speed: StudioTtsSpeedCapability;
  readonly pitch: StudioTtsPitchCapability;
  readonly formats: readonly string[];
  readonly maxTextLength: number;
};

export type StudioTtsProviderStatus = {
  readonly id: string;
  readonly label: string;
  readonly kind: 'local' | 'remote' | 'mock';
  readonly status:
    | 'ready'
    | 'unavailable'
    | 'api-key-missing'
    | 'config-missing'
    | 'config-invalid';
  readonly available: boolean;
  readonly message: string;
  readonly apiKeyEnvVar: string | null;
  readonly apiKeyPresent: boolean;
  readonly languages: readonly string[];
  readonly voices: readonly StudioTtsVoice[];
  readonly capabilities: StudioTtsCapabilities;
};

export type StudioTtsStatusResponse = {
  readonly providers: readonly StudioTtsProviderStatus[];
  readonly availableProviderIds: readonly string[];
  readonly defaultProviderId: string | null;
  readonly message: string;
};

export type StudioVoiceoverGenerateRequest = {
  readonly voiceoverId: string;
  readonly text: string;
  readonly provider: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly pitch: number;
};

export type StudioVoiceoverGenerateSuccess = {
  readonly ok: true;
  readonly voiceoverId: string;
  readonly provider: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly pitch: number;
  readonly asset: {
    readonly path: string;
    readonly relativePath: string;
    readonly name: string;
    readonly sizeBytes: number;
  };
  readonly format: 'wav' | 'mp3' | 'm4a' | 'aac' | 'ogg';
  readonly durationSeconds: number;
  readonly durationInFrames: number;
};

export type StudioVoiceoverGenerateFailure = {
  readonly ok: false;
  readonly voiceoverId: string;
  readonly code: string;
  readonly message: string;
};

export type StudioVoiceoverGenerateResponse =
  | StudioVoiceoverGenerateSuccess
  | StudioVoiceoverGenerateFailure;

export type StudioImageProviderSize = {
  readonly width: number;
  readonly height: number;
};

export type StudioImageCapabilities = {
  readonly sizes: readonly StudioImageProviderSize[];
  readonly formats: readonly StudioImageFormat[];
  readonly maxPromptLength: number;
};

export type StudioImageProviderStatus = {
  readonly id: string;
  readonly label: string;
  readonly kind: 'remote' | 'mock';
  readonly status:
    | 'ready'
    | 'unavailable'
    | 'api-key-missing'
    | 'config-missing'
    | 'config-invalid';
  readonly available: boolean;
  readonly message: string;
  readonly apiKeyEnvVar: string | null;
  readonly apiKeyPresent: boolean;
  readonly model: string | null;
  readonly capabilities: StudioImageCapabilities;
};

export type StudioImageStatusResponse = {
  readonly providers: readonly StudioImageProviderStatus[];
  readonly availableProviderIds: readonly string[];
  readonly defaultProviderId: string | null;
  readonly message: string;
};

export type StudioImageGenerateRequest = {
  readonly sceneId: string;
  readonly prompt: string;
  readonly provider: string;
  readonly width: number;
  readonly height: number;
  readonly format: StudioImageFormat;
};

export type StudioImageGenerateSuccess = {
  readonly ok: true;
  readonly sceneId: string;
  readonly provider: string;
  readonly width: number;
  readonly height: number;
  readonly format: StudioImageFormat;
  readonly mimeType: string;
  readonly asset: {
    readonly path: string;
    readonly relativePath: string;
    readonly name: string;
    readonly sizeBytes: number;
  };
};

export type StudioImageGenerateFailure = {
  readonly ok: false;
  readonly sceneId: string;
  readonly code: string;
  readonly message: string;
};

export type StudioImageGenerateResponse =
  | StudioImageGenerateSuccess
  | StudioImageGenerateFailure;
