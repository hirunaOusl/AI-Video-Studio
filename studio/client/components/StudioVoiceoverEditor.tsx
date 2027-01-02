import {useEffect, useRef, useState} from 'react';
import type {
  StudioTtsProviderStatus,
  StudioTtsStatusResponse,
} from '../../shared/api';
import type {
  StudioDocumentContent,
  StudioVoiceover,
} from '../../shared/studio-document';
import {validateStudioDocumentContent} from '../../shared/studio-timeline';
import {
  applyStudioVoiceoverGeneration,
  createStudioVoiceoverDraft,
  deleteStudioVoiceover,
  findPrimaryVoiceoverForScene,
  isStudioVoiceoverLocked,
  isValidStudioVoiceoverText,
  markStudioVoiceoverGenerationFailed,
  updateStudioVoiceoverDraft,
} from '../../shared/studio-voiceover';
import {fetchTtsStatus, generateStudioVoiceoverAudio} from '../api';

type VoiceoverSettingsState = {
  readonly provider: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly pitch: number;
};

const nowIso = (): string => new Date().toISOString();

const resolveVoiceoverTextError = (value: string): string | null => {
  if (value.trim().length === 0) {
    return 'Narration text cannot be empty when saving.';
  }
  if (!isValidStudioVoiceoverText(value)) {
    return 'Narration text contains unsupported characters or is too long.';
  }
  return null;
};

