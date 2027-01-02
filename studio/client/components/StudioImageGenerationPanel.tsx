import {useEffect, useRef, useState} from 'react';
import type {
  StudioImageAsset,
  StudioImageProviderStatus,
  StudioImageStatusResponse,
} from '../../shared/api';
import type {
  StudioDocumentContent,
  StudioImageAlternative,
  StudioImageAspectRatio,
  StudioImageFormat,
  StudioImagePlan,
  StudioImageStyle,
} from '../../shared/studio-document';
import {validateStudioDocumentContent} from '../../shared/studio-timeline';
import {
  STUDIO_IMAGE_ASPECT_RATIOS,
  STUDIO_IMAGE_FORMATS,
  STUDIO_IMAGE_STYLES,
  STUDIO_IMAGE_STYLE_PRESETS,
  addStudioImageAlternative,
  assignStudioImageAlternativeToScene,
  buildStudioImagePrompt,
  buildStudioImagePromptVariants,
  createStudioImagePlanDraft,
  findStudioImagePlanForScene,
  isValidStudioImagePrompt,
  markStudioImageGenerationFailed,
  removeStudioImagePlan,
  removeStudioSceneImage,
  reuseStudioProjectImageOnScene,
  setStudioImageAlternativeDecision,
  setStudioImagePromptVariants,
  updateStudioImagePlan,
} from '../../shared/studio-image-plan';
import type {ImageAssetPickerStatus} from './ImageAssetPicker';
import {StudioApiError, fetchImageStatus, generateStudioImageAsset} from '../api';

const nowIso = (): string => new Date().toISOString();

const formatLabel = (format: StudioImageFormat): string => {
  if (format === 'png') {
    return 'PNG';
  }
  if (format === 'jpg') {
    return 'JPEG';
  }
  return 'WebP';
};

const defaultStyle: StudioImageStyle = 'cinematic';
const defaultAspect: StudioImageAspectRatio = '16:9';

