import path from 'node:path';
import type {
  ProjectDiscoveryResult,
  ValidDiscoveredProject,
} from './project-discovery';

export const GENERATED_PROJECTS_RELATIVE_PATH =
  'src/registry/projects.generated.ts';

const PROJECTS_IMPORT_PREFIX = '../../projects';

export type RegistryGenerationInput =
  | readonly ValidDiscoveredProject[]
  | ProjectDiscoveryResult;

export type DecideSyncExitCodeOptions = {
  validProjectCount: number;
  invalidProjectCount: number;
  registryStale: boolean;
  strict?: boolean;
  check?: boolean;
};

/**
 * Exit policy:
 * - Default: succeed when at least one valid project exists.
 * - --strict: fail when any invalid project exists or there are no valid projects.
 * - --check: fail when the registry is stale, any project is invalid, or there
 *   are no valid projects. (Check mode is stricter than strict mode.)
 */
export const decideSyncExitCode = (
  options: DecideSyncExitCodeOptions,
): number => {
  const hasValidProject = options.validProjectCount > 0;
  const hasInvalidProject = options.invalidProjectCount > 0;

  if (!hasValidProject) {
    return 1;
  }

  if (options.check) {
    return options.registryStale || hasInvalidProject ? 1 : 0;
  }

  if (options.strict) {
    return hasInvalidProject ? 1 : 0;
  }

  return 0;
};

const compareStrings = (a: string, b: string): number => {
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * Converts a project slug into a safe lowerCamelCase identifier base.
 * Delimiters are removed and following segments capitalized, so "demo-explainer"
 * becomes "demoExplainer" and both "a-1" and "a1" become "a1" (a collision that
 * the generator reports instead of emitting duplicate bindings).
 */
const toBaseIdentifier = (slug: string): string => {
  const segments = slug
    .split(/[^A-Za-z0-9]+/)
    .filter((segment) => segment.length > 0);

  if (segments.length === 0) {
    throw new Error(
      `Cannot generate a registry identifier for project slug "${slug}".`,
    );
  }

  const [firstSegment = '', ...remainingSegments] = segments;
  let identifier =
    firstSegment.toLowerCase() +
    remainingSegments
      .map((segment) => {
        const lower = segment.toLowerCase();
        return lower.charAt(0).toUpperCase() + lower.slice(1);
      })
      .join('');

  if (/^[0-9]/.test(identifier)) {
    identifier = `project${identifier}`;
  }

  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(identifier)) {
    throw new Error(
      `Cannot generate a safe registry identifier for project slug "${slug}".`,
    );
  }

  return identifier;
};

const toProjectImportPath = (
  slug: string,
  relativeFilePath: string,
): string => {
  const normalized = relativeFilePath.replace(/\\/g, '/');
  const segments = normalized.split('/');

  if (
    normalized.length === 0 ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.includes(':') ||
    segments.includes('..') ||
    path.posix.isAbsolute(normalized)
  ) {
    throw new Error(
      `Cannot generate registry import for project "${slug}": path "${relativeFilePath}" must be project-relative.`,
    );
  }

  return path.posix.join(PROJECTS_IMPORT_PREFIX, slug, normalized);
};

const toScenesImportPath = (slug: string): string => {
  return path.posix.join(PROJECTS_IMPORT_PREFIX, slug, 'scenes');
};

type PreparedProject = {
  project: ValidDiscoveredProject;
  baseIdentifier: string;
  manifestIdentifier: string;
  planIdentifier: string;
  planKey: 'script' | 'scenePlan';
  planImportPath: string;
  scenesIdentifier: string | null;
};

const prepareProjects = (
  projects: readonly ValidDiscoveredProject[],
): PreparedProject[] => {
  const sortedProjects = [...projects].sort((a, b) =>
    compareStrings(a.slug, b.slug),
  );

  const seenSlugs = new Set<string>();
  const baseIdentifierBySlug = new Map<string, string>();
  const slugByBaseIdentifier = new Map<string, string>();

  for (const project of sortedProjects) {
    if (seenSlugs.has(project.slug)) {
      throw new Error(
        `Project registry generation received duplicate project slug "${project.slug}".`,
      );
    }
    seenSlugs.add(project.slug);

    const baseIdentifier = toBaseIdentifier(project.slug);
    const existingSlug = slugByBaseIdentifier.get(baseIdentifier);
    if (existingSlug !== undefined) {
      throw new Error(
        `Project registry identifier collision: project slugs "${existingSlug}" and "${project.slug}" both generate identifier "${baseIdentifier}" (for example "${baseIdentifier}Project"). Rename one project slug so generated identifiers are unique.`,
      );
    }
    slugByBaseIdentifier.set(baseIdentifier, project.slug);
    baseIdentifierBySlug.set(project.slug, baseIdentifier);
  }

  const claimedIdentifiers = new Map<string, string>();
  const claimIdentifier = (identifier: string, slug: string): void => {
    const existingSlug = claimedIdentifiers.get(identifier);
    if (existingSlug !== undefined) {
      throw new Error(
        `Project registry identifier collision: "${identifier}" is generated for both project "${existingSlug}" and project "${slug}". Rename one project slug so generated identifiers are unique.`,
      );
    }
    claimedIdentifiers.set(identifier, slug);
  };

  return sortedProjects.map((project) => {
    const baseIdentifier = baseIdentifierBySlug.get(project.slug);
    if (baseIdentifier === undefined) {
      throw new Error(
        `Failed to generate an identifier for project "${project.slug}".`,
      );
    }

    const manifestIdentifier = `${baseIdentifier}Project`;
    claimIdentifier(manifestIdentifier, project.slug);

    if (project.planKind === 'scenePlan') {
      const planIdentifier = `${baseIdentifier}ScenePlan`;
      claimIdentifier(planIdentifier, project.slug);

      let scenesIdentifier: string | null = null;
      if (project.localSceneIds.length > 0) {
        scenesIdentifier = `${baseIdentifier}Scenes`;
        claimIdentifier(scenesIdentifier, project.slug);
      }

      return {
        project,
        baseIdentifier,
        manifestIdentifier,
        planIdentifier,
        planKey: 'scenePlan',
        planImportPath: toProjectImportPath(
          project.slug,
          project.project.scenePlan,
        ),
        scenesIdentifier,
      };
    }

    const planIdentifier = `${baseIdentifier}Script`;
    claimIdentifier(planIdentifier, project.slug);

    let scenesIdentifier: string | null = null;
    if (project.localSceneIds.length > 0) {
      scenesIdentifier = `${baseIdentifier}Scenes`;
      claimIdentifier(scenesIdentifier, project.slug);
    }

    return {
      project,
      baseIdentifier,
      manifestIdentifier,
      planIdentifier,
      planKey: 'script',
      planImportPath: toProjectImportPath(
        project.slug,
        project.project.script,
      ),
      scenesIdentifier,
    };
  });
};

