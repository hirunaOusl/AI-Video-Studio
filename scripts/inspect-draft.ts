import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  inspectDraft,
  type DraftInspectionResult,
} from './lib/ai/draft-storage';

export type RunInspectDraftCliOptions = {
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

export const runInspectDraftCli = (
  args: readonly string[],
  options: RunInspectDraftCliOptions = {},
): number => {
  const print = options.print ?? console.log;
  const printError = options.printError ?? console.error;
  const rootDir = options.rootDir ?? process.cwd();

  if (args.length !== 1) {
    printError('Usage: npm run inspect-draft -- <project-slug>');
    return 1;
  }
  const slug = args[0];
  if (!slug) {
    printError('Usage: npm run inspect-draft -- <project-slug>');
    return 1;
  }
  const safeSlug = sanitizeCliText(slug);

  let result: DraftInspectionResult;
  try {
    result = inspectDraft(rootDir, slug);
  } catch {
    printError(`Draft inspection failed for "${safeSlug}".`);
    return 1;
  }

  if (!result.valid) {
    printError(`Draft inspection failed for "${safeSlug}":`);
    for (const error of result.errors) {
      printError(`  - ${sanitizeCliText(error)}`);
    }
    return 1;
  }

  print(`Draft inspection passed for "${sanitizeCliText(result.slug)}".`);
  print(`  - directory: ${sanitizeCliText(result.relativeDirectory)}`);
  print(`  - draftId: ${sanitizeCliText(result.draftId)}`);
  print(`  - title: ${sanitizeCliText(result.draft.metadata.title)}`);
  print(`  - template: ${sanitizeCliText(result.draft.metadata.template)}`);
  print(`  - style: ${sanitizeCliText(result.draft.metadata.style)}`);
  print(
    `  - compositionId: ${sanitizeCliText(result.draft.metadata.compositionId)}`,
  );
  print('  - hashes verified for project.json and script.json');
  print('  - project.json, script.json, and draft.json validated');
  print(
    `  - ${result.validation.sceneCount} scenes, ${result.validation.totalDurationInFrames} frames, ${result.validation.durationSeconds.toFixed(1)}s at ${result.draft.metadata.fps} fps`,
  );
  print('  - scenes:');
  for (const scene of result.draft.script.scenes) {
    print(
      `    - ${sanitizeCliText(scene.id)} | component=${sanitizeCliText(scene.component)} | slot=${sanitizeCliText(scene.slot)} | title=${sanitizeCliText(scene.title)} | durationInFrames=${scene.durationInFrames}`,
    );
  }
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
    process.exitCode = runInspectDraftCli(process.argv.slice(2));
  } catch {
    console.error('Draft inspection failed.');
    process.exitCode = 1;
  }
}