export const StudioVoiceoverEditor = ({
  slug,
  document,
  fps,
  disabled,
  onApplyDocument,
  onAudioAssetsChanged,
}: {
  readonly slug: string;
  readonly document: StudioDocumentContent;
  readonly fps: number;
  readonly disabled: boolean;
  readonly onApplyDocument: (
    nextDocument: StudioDocumentContent,
    mergeKey: string,
  ) => void;
  readonly onAudioAssetsChanged?: () => void;
}) => {
  const [ttsStatus, setTtsStatus] = useState<StudioTtsStatusResponse | null>(
    null,
  );
  const [statusState, setStatusState] = useState<
    'loading' | 'ready' | 'error'
  >('loading');
  const [statusError, setStatusError] = useState<string | null>(null);
  const [providerId, setProviderId] = useState<string>('');
  const [voiceId, setVoiceId] = useState<string>('');
  const [language, setLanguage] = useState<string>('en-US');
  const [speed, setSpeed] = useState<number>(1);
  const [pitch, setPitch] = useState<number>(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedSceneIds, setSelectedSceneIds] = useState<
    ReadonlySet<string>
  >(new Set());
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [generatingIds, setGeneratingIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [feedback, setFeedback] = useState<string | null>(null);

  const documentRef = useRef(document);
  const draftsRef = useRef<Readonly<Record<string, string>>>(drafts);
  const generatingRef = useRef<Set<string>>(new Set());
  const settingsRef = useRef<VoiceoverSettingsState>({
    provider: '',
    voiceId: '',
    language: 'en-US',
    speed: 1,
    pitch: 0,
  });
  documentRef.current = document;
  draftsRef.current = drafts;

  const applyProviderSelection = (
    provider: StudioTtsProviderStatus | undefined,
  ): void => {
    if (provider === undefined) {
      setProviderId('');
      setVoiceId('');
      setLanguage('en-US');
      setSpeed(1);
      setPitch(0);
      return;
    }
    const firstVoice = provider.voices[0];
    setProviderId(provider.id);
    setVoiceId(firstVoice?.id ?? '');
    setLanguage(
      provider.languages[0] ?? firstVoice?.language ?? 'en-US',
    );
    setSpeed(provider.capabilities.speed.default);
    setPitch(provider.capabilities.pitch.supported ? provider.capabilities.pitch.default : 0);
  };

  useEffect(() => {
    let cancelled = false;
    setStatusState('loading');
    setStatusError(null);
    fetchTtsStatus()
      .then((response) => {
        if (cancelled) {
          return;
        }
        if (
          response === null ||
          typeof response !== 'object' ||
          !Array.isArray(response.providers)
        ) {
          setTtsStatus(null);
          setStatusState('error');
          setStatusError('The TTS provider status response is invalid.');
          return;
        }
        setTtsStatus(response);
        setStatusState('ready');
        const preferred =
          response.providers.find(
            (provider) => provider.id === response.defaultProviderId,
          ) ??
          response.providers.find((provider) => provider.available) ??
          response.providers[0];
        applyProviderSelection(preferred);
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return;
        }
        setTtsStatus(null);
        setStatusState('error');
        setStatusError(
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Could not load TTS provider status.',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [slug, reloadKey]);

  const selectedProvider: StudioTtsProviderStatus | undefined =
    ttsStatus?.providers.find((provider) => provider.id === providerId);
  const pitchSupported = selectedProvider?.capabilities.pitch.supported ?? false;
  const providerReady = selectedProvider?.available === true;

  settingsRef.current = {
    provider: providerId !== '' ? providerId : (ttsStatus?.providers[0]?.id ?? 'windows-sapi'),
    voiceId: voiceId !== '' ? voiceId : 'default',
    language: language !== '' ? language : 'en-US',
    speed,
    pitch: pitchSupported ? pitch : 0,
  };

  const applyCandidate = (
    candidate: StudioDocumentContent,
    mergeKey: string,
  ): boolean => {
    const validation = validateStudioDocumentContent(candidate);
    if (!validation.ok) {
      setFeedback(
        validation.errors[0]?.message ?? 'Voiceover edit is not valid.',
      );
      return false;
    }
    documentRef.current = candidate;
    setFeedback(null);
    onApplyDocument(candidate, mergeKey);
    return true;
  };

  const updateLocalDocument = (nextDocument: StudioDocumentContent, mergeKey: string): boolean => {
    return applyCandidate(nextDocument, mergeKey);
  };

  const ensureDraftForScene = (
    sceneId: string,
    text: string,
  ): StudioVoiceover | null => {
    const current = documentRef.current;
    const existing = findPrimaryVoiceoverForScene(current, sceneId);
    if (existing !== undefined) {
      return existing;
    }
    const settings = settingsRef.current;
    const created = createStudioVoiceoverDraft(current, {
      sceneIds: [sceneId],
      text,
      provider: settings.provider,
      voiceId: settings.voiceId,
      language: settings.language,
      speed: settings.speed,
      pitch: settings.pitch,
      now: nowIso(),
    });
    if (!created.ok) {
      setFeedback(created.message);
      return null;
    }
    if (!updateLocalDocument(created.document, `voiceover:${created.voiceover.id}:create`)) {
      return null;
    }
    return created.voiceover;
  };

  const handleTextChange = (sceneId: string, value: string): void => {
    const current = documentRef.current;
    const existing = findPrimaryVoiceoverForScene(current, sceneId);
    if (existing !== undefined && existing.sceneIds[0] !== sceneId) {
      setFeedback('This scene shares narration with another scene.');
      return;
    }
    if (value.trim().length === 0 || value.length > 5000) {
      setDrafts((previous) => ({...previous, [sceneId]: value}));
      return;
    }
    if (existing === undefined) {
      const settings = settingsRef.current;
      const created = createStudioVoiceoverDraft(current, {
        sceneIds: [sceneId],
        text: value,
        provider: settings.provider,
        voiceId: settings.voiceId,
        language: settings.language,
        speed: settings.speed,
        pitch: settings.pitch,
        now: nowIso(),
      });
      if (!created.ok) {
        setFeedback(created.message);
        return;
      }
      if (updateLocalDocument(created.document, `voiceover:${created.voiceover.id}:create`)) {
        setDrafts((previous) => {
          const next = {...previous};
          delete next[sceneId];
          return next;
        });
      }
      return;
    }
    const updated = updateStudioVoiceoverDraft(current, existing.id, {
      text: value,
      now: nowIso(),
    });
    if (!updated.ok) {
      setFeedback(updated.message);
      return;
    }
    if (updateLocalDocument(updated.document, `voiceover:${existing.id}:text`)) {
      setDrafts((previous) => {
        const next = {...previous};
        delete next[sceneId];
        return next;
      });
    }
  };

  const generateForScenes = async (sceneIds: readonly string[]): Promise<void> => {
    if (disabled) {
      return;
    }
    const settings = settingsRef.current;
    const providerSnapshot = ttsStatus?.providers.find(
      (provider) => provider.id === settings.provider,
    );
    if (providerSnapshot === undefined || !providerSnapshot.available) {
      setFeedback(
        providerSnapshot?.message ??
          'No TTS provider is available. Narration text can still be edited.',
      );
      return;
    }
    setFeedback(null);
    for (const sceneId of sceneIds) {
      if (!documentRef.current.scenes.some((scene) => scene.id === sceneId)) {
        continue;
      }
      const currentRecord = findPrimaryVoiceoverForScene(
        documentRef.current,
        sceneId,
      );
      if (currentRecord !== undefined && currentRecord.sceneIds[0] !== sceneId) {
        setRowErrors((previous) => ({
          ...previous,
          [sceneId]: 'This scene shares narration with another scene.',
        }));
        continue;
      }
      if (
        currentRecord !== undefined &&
        (generatingRef.current.has(currentRecord.id) ||
          generatingRef.current.has(sceneId))
      ) {
        continue;
      }
      if (generatingRef.current.has(sceneId)) {
        continue;
      }
      const text =
        draftsRef.current[sceneId] ??
        currentRecord?.text ??
        '';
      if (resolveVoiceoverTextError(text) !== null) {
        setRowErrors((previous) => ({
          ...previous,
          [sceneId]: resolveVoiceoverTextError(text) ?? 'Narration text is not valid.',
        }));
        continue;
      }
      const targetRecord =
        currentRecord ?? ensureDraftForScene(sceneId, text);
      if (targetRecord === null) {
        continue;
      }
      const lockedTrack = isStudioVoiceoverLocked(
        documentRef.current,
        targetRecord,
      );
      if (lockedTrack !== undefined) {
        setRowErrors((previous) => ({
          ...previous,
          [sceneId]: `Track "${lockedTrack.name}" is locked. Unlock it before regenerating this narration.`,
        }));
        continue;
      }
      generatingRef.current.add(targetRecord.id);
      generatingRef.current.add(sceneId);
      setGeneratingIds(new Set(generatingRef.current));
      setRowErrors((previous) => {
        const next = {...previous};
        delete next[sceneId];
        delete next[targetRecord.id];
        return next;
      });
      try {
        const response = await generateStudioVoiceoverAudio(slug, {
          voiceoverId: targetRecord.id,
          text,
          provider: settings.provider,
          voiceId: settings.voiceId,
          language: settings.language,
          speed: settings.speed,
          pitch: settings.pitch,
        });
        const now = nowIso();
        if (response.ok) {
          const latest = documentRef.current;
          const applied = applyStudioVoiceoverGeneration(latest, {
            voiceoverId: targetRecord.id,
            asset: response.asset,
            durationInFrames: response.durationInFrames,
            provider: response.provider,
            voiceId: response.voiceId,
            language: response.language,
            speed: response.speed,
            pitch: response.pitch,
            generatedAt: now,
            now,
          });
          if (!applied.ok) {
            setRowErrors((previous) => ({
              ...previous,
              [sceneId]: applied.message,
            }));
            const failed = markStudioVoiceoverGenerationFailed(
              documentRef.current,
              targetRecord.id,
              applied.message,
              now,
            );
            if (failed.ok && failed.document !== documentRef.current) {
              updateLocalDocument(failed.document, `voiceover:${targetRecord.id}:failed`);
            }
          } else if (
            updateLocalDocument(
              applied.document,
              `voiceover:${targetRecord.id}:generate`,
            )
          ) {
            onAudioAssetsChanged?.();
            setDrafts((previous) => {
              const next = {...previous};
              delete next[sceneId];
              return next;
            });
          }
        } else {
          setRowErrors((previous) => ({
            ...previous,
            [sceneId]: response.message,
          }));
          const failed = markStudioVoiceoverGenerationFailed(
            documentRef.current,
            targetRecord.id,
            response.message,
            now,
          );
          if (failed.ok && failed.document !== documentRef.current) {
            updateLocalDocument(failed.document, `voiceover:${targetRecord.id}:failed`);
          }
        }
      } catch (caught: unknown) {
        const message =
          caught instanceof Error && caught.message.trim().length > 0
            ? caught.message
            : 'Voiceover generation failed safely.';
        setRowErrors((previous) => ({
          ...previous,
          [sceneId]: message,
        }));
        const failed = markStudioVoiceoverGenerationFailed(
          documentRef.current,
          targetRecord.id,
          message,
          nowIso(),
        );
        if (failed.ok && failed.document !== documentRef.current) {
          updateLocalDocument(failed.document, `voiceover:${targetRecord.id}:failed`);
        }
      } finally {
        generatingRef.current.delete(targetRecord.id);
        generatingRef.current.delete(sceneId);
        setGeneratingIds(new Set(generatingRef.current));
      }
    }
    setSelectedSceneIds(new Set());
  };

  const handleDelete = (record: StudioVoiceover, sceneId: string): void => {
    const lockedTrack = isStudioVoiceoverLocked(documentRef.current, record);
    if (lockedTrack !== undefined) {
      setRowErrors((previous) => ({
        ...previous,
        [sceneId]: `Track "${lockedTrack.name}" is locked. Unlock it before deleting this narration.`,
      }));
      return;
    }
    const result = deleteStudioVoiceover(documentRef.current, record.id);
    if (!result.ok) {
      setRowErrors((previous) => ({
        ...previous,
        [sceneId]: result.message,
      }));
      return;
    }
    if (updateLocalDocument(result.document, `voiceover:${record.id}:delete`)) {
      setDrafts((previous) => {
        const next = {...previous};
        delete next[sceneId];
        return next;
      });
      setRowErrors((previous) => {
        const next = {...previous};
        delete next[sceneId];
        delete next[record.id];
        return next;
      });
      onAudioAssetsChanged?.();
    }
  };

  const toggleSceneSelection = (sceneId: string): void => {
    setSelectedSceneIds((previous) => {
      const next = new Set(previous);
      if (next.has(sceneId)) {
        next.delete(sceneId);
      } else {
        next.add(sceneId);
      }
      return next;
    });
  };

  const orderedSceneIds = document.scenes.map((scene) => scene.id);
  const selectedInOrder = orderedSceneIds.filter((sceneId) =>
    selectedSceneIds.has(sceneId),
  );
  const noProviderAvailable =
    statusState === 'ready' &&
    ttsStatus !== null &&
    ttsStatus.availableProviderIds.length === 0;

  return (
    <div className="studio-voiceover studio-audio">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Voiceover studio</p>
          <h3>Text-to-speech narration</h3>
        </div>
        <div className="badge-row">
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={disabled || statusState === 'loading'}
            onClick={() => setReloadKey((value) => value + 1)}
          >
            Refresh TTS providers
          </button>
        </div>
      </div>

      {statusState === 'loading' ? (
        <p className="editor-field__hint" role="status">
          Checking available TTS providers…
        </p>
      ) : null}
      {statusState === 'error' ? (
        <p className="editor-field__error" role="alert">
          {statusError ?? 'Could not load TTS providers.'}
        </p>
      ) : null}
      {noProviderAvailable ? (
        <p className="editor-field__hint" role="status">
          {ttsStatus?.message ??
            'No TTS provider is available. Narration text can still be edited and saved.'}
        </p>
      ) : null}
      {statusState === 'ready' && ttsStatus !== null && !noProviderAvailable ? (
        <p className="editor-field__hint">
          {ttsStatus.message}
        </p>
      ) : null}

      {ttsStatus !== null && ttsStatus.providers.length > 0 ? (
        <div className="editor-form-grid studio-voiceover__settings">
          <div className="editor-field">
            <label htmlFor="voiceover-provider">Provider</label>
            <select
              id="voiceover-provider"
              className="editor-input"
              value={providerId}
              disabled={disabled}
              onChange={(event) => {
                const nextProvider = ttsStatus.providers.find(
                  (provider) => provider.id === event.target.value,
                );
                applyProviderSelection(nextProvider);
              }}
            >
              {ttsStatus.providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.label} {provider.available ? '(ready)' : '(unavailable)'}
                </option>
              ))}
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="voiceover-voice">Voice</label>
            <select
              id="voiceover-voice"
              className="editor-input"
              value={voiceId}
              disabled={disabled || selectedProvider === undefined || selectedProvider.voices.length === 0}
              onChange={(event) => {
                const nextVoiceId = event.target.value;
                setVoiceId(nextVoiceId);
                const voice = selectedProvider?.voices.find(
                  (candidate) => candidate.id === nextVoiceId,
                );
                if (voice !== undefined) {
                  setLanguage(voice.language);
                }
              }}
            >
              {selectedProvider !== undefined && selectedProvider.voices.length > 0 ? (
                selectedProvider.voices.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.name} ({voice.language})
                  </option>
                ))
              ) : (
                <option value="">No voices available</option>
              )}
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="voiceover-language">Language</label>
            <select
              id="voiceover-language"
              className="editor-input"
              value={language}
              disabled={disabled || selectedProvider === undefined || selectedProvider.languages.length === 0}
              onChange={(event) => setLanguage(event.target.value)}
            >
              {(selectedProvider?.languages.length ?? 0) > 0 ? (
                selectedProvider?.languages.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))
              ) : (
                <option value="en-US">en-US</option>
              )}
            </select>
          </div>
          <div className="editor-field">
            <label htmlFor="voiceover-speed">Speed</label>
            <input
              id="voiceover-speed"
              className="editor-input"
              type="number"
              min={selectedProvider?.capabilities.speed.min ?? 0.5}
              max={selectedProvider?.capabilities.speed.max ?? 2}
              step={0.05}
              value={speed}
              disabled={disabled || selectedProvider === undefined}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (!Number.isFinite(value)) {
                  return;
                }
                const min = selectedProvider?.capabilities.speed.min ?? 0.5;
                const max = selectedProvider?.capabilities.speed.max ?? 2;
                setSpeed(Math.min(max, Math.max(min, value)));
              }}
            />
          </div>
          <div className="editor-field">
            <label htmlFor="voiceover-pitch">Pitch (semitones)</label>
            <input
              id="voiceover-pitch"
              className="editor-input"
              type="number"
              min={-12}
              max={12}
              step={1}
              value={pitchSupported ? pitch : 0}
              disabled={disabled || !pitchSupported}
              title={
                pitchSupported
                  ? undefined
                  : 'The selected provider does not support pitch adjustment.'
              }
              onChange={(event) => {
                const value = Number(event.target.value);
                if (!Number.isFinite(value)) {
                  return;
                }
                setPitch(Math.min(12, Math.max(-12, value)));
              }}
            />
          </div>
        </div>
      ) : null}

      {selectedProvider !== undefined && !selectedProvider.available ? (
        <p className="editor-field__hint" role="status">
          {selectedProvider.message}
        </p>
      ) : null}
      {feedback !== null ? (
        <p className="editor-field__error" role="alert">
          {feedback}
        </p>
      ) : null}

      <div className="studio-audio__sources">
        <p className="editor-field__hint">
          Write narration per scene, then generate, regenerate, preview, or
          delete the narration. Generated audio is saved as a project audio asset
          and added to the timeline on its own audio track, aligned with the
          scene start.
        </p>
        <div className="badge-row">
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={
              disabled ||
              !providerReady ||
              selectedInOrder.length === 0 ||
              generatingIds.size > 0
            }
            onClick={() => void generateForScenes(selectedInOrder)}
          >
            Generate selected ({selectedInOrder.length})
          </button>
        </div>
      </div>

      <ol className="studio-overlays__list studio-voiceover__list">
        {document.scenes.map((scene, index) => {
          const record = findPrimaryVoiceoverForScene(document, scene.id);
          const isSharedNonPrimary =
            record !== undefined && record.sceneIds[0] !== scene.id;
          const displayText = isSharedNonPrimary
            ? record.text
            : drafts[scene.id] ?? record?.text ?? '';
          const isGeneratingScene =
            generatingIds.has(scene.id) ||
            (record !== undefined && generatingIds.has(record.id));
          const lockedTrack =
            record === undefined
              ? undefined
              : isStudioVoiceoverLocked(document, record);
          const rowError =
            rowErrors[scene.id] ??
            (record !== undefined ? rowErrors[record.id] : undefined) ??
            (record?.status === 'failed' ? record.error : undefined) ??
            null;
          const statusLabel = isGeneratingScene
            ? 'Generating…'
            : record === undefined
              ? 'No narration'
              : record.status === 'ready'
                ? `Ready${record.durationInFrames !== undefined && fps > 0 ? ` · ${(record.durationInFrames / fps).toFixed(1)}s` : ''}`
                : record.status === 'failed'
                  ? 'Failed'
                  : 'Draft';
          const canEdit = !disabled && !isSharedNonPrimary && !isGeneratingScene;
          return (
            <li key={scene.id}>
              <div
                className={`studio-voiceover__row ${
                  record?.id !== undefined && generatingIds.has(record.id)
                    ? 'studio-overlays__item--active'
                    : ''
                }`}
              >
                <div className="studio-voiceover__row-header">
                  <label className="editor-checkbox">
                    <input
                      type="checkbox"
                      checked={selectedSceneIds.has(scene.id)}
                      disabled={disabled || isSharedNonPrimary || isGeneratingScene}
                      onChange={() => toggleSceneSelection(scene.id)}
                    />
                    <span>
                      <span className="mono">{index + 1}.</span> {scene.title}
                    </span>
                  </label>
                  <span className="chip">{statusLabel}</span>
                </div>
                {isSharedNonPrimary ? (
                  <p className="editor-field__hint">
                    Covered by narration for scene{' '}
                    {record?.sceneIds[0] ?? 'unknown'}. Edit it there.
                  </p>
                ) : (
                  <textarea
                    className="editor-input studio-voiceover__textarea"
                    rows={3}
                    aria-label={`Narration text for ${scene.title}`}
                    value={displayText}
                    disabled={!canEdit}
                    placeholder="Write the voiceover narration for this scene…"
                    onChange={(event) =>
                      handleTextChange(scene.id, event.target.value)
                    }
                  />
                )}
                {rowError !== null ? (
                  <p className="editor-field__error" role="alert">
                    {rowError}
                  </p>
                ) : null}
                {lockedTrack !== undefined ? (
                  <p className="editor-field__hint">
                    Audio track “{lockedTrack.name}” is locked; unlock it in the
                    timeline before regenerating or deleting.
                  </p>
                ) : null}
                <div className="badge-row studio-voiceover__actions">
                  <button
                    type="button"
                    className="button button--ghost studio-timeline__tiny"
                    disabled={
                      disabled ||
                      !providerReady ||
                      isSharedNonPrimary ||
                      isGeneratingScene ||
                      lockedTrack !== undefined ||
                      resolveVoiceoverTextError(displayText) !== null
                    }
                    onClick={() => void generateForScenes([scene.id])}
                  >
                    {isGeneratingScene
                      ? 'Generating…'
                      : record?.status === 'ready'
                        ? 'Regenerate'
                        : 'Generate'}
                  </button>
                  {record !== undefined ? (
                    <button
                      type="button"
                      className="button button--ghost studio-timeline__tiny timeline-danger"
                      disabled={
                        disabled || isGeneratingScene || lockedTrack !== undefined
                      }
                      onClick={() => handleDelete(record, scene.id)}
                    >
                      Delete narration
                    </button>
                  ) : null}
                </div>
                {record !== undefined &&
                record.status === 'ready' &&
                record.audioAssetPath !== undefined ? (
                  <audio
                    controls
                    preload="none"
                    src={`/${record.audioAssetPath}`}
                    className="asset-manager__audio"
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
