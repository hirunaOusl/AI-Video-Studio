import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createAiClient} from './lib/ai/ai-client';
import {saveDraft} from './lib/ai/draft-storage';
import {
  buildProjectDraft,
  validateProjectDraftSlug,
} from './lib/ai/project-draft';
import {buildSceneCatalogContext} from './lib/ai/scene-catalog-context';
import {
  generateValidatedScript,
  type GenerateValidatedScriptResult,
  type ScriptGenerationClient,
} from './lib/ai/script-generation';
import {discoverProjects} from './lib/project-discovery';

export type RunGenerateDraftCliOptions = {
  readonly rootDir?: string;
  readonly client?: ScriptGenerationClient;
  readonly print?: (message: string) => void;
  readonly printError?: (message: string) => void;
};

const usage =
  'Usage: npm run generate-draft -- <slug> --brief-file <path> --title "<title>" [--template explainer] [--style cinematic-dark]';

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;
const SAFE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const RAW_OS_ERROR_PREFIX_PATTERN = /\b(E[A-Z0-9_]{2,63}):/;

const sanitizeCliText = (value: string): string => {
  return value.replace(CONTROL_CHARACTER_PATTERN, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `\\u${codePoint.toString(16).padStart(4, '0')}`;
  });
};

const containsSensitiveErrorContent = (message: string): boolean => {
  return (
    /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(message) ||
    /\\\\[^\s'"]+/.test(message) ||
    /(?:^|[\s'"(`])\/[^\s'")`]+/.test(message) ||
    /\.(?:[A-Za-z0-9_-]+\.)?[0-9a-f]{32}\.tmp\b/i.test(message) ||
    /\.apply-[A-Za-z0-9-]+-[0-9a-f]{16,}\b/i.test(message) ||
    /\.tmp-[^\s'"`]+\.[0-9a-f]{16,}\b/i.test(message) ||
    /\b[0-9a-f]{32}\b/i.test(message) ||
    /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/i.test(message) ||
    /\bBearer\s+[A-Za-z0-9._-]+/i.test(message)
  );
};

const getSafeErrorCode = (error: unknown): string | null => {
  if (error === null || typeof error !== 'object') {
    return null;
  }
  const code = (error as {readonly code?: unknown}).code;
  return typeof code === 'string' && SAFE_ERROR_CODE_PATTERN.test(code)
    ? code
    : null;
};

const sanitizeErrorMessage = (
  message: string,
  fallback: string,
): string => {
  const trimmed = message.trim();
  if (trimmed.length === 0) {
    return `${fallback}.`;
  }
  const rawErrorCode = RAW_OS_ERROR_PREFIX_PATTERN.exec(trimmed);
  if (rawErrorCode !== null) {
    return `${fallback} (${rawErrorCode[1]}).`;
  }
  if (!containsSensitiveErrorContent(trimmed)) {
    return message;
  }
  return `${fallback}.`;
};

const describeSafeError = (error: unknown, fallback: string): string => {
  const code = getSafeErrorCode(error);
  if (code !== null) {
    return `${fallback} (${code}).`;
  }
  if (error instanceof Error) {
    return sanitizeErrorMessage(error.message, fallback);
  }
  return `${fallback}.`;
};

type ParsedGenerateArgs =
  | {
      readonly ok: true;
      readonly slug: string;
      readonly briefFile: string;
      readonly title: string;
      readonly template: string;
      readonly style: string;
    }
  | {readonly ok: false};

const parseGenerateArgs = (args: readonly string[]): ParsedGenerateArgs => {
  let slug: string | undefined;
  let briefFile: string | undefined;
  let title: string | undefined;
  let template = 'explainer';
  let style = 'cinematic-dark';
  let sawBriefFile = false;
  let sawTitle = false;
  let sawTemplate = false;
  let sawStyle = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    const takeValue = (): string | null => {
      const value = args[index + 1];
      if (value === undefined || value.length === 0 || value.startsWith('--')) {
        return null;
      }
      index += 1;
      return value;
    };

    if (arg === '--brief-file') {
      if (sawBriefFile) {
        return {ok: false};
      }
      sawBriefFile = true;
      const value = takeValue();
      if (value === null) {
        return {ok: false};
      }
      briefFile = value;
    } else if (arg === '--title') {
      if (sawTitle) {
        return {ok: false};
      }
      sawTitle = true;
      const value = takeValue();
      if (value === null) {
        return {ok: false};
      }
      title = value;
    } else if (arg === '--template') {
      if (sawTemplate) {
        return {ok: false};
      }
      sawTemplate = true;
      const value = takeValue();
      if (value === null) {
        return {ok: false};
      }
      template = value;
    } else if (arg === '--style') {
      if (sawStyle) {
        return {ok: false};
      }
      sawStyle = true;
      const value = takeValue();
      if (value === null) {
        return {ok: false};
      }
      style = value;
    } else if (arg.startsWith('-')) {
      return {ok: false};
    } else if (slug === undefined) {
      slug = arg;
    } else {
      return {ok: false};
    }
  }

  if (
    slug === undefined ||
    slug.length === 0 ||
    briefFile === undefined ||
    title === undefined ||
    title.trim().length === 0 ||
    template.trim().length === 0 ||
    style.trim().length === 0
  ) {
    return {ok: false};
  }

  return {ok: true, slug, briefFile, title, template, style};
};

export const runGenerateDraftCli = async (
  args: readonly string[],
  options: RunGenerateDraftCliOptions = {},
): Promise<number> => {
  const print = options.print ?? console.log;
  const printError = options.printError ?? console.error;
  const rootDir = options.rootDir ?? process.cwd();
  const parsed = parseGenerateArgs(args);
  if (!parsed.ok) {
    printError(usage);
    return 1;
  }

  const reportFailure = (
    errors: readonly string[],
    aiErrorCode?: string,
  ): void => {
    printError('Draft generation failed:');
    for (const error of errors) {
      printError(`  - ${sanitizeCliText(error)}`);
    }
    if (aiErrorCode) {
      printError(`  - AI error code: ${sanitizeCliText(aiErrorCode)}`);
    }
  };

  let brief: string;
  try {
    const briefPath = path.resolve(rootDir, parsed.briefFile);
    brief = readFileSync(briefPath, 'utf8');
  } catch (error) {
    reportFailure([
      describeSafeError(error, 'Brief file could not be read safely'),
    ]);
    return 1;
  }
  if (brief.trim().length === 0) {
    reportFailure(['Brief file must contain non-empty text.']);
    return 1;
  }

  let context: ReturnType<typeof buildSceneCatalogContext>;
  try {
    context = buildSceneCatalogContext(rootDir);
    validateProjectDraftSlug(parsed.slug, context.projectSchema);
  } catch (error) {
    reportFailure([
      describeSafeError(
        error,
        'Scene catalog context or project slug could not be validated safely',
      ),
    ]);
    return 1;
  }

  let discovery: Awaited<ReturnType<typeof discoverProjects>>;
  try {
    discovery = await discoverProjects(rootDir);
  } catch (error) {
    reportFailure([
      describeSafeError(error, 'Existing projects could not be inspected safely'),
    ]);
    return 1;
  }

  let client: ScriptGenerationClient;
  try {
    client = options.client ?? createAiClient({rootDir});
  } catch (error) {
    reportFailure([
      describeSafeError(error, 'AI client could not be initialized safely'),
    ]);
    return 1;
  }

  const projectIdentity = {
    slug: parsed.slug,
    title: parsed.title,
    template: parsed.template,
    style: parsed.style,
  };

  let generation: GenerateValidatedScriptResult;
  try {
    generation = await generateValidatedScript({
      brief,
      context,
      project: projectIdentity,
      client,
    });
  } catch (error) {
    reportFailure([
      describeSafeError(error, 'AI draft generation failed safely'),
    ]);
    return 1;
  }

  if (!generation.valid) {
    reportFailure(
      generation.errors.map((error) =>
        sanitizeErrorMessage(error, 'AI draft generation failed safely'),
      ),
      generation.aiErrorCode,
    );
    return 1;
  }

  let draft: ReturnType<typeof buildProjectDraft>;
  try {
    draft = buildProjectDraft({
      metadata: {
        slug: parsed.slug,
        title: parsed.title,
        template: parsed.template,
        style: parsed.style,
      },
      generation,
      context,
      existingProjects: discovery.valid.map((project) => ({
        slug: project.slug,
        compositionId: project.project.compositionId,
      })),
    });
  } catch (error) {
    reportFailure([
      describeSafeError(error, 'Project draft could not be built safely'),
    ]);
    return 1;
  }

  let saved: ReturnType<typeof saveDraft>;
  try {
    saved = saveDraft(rootDir, draft);
  } catch (error) {
    reportFailure([
      describeSafeError(error, 'Draft could not be saved safely'),
    ]);
    return 1;
  }

  if (!saved.valid) {
    reportFailure(
      saved.errors.map((error) =>
        sanitizeErrorMessage(error, 'Draft could not be saved safely'),
      ),
    );
    return 1;
  }

  const safeSlug = sanitizeCliText(saved.slug);
  const safeDraftId = sanitizeCliText(saved.draftId);
  print(`Draft generated for "${safeSlug}".`);
  print(`  - draftId: ${safeDraftId}`);
  print(`  - directory: ${sanitizeCliText(saved.relativeDirectory)}`);
  print('  - files: draft.json, project.json, script.json');
  print('Next steps (explicit approval is required before apply):');
  print(`  - npm run inspect-draft -- ${safeSlug}`);
  print(
    `  - npm run approve-draft -- ${safeSlug} --draft-id ${safeDraftId}`,
  );
  print(
    `  - npm run apply-draft -- ${safeSlug} --draft-id ${safeDraftId} --check`,
  );
  print(`  - npm run apply-draft -- ${safeSlug} --draft-id ${safeDraftId}`);
  print(`  - npm run validate -- ${safeSlug}`);
  print(`  - npm run preview -- ${safeSlug}`);
  print(`  - npm run render -- ${safeSlug}`);
  return 0;
};

const isDirectExecution = (): boolean => {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  const entryUrl = pathToFileURL(path.resolve(entry)).href;
  return process.platform === 'win32'
    ? entryUrl.toLowerCase() === import.meta.url.toLowerCase()
    : entryUrl === import.meta.url;
};

if (isDirectExecution()) {
  runGenerateDraftCli(process.argv.slice(2)).then(
    (exitCode) => {
      process.exitCode = exitCode;
    },
    () => {
      console.error('Draft generation failed.');
      process.exitCode = 1;
    },
  );
}
