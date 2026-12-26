import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  reusableSceneRegistry,
  type ReusableSceneId,
} from '../../../src/registry/scenes';
import {styleRegistry} from '../../../src/registry/styles';
import {templateRegistry} from '../../../src/registry/templates';
import {loadReusableSceneCatalog} from '../project-files';
import {AiIntegrationError} from './errors';

export type SceneCatalogEntry = {
  readonly id: string;
  readonly description: string;
  readonly requiredProps: readonly string[];
  readonly optionalProps: readonly string[];
  readonly propsSchema: Readonly<Record<string, unknown>>;
};

export type SceneCatalogSlot = {
  readonly id: string;
  readonly label: string;
  readonly purpose: string;
  readonly required: boolean;
  readonly defaultDurationSeconds: number;
};

export type SceneCatalogTemplate = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly supportedStyles: readonly string[];
  readonly supportedAspectRatios: readonly string[];
  readonly defaultAspectRatio: string;
  readonly defaultFps: number;
  readonly slots: readonly SceneCatalogSlot[];
};

export type SceneCatalogStyle = {
  readonly id: string;
  readonly name: string;
  readonly blueprint: string;
};

export type SceneCatalogContext = {
  readonly scenes: readonly SceneCatalogEntry[];
  readonly templates: readonly SceneCatalogTemplate[];
  readonly styles: readonly SceneCatalogStyle[];
  readonly scriptSchema: Readonly<Record<string, unknown>>;
  readonly projectSchema: Readonly<Record<string, unknown>>;
  /** Deterministic, AI-readable rendering of all context above. */
  readonly text: string;
};

export type BuildSceneCatalogContextOptions = {
  readonly rootDir?: string;
};

