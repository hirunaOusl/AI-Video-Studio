import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  applyDraft,
  checkApplyDraft,
} from './lib/ai/draft-apply';

export type RunApplyDraftCliOptions = {
  readonly rootDir?: string;
  readonly print?: (message: string) => void;
  readonly printError?: (message: string) => void;
};

/** Exit code when an apply leaves state requiring manual recovery (e.g., stale lock/journal or incomplete rollback). */
export const APPLY_EXIT_RECOVERY_REQUIRED = 2;

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;

const sanitizeCliText = (value: string): string => {
  return value.replace(CONTROL_CHARACTER_PATTERN, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `\\u${codePoint.toString(16).padStart(4, '0')}`;
  });
};

const usage =
  'Usage: npm run apply-draft -- <slug> --draft-id <draftId> [--check]';

export const runApplyDraftCli = async (
  args: readonly string[],
  options: RunApplyDraftCliOptions = {},
): Promise<number> => {
  const print = options.print ?? console.log;
  const printError = options.printError ?? console.error;
  const rootDir = options.rootDir ?? process.cwd();

  let slug: string | undefined;
  let draftId: string | undefined;
  let check = false;
  let sawSlug = false;
  let sawDraftId = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '--check') {
      if (check) {
        printError(usage);
        return 1;
      }
      check = true;
    } else if (arg === '--draft-id') {
      if (sawDraftId) {
        printError(usage);
        return 1;
      }
      sawDraftId = true;
      index += 1;
      draftId = args[index];
      if (!draftId || !/^[0-9a-f]{64}$/.test(draftId)) {
        printError('Invalid draft ID.');
        return 1;
      }
    } else if (arg.startsWith('-')) {
      printError(usage);
      return 1;
    } else if (!sawSlug) {
      slug = arg;
      sawSlug = true;
    } else {
      printError(usage);
      return 1;
    }
  }
  if (!slug || !draftId) {
    printError(usage);
    return 1;
  }
  const safeSlug = sanitizeCliText(slug);

  try {
    if (check) {
      const result = await checkApplyDraft(rootDir, slug, draftId);
      if (!result.valid) {
        printError(`Apply check failed for "${safeSlug}":`);
        for (const error of result.errors) {
          printError(`  - ${sanitizeCliText(error)}`);
        }
        return 1;
      }
      print(`Apply check passed for "${sanitizeCliText(result.slug)}".`);
      print(`  - draftId: ${sanitizeCliText(result.draftId)}`);
      print(
        `  - target: ${sanitizeCliText(result.targetRelativePath)} (absent)`,
      );
      print(
        `  - registry: ${sanitizeCliText(result.registryRelativePath)} (up to date)`,
      );
      print('  - approval verified and transaction state clean');
      return 0;
    }

    const result = await applyDraft(rootDir, slug, {draftId});
    if (!result.valid) {
      printError(`Apply failed for "${safeSlug}":`);
      for (const error of result.errors) {
        printError(`  - ${sanitizeCliText(error)}`);
      }
      return result.recoveryRequired ? APPLY_EXIT_RECOVERY_REQUIRED : 1;
    }
    print(`Draft applied for "${sanitizeCliText(result.slug)}".`);
    print(`  - draftId: ${sanitizeCliText(result.draftId)}`);
    print(`  - target: ${sanitizeCliText(result.targetRelativePath)}`);
    print(`  - registry: ${sanitizeCliText(result.registryRelativePath)}`);
    print('  - approval consumed');
    return 0;
  } catch {
    printError(
      check
        ? `Apply check failed for "${safeSlug}".`
        : `Apply failed for "${safeSlug}".`,
    );
    return 1;
  }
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
  runApplyDraftCli(process.argv.slice(2)).then(
    (exitCode) => {
      process.exitCode = exitCode;
    },
    () => {
      console.error('Apply failed.');
      process.exitCode = 1;
    },
  );
}