export const StudioImageGenerationPanel = ({
  slug,
  document,
  selectedSceneId,
  disabled,
  imageAssets,
  imageAssetStatus,
  onReloadImageAssets,
  onApplyDocument,
  onSelectScene,
  onAssetsChanged,
}: {
  readonly slug: string;
  readonly document: StudioDocumentContent;
  readonly selectedSceneId: string | null;
  readonly disabled: boolean;
  readonly imageAssets: readonly StudioImageAsset[];
  readonly imageAssetStatus: ImageAssetPickerStatus;
  readonly onReloadImageAssets: () => void;
  readonly onApplyDocument: (
    nextDocument: StudioDocumentContent,
    mergeKey: string,
  ) => void;
  readonly onSelectScene?: (sceneId: string) => void;
  readonly onAssetsChanged?: () => void;
}) => {
  const [imageStatus, setImageStatus] = useState<StudioImageStatusResponse | null>(
    null,
  );
  const [statusState, setStatusState] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [statusError, setStatusError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [providerId, setProviderId] = useState('');
  const [style, setStyle] = useState<StudioImageStyle>(defaultStyle);
  const [aspectRatio, setAspectRatio] =
    useState<StudioImageAspectRatio>(defaultAspect);
  const [width, setWidth] = useState(1024);
  const [height, setHeight] = useState(1024);
  const [format, setFormat] = useState<StudioImageFormat>('png');
  const [promptDrafts, setPromptDrafts] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [generating, setGenerating] = useState<{
    readonly sceneId: string;
    readonly controller: AbortController;
  } | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [existingAssetPath, setExistingAssetPath] = useState('');
  const [selectedAlternativeId, setSelectedAlternativeId] = useState<
    string | null
  >(null);

  const documentRef = useRef(document);
  const promptDraftsRef = useRef(promptDrafts);
  documentRef.current = document;
  promptDraftsRef.current = promptDrafts;

  const scene =
    selectedSceneId === null
      ? undefined
      : document.scenes.find((candidate) => candidate.id === selectedSceneId);
  const plan =
    selectedSceneId === null
      ? undefined
      : findStudioImagePlanForScene(document, selectedSceneId);
  const selectedProvider: StudioImageProviderStatus | undefined =
    imageStatus?.providers.find((provider) => provider.id === providerId);
  const providerReady = selectedProvider?.available === true;
  const sizes = selectedProvider?.capabilities.sizes ?? [
    {width: 1024, height: 1024},
  ];
  const supportedFormats =
    selectedProvider?.capabilities.formats ?? STUDIO_IMAGE_FORMATS;
  const currentSizeSupported = sizes.some(
    (size) => size.width === width && size.height === height,
  );
  const promptValue =
    selectedSceneId === null
      ? ''
      : (promptDrafts[selectedSceneId] ?? plan?.prompt ?? '');

  useEffect(() => {
    let cancelled = false;
    setStatusState('loading');
    setStatusError(null);
    fetchImageStatus()
      .then((response) => {
        if (cancelled) {
          return;
        }
        if (
          response === null ||
          typeof response !== 'object' ||
          !Array.isArray(response.providers)
        ) {
          setImageStatus(null);
          setStatusState('error');
          setStatusError('The image provider status response is invalid.');
          return;
        }
        setImageStatus(response);
        setStatusState('ready');
        const preferred =
          response.providers.find(
            (provider) => provider.id === response.defaultProviderId,
          ) ??
          response.providers.find((provider) => provider.available) ??
          response.providers[0];
        setProviderId(preferred?.id ?? '');
        const firstSize = preferred?.capabilities.sizes[0];
        if (firstSize !== undefined) {
          setWidth(firstSize.width);
          setHeight(firstSize.height);
        }
        const firstFormat = preferred?.capabilities.formats[0];
        if (firstFormat !== undefined) {
          setFormat(firstFormat);
        }
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return;
        }
        setImageStatus(null);
        setStatusState('error');
        setStatusError(
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Could not load image-generation provider status.',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [slug, reloadKey]);

  // Sync plan settings into the form when the scene or plan identity changes.
  useEffect(() => {
    if (selectedSceneId === null) {
      return;
    }
    const currentPlan = findStudioImagePlanForScene(
      documentRef.current,
      selectedSceneId,
    );
    if (currentPlan !== undefined) {
      setStyle(currentPlan.style);
      setAspectRatio(currentPlan.aspectRatio);
      setWidth(currentPlan.width);
      setHeight(currentPlan.height);
      return;
    }
    setStyle(defaultStyle);
    setAspectRatio(defaultAspect);
    setRowError(null);
    setMessage(null);
  }, [selectedSceneId, plan?.id]);

  // Keep dimensions/format compatible with a newly selected provider.
  useEffect(() => {
    if (selectedProvider === undefined) {
      return;
    }
    const currentPlan =
      selectedSceneId === null
        ? undefined
        : findStudioImagePlanForScene(documentRef.current, selectedSceneId);
    if (currentPlan === undefined) {
      const hasSize = selectedProvider.capabilities.sizes.some(
        (size) => size.width === width && size.height === height,
      );
      if (!hasSize && selectedProvider.capabilities.sizes[0] !== undefined) {
        setWidth(selectedProvider.capabilities.sizes[0].width);
        setHeight(selectedProvider.capabilities.sizes[0].height);
      }
    }
    if (!selectedProvider.capabilities.formats.includes(format)) {
      const nextFormat = selectedProvider.capabilities.formats[0];
      if (nextFormat !== undefined) {
        setFormat(nextFormat);
      }
    }
  }, [providerId, statusState]);

  // If the selected scene has no plan, seed preferred size/format once known.
  useEffect(() => {
    if (
      selectedSceneId === null ||
      imageStatus === null ||
      findStudioImagePlanForScene(documentRef.current, selectedSceneId) !==
        undefined
    ) {
      return;
    }
    const firstSize = sizes[0];
    if (firstSize !== undefined && !sizes.some((s) => s.width === width && s.height === height)) {
      setWidth(firstSize.width);
      setHeight(firstSize.height);
    }
  }, [selectedSceneId, imageStatus, providerId]);

  const applyCandidate = (
    candidate: StudioDocumentContent,
    mergeKey: string,
  ): boolean => {
    const validation = validateStudioDocumentContent(candidate);
    if (!validation.ok) {
      setRowError(
        validation.errors[0]?.message ?? 'Image plan edit is not valid.',
      );
      return false;
    }
    documentRef.current = candidate;
    setRowError(null);
    onApplyDocument(candidate, mergeKey);
    return true;
  };

  const ensurePlan = (
    sceneId: string,
    prompt: string,
  ): StudioImagePlan | null => {
    const current = documentRef.current;
    const existing = findStudioImagePlanForScene(current, sceneId);
    if (existing !== undefined) {
      return existing;
    }
    const created = createStudioImagePlanDraft(current, {
      sceneId,
      prompt,
      style,
      aspectRatio,
      width,
      height,
      now: nowIso(),
    });
    if (!created.ok) {
      setRowError(created.message);
      return null;
    }
    if (!applyCandidate(created.document, `imageplan:${created.plan.id}:create`)) {
      return null;
    }
    return created.plan;
  };

  const savePrompt = (sceneId: string, value: string): void => {
    if (!isValidStudioImagePrompt(value)) {
      setPromptDrafts((previous) => ({...previous, [sceneId]: value}));
      return;
    }
    const current = documentRef.current;
    const existing = findStudioImagePlanForScene(current, sceneId);
    if (existing === undefined) {
      const created = createStudioImagePlanDraft(current, {
        sceneId,
        prompt: value,
        style,
        aspectRatio,
        width,
        height,
        now: nowIso(),
      });
      if (!created.ok) {
        setRowError(created.message);
        return;
      }
      if (applyCandidate(created.document, `imageplan:${created.plan.id}:create`)) {
        setPromptDrafts((previous) => {
          const next = {...previous};
          delete next[sceneId];
          return next;
        });
      }
      return;
    }
    const updated = updateStudioImagePlan(current, existing.id, {
      prompt: value,
      now: nowIso(),
    });
    if (!updated.ok) {
      setRowError(updated.message);
      return;
    }
    if (applyCandidate(updated.document, `imageplan:${existing.id}:prompt`)) {
      setPromptDrafts((previous) => {
        const next = {...previous};
        delete next[sceneId];
        return next;
      });
    }
  };

  const updatePlanSetting = (
    patch: {
      readonly style?: StudioImageStyle;
      readonly aspectRatio?: StudioImageAspectRatio;
      readonly width?: number;
      readonly height?: number;
    },
    mergeKeySuffix: string,
  ): void => {
    if (selectedSceneId === null) {
      return;
    }
    const current = documentRef.current;
    const existing = findStudioImagePlanForScene(current, selectedSceneId);
    if (existing === undefined) {
      return;
    }
    const updated = updateStudioImagePlan(current, existing.id, {
      ...patch,
      now: nowIso(),
    });
    if (!updated.ok) {
      setRowError(updated.message);
      return;
    }
    applyCandidate(
      updated.document,
      `imageplan:${existing.id}:${mergeKeySuffix}`,
    );
  };

  const handleGeneratePromptFromScene = (): void => {
    if (scene === undefined || selectedSceneId === null) {
      return;
    }
    const prompt = buildStudioImagePrompt({
      scene,
      style,
      aspectRatio,
      variantIndex: 0,
    });
    savePrompt(selectedSceneId, prompt);
    setMessage('Generated an image prompt from the scene title and description.');
  };

  const handleGeneratePromptVariants = (): void => {
    if (scene === undefined || selectedSceneId === null) {
      return;
    }
    const variants = buildStudioImagePromptVariants({
      scene,
      style,
      aspectRatio,
    });
    const current = documentRef.current;
    const existing = findStudioImagePlanForScene(current, selectedSceneId);
    if (existing === undefined) {
      const basePrompt =
        isValidStudioImagePrompt(promptValue)
          ? promptValue
          : (variants[0] ?? buildStudioImagePrompt({scene, style, aspectRatio}));
      const created = createStudioImagePlanDraft(current, {
        sceneId: selectedSceneId,
        prompt: basePrompt,
        promptVariants: variants,
        style,
        aspectRatio,
        width,
        height,
        now: nowIso(),
      });
      if (!created.ok) {
        setRowError(created.message);
        return;
      }
      if (applyCandidate(created.document, `imageplan:${created.plan.id}:create`)) {
        setMessage(`Generated ${variants.length} alternative prompt versions.`);
      }
      return;
    }
    const updated = setStudioImagePromptVariants(
      current,
      existing.id,
      variants,
      nowIso(),
    );
    if (!updated.ok) {
      setRowError(updated.message);
      return;
    }
    if (applyCandidate(updated.document, `imageplan:${existing.id}:variants`)) {
      setMessage(`Generated ${variants.length} alternative prompt versions.`);
    }
  };

  const handleGenerateImage = async (): Promise<void> => {
    if (disabled || generating !== null || selectedSceneId === null) {
      return;
    }
    const sceneId = selectedSceneId;
    const currentPrompt = promptValue;
    if (!isValidStudioImagePrompt(currentPrompt)) {
      setRowError('Enter a valid image prompt before generating an image.');
      return;
    }
    if (selectedProvider === undefined || !selectedProvider.available) {
      setRowError(
        selectedProvider?.message ??
          'No image-generation provider is available. Prompt editing and manual image import remain usable.',
      );
      return;
    }
    if (!selectedProvider.capabilities.formats.includes(format)) {
      setRowError('Select a format supported by the image provider.');
      return;
    }
    if (
      !selectedProvider.capabilities.sizes.some(
        (size) => size.width === width && size.height === height,
      )
    ) {
      setRowError('Select dimensions supported by the image provider.');
      return;
    }
    let activePlan = ensurePlan(sceneId, currentPrompt);
    if (activePlan === null) {
      return;
    }
    if (
      activePlan.prompt !== currentPrompt ||
      activePlan.style !== style ||
      activePlan.aspectRatio !== aspectRatio ||
      activePlan.width !== width ||
      activePlan.height !== height
    ) {
      const updated = updateStudioImagePlan(documentRef.current, activePlan.id, {
        prompt: currentPrompt,
        style,
        aspectRatio,
        width,
        height,
        now: nowIso(),
      });
      if (!updated.ok) {
        setRowError(updated.message);
        return;
      }
      if (
        !applyCandidate(
          updated.document,
          `imageplan:${activePlan.id}:settings`,
        )
      ) {
        return;
      }
      activePlan = updated.plan;
    }
    const controller = new AbortController();
    setGenerating({sceneId, controller});
    setRowError(null);
    setMessage('Generating image…');
    try {
      const response = await generateStudioImageAsset(
        slug,
        {
          sceneId,
          prompt: currentPrompt,
          provider: selectedProvider.id,
          width,
          height,
          format,
        },
        controller.signal,
      );
      if (response.ok) {
        const latest = documentRef.current;
        const added = addStudioImageAlternative(latest, {
          planId: activePlan.id,
          assetPath: response.asset.path,
          prompt: currentPrompt,
          width: response.width,
          height: response.height,
          format: response.format,
          provider: response.provider,
          now: nowIso(),
        });
        if (!added.ok) {
          setRowError(added.message);
        } else {
          const newAlternative =
            added.plan.alternatives[added.plan.alternatives.length - 1];
          if (
            applyCandidate(
              added.document,
              `imageplan:${activePlan.id}:alternative:${newAlternative?.id ?? 'new'}`,
            )
          ) {
            if (newAlternative !== undefined) {
              setSelectedAlternativeId(newAlternative.id);
            }
            setMessage(
              `Generated image alternative (${response.width}×${response.height} ${formatLabel(response.format)}).`,
            );
            onAssetsChanged?.();
          }
        }
      } else if (response.code === 'IMAGE_CANCELLED') {
        setMessage('Image generation cancelled.');
      } else {
        setRowError(response.message);
        const latest = documentRef.current;
        const failed = markStudioImageGenerationFailed(
          latest,
          activePlan.id,
          response.message,
          nowIso(),
        );
        if (failed.ok && failed.document !== latest) {
          applyCandidate(
            failed.document,
            `imageplan:${activePlan.id}:failed`,
          );
        }
      }
    } catch (caught: unknown) {
      const cancelled =
        (caught instanceof StudioApiError &&
          caught.code === 'REQUEST_CANCELLED') ||
        (caught instanceof Error && caught.name === 'AbortError') ||
        controller.signal.aborted;
      if (cancelled) {
        setMessage('Image generation cancelled.');
      } else {
        const errorMessage =
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Image generation failed safely.';
        setRowError(errorMessage);
        const latest = documentRef.current;
        const failed = markStudioImageGenerationFailed(
          latest,
          activePlan.id,
          errorMessage,
          nowIso(),
        );
        if (failed.ok && failed.document !== latest) {
          applyCandidate(failed.document, `imageplan:${activePlan.id}:failed`);
        }
      }
    } finally {
      setGenerating((current) =>
        current?.controller === controller ? null : current,
      );
    }
  };

  const handleDecision = (
    alternative: StudioImageAlternative,
    decision: 'approved' | 'rejected' | 'pending',
  ): void => {
    if (plan === undefined) {
      return;
    }
    const result = setStudioImageAlternativeDecision(documentRef.current, {
      planId: plan.id,
      alternativeId: alternative.id,
      decision,
      now: nowIso(),
    });
    if (!result.ok) {
      setRowError(result.message);
      return;
    }
    if (
      applyCandidate(
        result.document,
        `imageplan:${plan.id}:alternative:${alternative.id}:${decision}`,
      )
    ) {
      setMessage(
        decision === 'approved'
          ? 'Approved image alternative.'
          : decision === 'rejected'
            ? 'Rejected image alternative.'
            : 'Reset image alternative.',
      );
    }
  };

  const handleAssignAlternative = (
    alternative: StudioImageAlternative,
  ): void => {
    if (plan === undefined) {
      return;
    }
    const result = assignStudioImageAlternativeToScene(documentRef.current, {
      planId: plan.id,
      alternativeId: alternative.id,
      now: nowIso(),
    });
    if (!result.ok) {
      setRowError(result.message);
      return;
    }
    if (
      applyCandidate(
        result.document,
        `imageplan:${plan.id}:assign:${alternative.id}`,
      )
    ) {
      setMessage('Assigned the approved image to this scene.');
    }
  };

  const handleReuseExisting = (): void => {
    if (selectedSceneId === null) {
      return;
    }
    const assetPath =
      existingAssetPath !== ''
        ? existingAssetPath
        : (imageAssets[0]?.path ?? '');
    if (assetPath === '') {
      setRowError('No local project image is available to reuse.');
      return;
    }
    const result = reuseStudioProjectImageOnScene(documentRef.current, {
      sceneId: selectedSceneId,
      assetPath,
      now: nowIso(),
    });
    if (!result.ok) {
      setRowError(result.message);
      return;
    }
    if (applyCandidate(result.document, `imageplan:${selectedSceneId}:reuse`)) {
      setMessage('Assigned an existing project image to this scene.');
    }
  };

  const handleRemoveSceneImage = (): void => {
    if (selectedSceneId === null) {
      return;
    }
    const result = removeStudioSceneImage(documentRef.current, {
      sceneId: selectedSceneId,
      now: nowIso(),
    });
    if (!result.ok) {
      setRowError(result.message);
      return;
    }
    if (applyCandidate(result.document, `imageplan:${selectedSceneId}:remove-scene`)) {
      setMessage('Removed the image scene safely. Other scenes are preserved.');
    }
  };

  const handleRemovePlan = (): void => {
    if (plan === undefined) {
      return;
    }
    const result = removeStudioImagePlan(documentRef.current, plan.id);
    if (!result.ok) {
      setRowError(result.message);
      return;
    }
    if (applyCandidate(result.document, `imageplan:${plan.id}:delete`)) {
      setPromptDrafts((previous) => {
        const next = {...previous};
        if (selectedSceneId !== null) {
          delete next[selectedSceneId];
        }
        return next;
      });
      setMessage('Deleted image plan metadata for this scene.');
    }
  };

  const isImageScene = scene?.component === 'image';
  const noProviderAvailable =
    statusState === 'ready' &&
    imageStatus !== null &&
    imageStatus.availableProviderIds.length === 0;
  const currentImageSrc =
    isImageScene && typeof scene?.props.src === 'string' ? scene.props.src : null;

  return (
    <div className="studio-voiceover studio-image-generation">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Image studio</p>
          <h3>AI image generation &amp; visual prompts</h3>
        </div>
        <div className="badge-row">
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={disabled || statusState === 'loading'}
            onClick={() => setReloadKey((value) => value + 1)}
          >
            Refresh image providers
          </button>
        </div>
      </div>

      {statusState === 'loading' ? (
        <p className="editor-field__hint" role="status">
          Checking available image-generation providers…
        </p>
      ) : null}
      {statusState === 'error' ? (
        <p className="editor-field__error" role="alert">
          {statusError ?? 'Could not load image providers.'}
        </p>
      ) : null}
      {noProviderAvailable ? (
        <p className="editor-field__hint" role="status">
          {imageStatus?.message ??
            'No image-generation provider is configured. You can still edit prompts and import images manually through the Asset Manager.'}
        </p>
      ) : null}
      {statusState === 'ready' && imageStatus !== null && !noProviderAvailable ? (
        <p className="editor-field__hint">{imageStatus.message}</p>
      ) : null}

      {document.scenes.length > 0 ? (
        <div className="editor-form-grid studio-voiceover__settings">
          <div className="editor-field">
            <label htmlFor="image-scene-select">Scene</label>
            <select
              id="image-scene-select"
              className="editor-input"
              value={selectedSceneId ?? ''}
              disabled={disabled}
              onChange={(event) => onSelectScene?.(event.target.value)}
            >
              {document.scenes.map((entry, index) => (
                <option key={entry.id} value={entry.id}>
                  {index + 1}. {entry.title} ({entry.component})
                </option>
              ))}
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="image-provider-select">Image provider</label>
            <select
              id="image-provider-select"
              className="editor-input"
              value={providerId}
              disabled={disabled}
              onChange={(event) => {
                const nextProvider = imageStatus?.providers.find(
                  (provider) => provider.id === event.target.value,
                );
                setProviderId(nextProvider?.id ?? '');
                const firstSize = nextProvider?.capabilities.sizes[0];
                if (firstSize !== undefined) {
                  setWidth(firstSize.width);
                  setHeight(firstSize.height);
                }
                const firstFormat = nextProvider?.capabilities.formats[0];
                if (firstFormat !== undefined) {
                  setFormat(firstFormat);
                }
              }}
            >
              {(imageStatus?.providers ?? []).map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.label} {provider.available ? '(ready)' : '(unavailable)'}
                </option>
              ))}
              {(imageStatus?.providers ?? []).length === 0 ? (
                <option value="">No providers detected</option>
              ) : null}
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="image-style-select">Visual style</label>
            <select
              id="image-style-select"
              className="editor-input"
              value={style}
              disabled={disabled}
              onChange={(event) => {
                const nextStyle = event.target.value as StudioImageStyle;
                setStyle(nextStyle);
                updatePlanSetting({style: nextStyle}, 'style');
              }}
            >
              {STUDIO_IMAGE_STYLES.map((entry) => (
                <option key={entry} value={entry}>
                  {STUDIO_IMAGE_STYLE_PRESETS[entry].label}
                </option>
              ))}
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="image-aspect-select">Aspect ratio</label>
            <select
              id="image-aspect-select"
              className="editor-input"
              value={aspectRatio}
              disabled={disabled}
              onChange={(event) => {
                const nextAspect = event.target.value as StudioImageAspectRatio;
                setAspectRatio(nextAspect);
                updatePlanSetting({aspectRatio: nextAspect}, 'aspect');
              }}
            >
              {STUDIO_IMAGE_ASPECT_RATIOS.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="image-size-select">Dimensions</label>
            <select
              id="image-size-select"
              className="editor-input"
              value={`${width}x${height}`}
              disabled={disabled}
              onChange={(event) => {
                const [nextWidthRaw, nextHeightRaw] = event.target.value.split('x');
                const nextWidth = Number(nextWidthRaw);
                const nextHeight = Number(nextHeightRaw);
                if (
                  !Number.isInteger(nextWidth) ||
                  !Number.isInteger(nextHeight)
                ) {
                  return;
                }
                setWidth(nextWidth);
                setHeight(nextHeight);
                updatePlanSetting(
                  {width: nextWidth, height: nextHeight},
                  'dimensions',
                );
              }}
            >
              {!currentSizeSupported ? (
                <option value={`${width}x${height}`}>
                  {width}×{height} (not supported by provider)
                </option>
              ) : null}
              {sizes.map((size) => (
                <option
                  key={`${size.width}x${size.height}`}
                  value={`${size.width}x${size.height}`}
                >
                  {size.width}×{size.height}
                </option>
              ))}
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="image-format-select">Format</label>
            <select
              id="image-format-select"
              className="editor-input"
              value={format}
              disabled={disabled}
              onChange={(event) => {
                setFormat(event.target.value as StudioImageFormat);
              }}
            >
              {STUDIO_IMAGE_FORMATS.filter((entry) =>
                supportedFormats.includes(entry),
              ).map((entry) => (
                <option key={entry} value={entry}>
                  {formatLabel(entry)}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}

      {selectedProvider !== undefined && !selectedProvider.available ? (
        <p className="editor-field__hint" role="status">
          {selectedProvider.message}
        </p>
      ) : null}

      {scene !== undefined && selectedSceneId !== null ? (
        <>
          <div className="studio-audio__sources">
            <div className="editor-field">
              <label htmlFor="image-prompt-textarea">
                Image prompt for “{scene.title}”
              </label>
              <textarea
                id="image-prompt-textarea"
                className="editor-input studio-voiceover__textarea"
                rows={4}
                value={promptValue}
                disabled={disabled}
                placeholder="Describe the image for this scene…"
                onChange={(event) =>
                  savePrompt(selectedSceneId, event.target.value)
                }
              />
            </div>
            <div className="badge-row studio-voiceover__actions">
              <button
                type="button"
                className="button button--ghost studio-timeline__tiny"
                disabled={disabled}
                onClick={handleGeneratePromptFromScene}
              >
                Generate prompt from scene
              </button>
              <button
                type="button"
                className="button button--ghost studio-timeline__tiny"
                disabled={disabled}
                onClick={handleGeneratePromptVariants}
              >
                Alternative prompts
              </button>
              {generating === null ? (
                <button
                  type="button"
                  className="button button--ghost studio-timeline__tiny"
                  disabled={disabled || !providerReady || !isValidStudioImagePrompt(promptValue)}
                  onClick={() => void handleGenerateImage()}
                >
                  {plan !== undefined && plan.alternatives.length > 0
                    ? 'Regenerate / add alternative'
                    : 'Generate image'}
                </button>
              ) : (
                <button
                  type="button"
                  className="button button--ghost studio-timeline__tiny timeline-danger"
                  onClick={() => generating.controller.abort()}
                >
                  Cancel generation
                </button>
              )}
              {plan !== undefined ? (
                <button
                  type="button"
                  className="button button--ghost studio-timeline__tiny timeline-danger"
                  disabled={disabled || generating !== null}
                  onClick={handleRemovePlan}
                >
                  Delete plan
                </button>
              ) : null}
            </div>
            <p className="editor-field__hint">
              Prompt generation is local and separate from image generation.
              Clicking Generate image sends only the prompt and selected
              dimensions to the configured server-side provider.
            </p>
          </div>

          {plan !== undefined && plan.promptVariants.length > 0 ? (
            <div className="studio-audio__sources">
              <p className="panel__eyebrow">Prompt alternatives</p>
              <ul className="studio-overlays__list">
                {plan.promptVariants.map((variant, index) => (
                  <li key={`${plan.id}-variant-${index}`}>
                    <div className="studio-voiceover__row">
                      <p className="editor-field__hint">{variant}</p>
                      <div className="badge-row">
                        <button
                          type="button"
                          className="button button--ghost studio-timeline__tiny"
                          disabled={disabled}
                          onClick={() =>
                            savePrompt(selectedSceneId, variant)
                          }
                        >
                          Use prompt {index + 1}
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {message !== null ? (
            <p className="editor-field__hint" role="status">
              {message}
            </p>
          ) : null}
          {rowError !== null ? (
            <p className="editor-field__error" role="alert">
              {rowError}
            </p>
          ) : null}

          <div className="studio-audio__sources">
            <p className="panel__eyebrow">Generated alternatives</p>
            {plan === undefined || plan.alternatives.length === 0 ? (
              <p className="editor-field__hint">
                No generated images for this scene yet. Generate an image with a
                configured provider, or import/reuse local project images below.
              </p>
            ) : (
              <ul className="studio-image-generation__grid">
                {plan.alternatives.map((alternative) => {
                  const isSelected = alternative.id === selectedAlternativeId;
                  return (
                    <li key={alternative.id}>
                      <div
                        className={`studio-voiceover__row ${
                          isSelected ? 'studio-overlays__item--active' : ''
                        }`}
                      >
                        <button
                          type="button"
                          className="studio-image-generation__preview-button"
                          aria-pressed={isSelected}
                          onClick={() =>
                            setSelectedAlternativeId(
                              isSelected ? null : alternative.id,
                            )
                          }
                        >
                          <img
                            src={`/${alternative.assetPath}`}
                            alt={`Generated alternative ${alternative.id}`}
                            loading="lazy"
                            className="studio-image-generation__image"
                          />
                        </button>
                        <div className="badge-row">
                          <span className="chip">
                            {alternative.width}×{alternative.height}{' '}
                            {formatLabel(alternative.format)}
                          </span>
                          <span className="chip">{alternative.provider}</span>
                          <span className="chip">
                            {alternative.status}
                          </span>
                        </div>
                        <p className="editor-field__hint">
                          {alternative.prompt}
                        </p>
                        <div className="badge-row studio-voiceover__actions">
                          <button
                            type="button"
                            className="button button--ghost studio-timeline__tiny"
                            disabled={
                              disabled ||
                              generating !== null ||
                              alternative.status === 'approved'
                            }
                            onClick={() =>
                              handleDecision(alternative, 'approved')
                            }
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="button button--ghost studio-timeline__tiny"
                            disabled={
                              disabled ||
                              generating !== null ||
                              alternative.status === 'rejected'
                            }
                            onClick={() =>
                              handleDecision(alternative, 'rejected')
                            }
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            className="button button--ghost studio-timeline__tiny"
                            disabled={
                              disabled ||
                              generating !== null ||
                              alternative.status === 'approved'
                            }
                            onClick={() =>
                              handleDecision(alternative, 'pending')
                            }
                          >
                            Reset
                          </button>
                          <button
                            type="button"
                            className="button button--ghost studio-timeline__tiny"
                            disabled={
                              disabled ||
                              generating !== null ||
                              alternative.status !== 'approved' ||
                              plan.approvedAlternativeId !== alternative.id ||
                              !isImageScene
                            }
                            title={
                              isImageScene
                                ? undefined
                                : 'Select an Image scene to assign an approved image.'
                            }
                            onClick={() => handleAssignAlternative(alternative)}
                          >
                            Assign to scene
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="studio-audio__sources studio-image-generation__scene-assignment">
            <p className="panel__eyebrow">Scene image assignment</p>
            <p className="editor-field__hint">
              Current scene type: <strong>{scene.component}</strong>
              {currentImageSrc !== null ? (
                <>
                  {' '}· current image: <code>{currentImageSrc}</code>
                </>
              ) : (
                ' · image assignment requires an Image scene.'
              )}
            </p>
            <div className="editor-form-grid">
              <div className="editor-field">
                <label htmlFor="image-reuse-select">Reuse existing project image</label>
                <select
                  id="image-reuse-select"
                  className="editor-input"
                  value={existingAssetPath}
                  disabled={
                    disabled ||
                    imageAssetStatus === 'loading' ||
                    imageAssets.length === 0
                  }
                  onChange={(event) =>
                    setExistingAssetPath(event.target.value)
                  }
                >
                  <option value="">
                    {imageAssets.length === 0
                      ? 'No local images discovered'
                      : 'Choose a project image…'}
                  </option>
                  {imageAssets.map((asset) => (
                    <option key={asset.path} value={asset.path}>
                      {asset.relativePath}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="badge-row studio-voiceover__actions">
              <button
                type="button"
                className="button button--ghost studio-timeline__tiny"
                disabled={
                  disabled ||
                  !isImageScene ||
                  imageAssets.length === 0
                }
                onClick={handleReuseExisting}
              >
                Assign existing image
              </button>
              <button
                type="button"
                className="button button--ghost studio-timeline__tiny"
                disabled={disabled}
                onClick={onReloadImageAssets}
              >
                Refresh project images
              </button>
              <button
                type="button"
                className="button button--ghost studio-timeline__tiny timeline-danger"
                disabled={disabled || !isImageScene}
                title={
                  isImageScene
                    ? 'Removes this Image scene and its clip while preserving other scenes.'
                    : 'Only Image scenes can be removed from the image panel.'
                }
                onClick={handleRemoveSceneImage}
              >
                Remove image scene
              </button>
            </div>
          </div>
        </>
      ) : (
        <p className="editor-field__hint" role="status">
          Select a scene to plan an image prompt.
        </p>
      )}
    </div>
  );
};