const compareStrings = (a: string, b: string): number => {
  return a < b ? -1 : a > b ? 1 : 0;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const readContractJson = (
  rootDir: string,
  relativePath: string,
): Record<string, unknown> => {
  const absolutePath = path.resolve(rootDir, relativePath);
  let content: string;
  try {
    content = readFileSync(absolutePath, 'utf8');
  } catch {
    throw new AiIntegrationError(
      'CONFIG_INVALID',
      `Scene catalog context error: could not read contract "${relativePath}".`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    throw new AiIntegrationError(
      'CONFIG_INVALID',
      `Scene catalog context error: contract "${relativePath}" is not valid JSON.`,
    );
  }

  if (!isPlainObject(parsed)) {
    throw new AiIntegrationError(
      'CONFIG_INVALID',
      `Scene catalog context error: contract "${relativePath}" must be a JSON object.`,
    );
  }
  return parsed;
};

const getRequiredAndOptionalProps = (
  schema: Readonly<Record<string, unknown>>,
): {required: string[]; optional: string[]} => {
  const rawRequired = schema.required;
  const required = Array.isArray(rawRequired)
    ? rawRequired.filter((value): value is string => typeof value === 'string')
    : [];
  const requiredSet = new Set(required);
  const rawProperties = schema.properties;
  const propertyNames = isPlainObject(rawProperties)
    ? Object.keys(rawProperties)
    : [];
  const optional = propertyNames.filter((name) => !requiredSet.has(name));
  return {required: [...new Set(required)], optional};
};

const buildContextText = (
  scenes: readonly SceneCatalogEntry[],
  templates: readonly SceneCatalogTemplate[],
  styles: readonly SceneCatalogStyle[],
  scriptSchema: Readonly<Record<string, unknown>>,
  projectSchema: Readonly<Record<string, unknown>>,
): string => {
  const lines: string[] = [];

  lines.push(
    'CANONICAL SCRIPT CONTRACT (contracts/script.schema.json):',
    JSON.stringify(scriptSchema),
    '',
    'PROJECT CONTRACT (contracts/project.schema.json):',
    JSON.stringify(projectSchema),
    '',
    'TEMPLATE CONSTRAINTS:',
  );

  for (const template of templates) {
    lines.push(
      `- Template "${template.id}" (${template.name}): ${template.description}`,
      `  Supported styles: ${template.supportedStyles.join(', ')}`,
      `  Supported aspect ratios: ${template.supportedAspectRatios.join(', ')}`,
      `  Default aspect ratio: ${template.defaultAspectRatio}; default fps: ${template.defaultFps}`,
      '  Slots:',
    );
    for (const slot of template.slots) {
      lines.push(
        `    - ${slot.id}${slot.required ? ' (required)' : ' (optional)'}: ${slot.label}; default ${slot.defaultDurationSeconds}s; ${slot.purpose}`,
      );
    }
  }

  lines.push('', 'STYLE CONSTRAINTS:');
  for (const style of styles) {
    lines.push(`- Style "${style.id}": ${style.name}${style.blueprint ? ` (blueprint: ${style.blueprint})` : ''}`);
  }

  lines.push(
    '',
    'REUSABLE SCENE CATALOG:',
    'Use only the component IDs below. Any listed scene component may be assigned to any slot allowed by the selected template; all required template slots must be covered.',
  );

  for (const scene of scenes) {
    lines.push(
      `- Component "${scene.id}": ${scene.description}`,
      `  Required props: ${scene.requiredProps.length > 0 ? scene.requiredProps.join(', ') : '(none)'}`,
      `  Optional props: ${scene.optionalProps.length > 0 ? scene.optionalProps.join(', ') : '(none)'}`,
      `  Props schema (JSON Schema): ${JSON.stringify(scene.propsSchema)}`,
    );
  }

  lines.push(
    '',
    'CONTRACT RULES:',
    '- Output must be one canonical script JSON object matching the script contract.',
    '- Top-level fields are projectSlug, title, template, style, and scenes. Extra top-level fields are rejected.',
    '- Each scene requires id, component, slot, title, durationInFrames, and props; notes is optional. startFrame is derived by the deterministic pipeline and must not be included.',
    '- Scene ids must be unique. Durations must be positive integers. Required template slots must be covered.',
    '- Scene props must match the selected component props schema with no extra props. Local scene components and unregistered components are not allowed.',
  );

  return lines.join('\n');
};

/**
 * Builds a deterministic, concise AI-readable scene catalog context from the
 * existing reusable scene registry, scene prop schemas, template/style
 * registries, and contract JSON schemas.
 */
export const buildSceneCatalogContext = (
  rootDirOrOptions: string | BuildSceneCatalogContextOptions = process.cwd(),
): SceneCatalogContext => {
  const options =
    typeof rootDirOrOptions === 'string'
      ? {rootDir: rootDirOrOptions}
      : rootDirOrOptions;
  const rootDir = path.resolve(options.rootDir ?? process.cwd());

  const catalogResult = loadReusableSceneCatalog(rootDir);
  if (!catalogResult.valid) {
    throw new AiIntegrationError(
      'CONFIG_INVALID',
      `Scene catalog context error: ${catalogResult.errors.join('; ')}`,
    );
  }

  const scriptSchema = readContractJson(rootDir, 'contracts/script.schema.json');
  const projectSchema = readContractJson(rootDir, 'contracts/project.schema.json');

  const scenes: SceneCatalogEntry[] = catalogResult.catalog.ids.map((id) => {
    const descriptor = reusableSceneRegistry[id as ReusableSceneId];
    if (!descriptor) {
      throw new AiIntegrationError(
        'CONFIG_INVALID',
        `Scene catalog context error: reusable scene "${id}" is missing from the scene registry.`,
      );
    }
    const propsSchema = catalogResult.catalog.propsSchemasByComponent[id];
    if (!propsSchema) {
      throw new AiIntegrationError(
        'CONFIG_INVALID',
        `Scene catalog context error: props schema for reusable scene "${id}" is missing.`,
      );
    }
    const {required, optional} = getRequiredAndOptionalProps(propsSchema);
    return {
      id,
      description: descriptor.description,
      requiredProps: required,
      optionalProps: optional,
      propsSchema,
    };
  });

  const templates: SceneCatalogTemplate[] = Object.keys(templateRegistry)
    .sort(compareStrings)
    .flatMap((id) => {
      const template = templateRegistry[id as keyof typeof templateRegistry];
      if (!template) {
        return [];
      }
      return [
        {
          id: template.id,
          name: template.name,
          description: template.description,
          supportedStyles: [...template.supportedStyles],
          supportedAspectRatios: [...template.supportedAspectRatios],
          defaultAspectRatio: template.defaultAspectRatio,
          defaultFps: template.defaultFps,
          slots: template.slots.map((slot) => ({
            id: slot.id,
            label: slot.label,
            purpose: slot.purpose,
            required: slot.required,
            defaultDurationSeconds: slot.defaultDurationSeconds,
          })),
        },
      ];
    });

  const styles: SceneCatalogStyle[] = Object.keys(styleRegistry)
    .sort(compareStrings)
    .flatMap((id) => {
      const style = styleRegistry[id as keyof typeof styleRegistry];
      if (!style) {
        return [];
      }
      return [
        {
          id: style.id,
          name: style.name,
          blueprint: style.blueprint,
        },
      ];
    });

  return {
    scenes,
    templates,
    styles,
    scriptSchema,
    projectSchema,
    text: buildContextText(
      scenes,
      templates,
      styles,
      scriptSchema,
      projectSchema,
    ),
  };
};
