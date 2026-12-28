import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {approveDraft} from './lib/ai/draft-approval';

export type RunApproveDraftCliOptions = {
  readonly rootDir?: string;
  readonly print?: (message: string) => void;
  readonly printError?: (message: string) => void;
};

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;

const sanitizeCliText = (value: string): string => {
  return value.replace(CONTROL_CHARACTER_PATTERN, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `\\u${codePoint.toString(16).padStart(4, '0')}`;
  });
};

const usage = 'Usage: npm run approve-draft -- <slug> --draft-id <draftId>';

export const runApproveDraftCli = (
  args: readonly string[],
  options: RunApproveDraftCliOptions = {},
): number => {
  const print = options.print ?? console.log;
  const printError = options.printError ?? console.error;
  const rootDir = options.rootDir ?? process.cwd();

  if (args.length !== 3 || args[1] !== '--draft-id') {
    printError(usage);
    return 1;
  }
  const slug = args[0];
  const draftId = args[2];
  if (!slug || !draftId) {
    printError(usage);
    return 1;
  }
  if (!/^[0-9a-f]{64}$/.test(draftId)) {
    printError('Invalid draft ID.');
    return 1;
  }
  const safeSlug = sanitizeCliText(slug);

  let result;
  try {
    result = approveDraft(rootDir, slug, draftId);
  } catch {
    printError(`Draft approval failed for "${safeSlug}".`);
    return 1;
  }

  if (!result.valid) {
    printError(`Draft approval failed for "${safeSlug}":`);
    for (const error of result.errors) {
      printError(`  - ${sanitizeCliText(error)}`);
    }
    return 1;
  }

  const {inspection} = result;
  print(`Draft approval recorded for "${sanitizeCliText(result.slug)}".`);
  print(`  - draftId: ${sanitizeCliText(result.draftId)}`);
  print(
    `  - project: ${sanitizeCliText(inspection.draft.metadata.title)} (${sanitizeCliText(inspection.draft.metadata.template)}, ${sanitizeCliText(inspection.draft.metadata.style)})`,
  );
  print(
    `  - compositionId: ${sanitizeCliText(inspection.draft.metadata.compositionId)}`,
  );
  print(
    `  - geometry: ${inspection.draft.metadata.width}x${inspection.draft.metadata.height} at ${inspection.draft.metadata.fps} fps, ${sanitizeCliText(inspection.draft.metadata.aspectRatio)}`,
  );
  print(
    `  - timeline: ${inspection.validation.sceneCount} scenes, ${inspection.validation.totalDurationInFrames} frames, ${inspection.validation.durationSeconds.toFixed(1)}s`,
  );
  print(
    `  - hashes: project=${sanitizeCliText(result.approval.hashes.projectJson)} script=${sanitizeCliText(result.approval.hashes.scriptJson)}`,
  );
  print(
    `  - approval file: ${sanitizeCliText(result.approvalRelativePath)}`,
  );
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
  try {
    process.exitCode = runApproveDraftCli(process.argv.slice(2));
  } catch {
    console.error('Draft approval failed.');
    process.exitCode = 1;
  }
}
