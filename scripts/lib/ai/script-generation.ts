import type {AiChatCompletionRequest, AiClient} from './ai-client';
import type {CanonicalProjectManifest} from '../../../src/lib/project-manifest';
import type {
  ResolvedScenePlan,
  ScriptPlan,
} from '../../../src/lib/resolve-plan';
import {
  isAiIntegrationError,
  type AiErrorCode,
} from './errors';
import {parseScriptJsonResponse} from './parse-script-output';
import {
  buildScriptGenerationPrompt,
  buildScriptRepairPrompt,
  type ScriptProjectIdentity,
  type ScriptPrompt,
} from './prompt-builder';
import type {SceneCatalogContext} from './scene-catalog-context';
import {validateGeneratedScript} from './validate-script-output';

export const MAX_SCRIPT_REPAIR_ATTEMPTS = 2;

const PERMANENT_AI_ERROR_CODES: ReadonlySet<AiErrorCode> = new Set([
  'CONFIG_MISSING',
  'API_KEY_MISSING',
  'CONFIG_INVALID',
  'AUTHENTICATION_ERROR',
]);

export const isPermanentAiError = (error: unknown): boolean => {
  return (
    isAiIntegrationError(error) &&
    PERMANENT_AI_ERROR_CODES.has(error.code)
  );
};

export type ScriptGenerationClient = Pick<
  AiClient,
  'createChatCompletion'
>;

export type GenerateValidatedScriptOptions = {
  readonly brief: string;
  readonly context: SceneCatalogContext;
  readonly project: ScriptProjectIdentity;
  readonly client: ScriptGenerationClient;
  readonly temperature?: number;
  readonly maxTokens?: number;
};

export type GenerateValidatedScriptResult =
  | {
      readonly valid: true;
      readonly source: 'script';
      readonly project: CanonicalProjectManifest;
      readonly script: ScriptPlan;
      readonly resolvedPlan: ResolvedScenePlan;
      readonly totalDurationInFrames: number;
      readonly durationSeconds: number;
      readonly attempts: number;
      readonly repairAttempts: number;
    }
  | {
      readonly valid: false;
      readonly reason: 'validation-failed' | 'ai-error';
      readonly errors: readonly string[];
      readonly attempts: number;
      readonly repairAttempts: number;
      readonly aiErrorCode?: AiErrorCode;
      readonly permanentError: boolean;
    };

const buildCompletionRequest = (
  prompt: ScriptPrompt,
  options: GenerateValidatedScriptOptions,
): AiChatCompletionRequest => {
  const request: {
    messages: ScriptPrompt['messages'];
    temperature?: number;
    maxTokens?: number;
  } = {messages: prompt.messages};
  if (options.temperature !== undefined) {
    request.temperature = options.temperature;
  }
  if (options.maxTokens !== undefined) {
    request.maxTokens = options.maxTokens;
  }
  return request;
};

/**
 * Pure Node-only orchestration helper for bounded request -> parse -> validate
 * and repair. It accepts an injected AI client (typically from ai-client.ts),
 * performs no filesystem writes, and makes no live call unless a real client
 * is supplied by the caller.
 */
export const generateValidatedScript = async (
  options: GenerateValidatedScriptOptions,
): Promise<GenerateValidatedScriptResult> => {
  let prompt = buildScriptGenerationPrompt({
    brief: options.brief,
    context: options.context,
    project: options.project,
  });
  let attempts = 0;
  let repairAttempts = 0;

  while (true) {
    attempts += 1;
    let responseContent: string;
    try {
      const response = await options.client.createChatCompletion(
        buildCompletionRequest(prompt, options),
      );
      responseContent = response.content;
    } catch (error) {
      const aiError = isAiIntegrationError(error) ? error : null;
      return {
        valid: false,
        reason: 'ai-error',
        errors: [
          aiError
            ? aiError.message
            : 'AI script generation failed due to an unexpected AI client error.',
        ],
        attempts,
        repairAttempts,
        ...(aiError ? {aiErrorCode: aiError.code} : {}),
        permanentError: aiError ? isPermanentAiError(aiError) : false,
      };
    }

    const parsed = parseScriptJsonResponse(responseContent);
    let validationErrors: readonly string[];

    if (!parsed.valid) {
      validationErrors = parsed.errors;
    } else {
      const validation = validateGeneratedScript({
        script: parsed.value,
        project: {
          slug: options.project.slug,
          title: options.project.title,
          template: options.project.template,
          style: options.project.style,
        },
        context: options.context,
      });

      if (validation.valid) {
        return {
          valid: true,
          source: 'script',
          project: validation.project,
          script: validation.script,
          resolvedPlan: validation.resolvedPlan,
          totalDurationInFrames: validation.totalDurationInFrames,
          durationSeconds: validation.durationSeconds,
          attempts,
          repairAttempts,
        };
      }
      validationErrors =
        validation.errors.length > 0
          ? validation.errors
          : ['AI script output failed validation.'];
    }

    if (repairAttempts >= MAX_SCRIPT_REPAIR_ATTEMPTS) {
      return {
        valid: false,
        reason: 'validation-failed',
        errors: [...validationErrors],
        attempts,
        repairAttempts,
        permanentError: false,
      };
    }

    repairAttempts += 1;
    prompt = buildScriptRepairPrompt({
      brief: options.brief,
      context: options.context,
      project: options.project,
      previousResponse: responseContent,
      validationErrors,
      repairAttempt: repairAttempts,
    });
  }
};