const HEADER_LINES = [
  '// AUTO-GENERATED FILE. DO NOT EDIT MANUALLY.',
  '// Generated by scripts/sync-projects.ts via `npm run sync`.',
];

const TYPE_DECLARATION_LINES = [
  "import type {",
  '  CanonicalProjectManifest,',
  '  LegacyProjectManifest,',
  '  ScenePlan,',
  "} from '../lib/project-manifest';",
  "import type {ScriptPlan} from '../lib/resolve-plan';",
  "import type {SceneComponent} from './scenes';",
  '',
  'export type GeneratedLegacyProject = {',
  "  planKind: 'scenePlan';",
  '  manifest: LegacyProjectManifest;',
  '  scenePlan: ScenePlan;',
  '  scenes: Record<string, SceneComponent>;',
  '};',
  '',
  'export type GeneratedCanonicalProject = {',
  "  planKind: 'script';",
  '  manifest: CanonicalProjectManifest;',
  '  script: ScriptPlan;',
  '  scenes: Record<string, SceneComponent>;',
  '};',
  '',
  'export type GeneratedProject =',
  '  | GeneratedLegacyProject',
  '  | GeneratedCanonicalProject;',
];

/**
 * Pure deterministic generator for src/registry/projects.generated.ts.
 * Projects are sorted by slug, invalid projects are excluded when a discovery
 * result is supplied, imports use POSIX-normalized relative paths, and local
 * scene imports are emitted only for projects that have local scenes.
 */
export const generateProjectsRegistrySource = (
  input: RegistryGenerationInput,
): string => {
  const projects: readonly ValidDiscoveredProject[] = Array.isArray(input)
    ? input
    : (input as ProjectDiscoveryResult).valid;
  const preparedProjects = prepareProjects(projects);

  const lines: string[] = [...HEADER_LINES, '', ...TYPE_DECLARATION_LINES];

  if (preparedProjects.length > 0) {
    lines.push('');

    for (const prepared of preparedProjects) {
      const {project} = prepared;
      const manifestImportPath = toProjectImportPath(
        project.slug,
        'project.json',
      );
      lines.push(
        `import ${prepared.manifestIdentifier} from '${manifestImportPath}';`,
      );
      lines.push(
        `import ${prepared.planIdentifier} from '${prepared.planImportPath}';`,
      );

      if (prepared.scenesIdentifier !== null) {
        const scenesImportPath = toScenesImportPath(project.slug);
        lines.push(
          `import {sceneRegistry as ${prepared.scenesIdentifier}} from '${scenesImportPath}';`,
        );
      }
    }
  }

  lines.push('');

  if (preparedProjects.length === 0) {
    lines.push(
      'export const generatedProjects = {} as const satisfies Record<string, GeneratedProject>;',
      '',
    );
    return lines.join('\n');
  }

  lines.push('export const generatedProjects = {');

  for (const prepared of preparedProjects) {
    const {project} = prepared;
    const manifestCast =
      project.planKind === 'scenePlan'
        ? 'LegacyProjectManifest'
        : 'CanonicalProjectManifest';
    const planCast =
      project.planKind === 'scenePlan' ? 'ScenePlan' : 'ScriptPlan';
    const scenesValue =
      prepared.scenesIdentifier === null ? '{}' : prepared.scenesIdentifier;

    lines.push(`  '${project.slug}': {`);
    lines.push(`    planKind: '${prepared.planKey}',`);
    lines.push(
      `    manifest: ${prepared.manifestIdentifier} as unknown as ${manifestCast},`,
    );
    lines.push(
      `    ${prepared.planKey}: ${prepared.planIdentifier} as unknown as ${planCast},`,
    );
    lines.push(`    scenes: ${scenesValue},`);
    lines.push('  },');
  }

  lines.push(
    '} as const satisfies Record<string, GeneratedProject>;',
    '',
  );

  return lines.join('\n');
};
