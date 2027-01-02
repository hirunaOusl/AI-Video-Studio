import Ajv, {type ErrorObject, type ValidateFunction} from 'ajv';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {discoverProjects, type ValidDiscoveredProject} from '../../scripts/lib/project-discovery';
import {loadReusableSceneCatalog} from '../../scripts/lib/project-files';
import {resolveLegacyScenePlan} from '../../src/lib/resolve-plan';
import {getTemplateEntry, isTemplateId} from '../../src/registry/templates';
import type {
  StudioDocument,
  StudioDocumentContent,
  StudioScene,
} from '../shared/studio-document';
import {isValidStudioSlug} from '../shared/slug';
import {
  validateStudioDocumentContent as validateTimelineDocument,
  type TimelineError,
} from '../shared/studio-timeline';
import {sanitizeStudioErrors} from './sanitize';

export type StudioDocumentValidationIssue = {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
};

export type StudioDocumentValidationResult<T> =
  | {
      readonly valid: true;
      readonly document: T;
      readonly errors: readonly [];
    }
  | {
      readonly valid: false;
      readonly errors: readonly StudioDocumentValidationIssue[];
    };

export type StudioDocumentValidatedResult<T> =
  | {
      readonly valid: true;
      readonly document: T;
      readonly context: StudioDocumentProjectContext;
      readonly errors: readonly [];
    }
  | {
      readonly valid: false;
      readonly errors: readonly StudioDocumentValidationIssue[];
    };

export type StudioDocumentProjectContext = {
  readonly rootDir: string;
  readonly slug: string;
  readonly projectDir: string;
  readonly project: ValidDiscoveredProject;
  readonly reusableSceneIds: readonly string[];
  readonly reusableScenePropsSchemas: Readonly<
    Record<string, Record<string, unknown>>
  >;
  readonly localSceneIds: readonly string[];
  readonly canonicalSceneIds: ReadonlySet<string>;
  readonly templateSlotIds: ReadonlySet<string> | null;
};

export type LoadStudioDocumentProjectContextResult =
  | {
      readonly valid: true;
      readonly context: StudioDocumentProjectContext;
    }
  | {
      readonly valid: false;
      readonly errors: readonly StudioDocumentValidationIssue[];
    };

type StudioSchemaFile = {
  readonly $schema?: unknown;
  readonly definitions?: unknown;
};

type CompiledStudioSchema = {
  readonly contentValidator: ValidateFunction;
  readonly documentValidator: ValidateFunction;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const failure = <T>(
  errors: readonly StudioDocumentValidationIssue[],
): StudioDocumentValidationResult<T> => {
  return {valid: false, errors};
};

const success = <T>(document: T): StudioDocumentValidationResult<T> => {
  return {valid: true, document, errors: []};
};

const formatAjvError = (
  label: string,
  error: ErrorObject,
): StudioDocumentValidationIssue => {
  const pathText =
    error.instancePath.length > 0 ? error.instancePath : '/';
  const extra =
    error.keyword === 'additionalProperties' &&
    typeof error.params.additionalProperty === 'string'
      ? ` ("${error.params.additionalProperty}")`
      : '';
  return {
    code: 'STUDIO_DOCUMENT_SCHEMA_ERROR',
    message: `${label} ${pathText} ${error.message ?? 'is invalid'}${extra}`,
    path: error.instancePath.length > 0 ? error.instancePath.slice(1) : '',
  };
};

const loadStudioSchema = (
  rootDir: string,
): {readonly valid: true; readonly schema: CompiledStudioSchema} | {
  readonly valid: false;
  readonly errors: readonly StudioDocumentValidationIssue[];
} => {
  const schemaPath = path.join(path.resolve(rootDir), 'contracts', 'studio.schema.json');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(schemaPath, 'utf8')) as unknown;
  } catch {
    return {
      valid: false,
      errors: [
        {
          code: 'STUDIO_SCHEMA_UNAVAILABLE',
          message: 'Studio document schema could not be loaded safely.',
        },
      ],
    };
  }

  if (!isRecord(raw)) {
    return {
      valid: false,
      errors: [
        {
          code: 'STUDIO_SCHEMA_INVALID',
          message: 'Studio document schema must be a JSON object.',
        },
      ],
    };
  }

  const schemaFile = raw as StudioSchemaFile;
  if (
    typeof schemaFile.$schema !== 'string' ||
    !isRecord(schemaFile.definitions)
  ) {
    return {
      valid: false,
      errors: [
        {
          code: 'STUDIO_SCHEMA_INVALID',
          message: 'Studio document schema is missing its draft URI or shared definitions.',
        },
      ],
    };
  }

  try {
    const ajv = new Ajv({allErrors: true, strict: true});
    const contentValidator = ajv.compile({
      $schema: schemaFile.$schema,
      definitions: schemaFile.definitions,
      $ref: '#/definitions/studioDocumentContent',
    });
    const documentValidator = ajv.compile({
      $schema: schemaFile.$schema,
      definitions: schemaFile.definitions,
      $ref: '#/definitions/studioDocument',
    });
    return {valid: true, schema: {contentValidator, documentValidator}};
  } catch {
    return {
      valid: false,
      errors: [
        {
          code: 'STUDIO_SCHEMA_INVALID',
          message: 'Studio document schema failed to compile safely.',
        },
      ],
    };
  }
};

const mapTimelineErrors = (
  errors: readonly TimelineError[],
): StudioDocumentValidationIssue[] => {
  return errors.map((error) => ({
    code: error.code,
    message: error.message,
    ...(error.path !== undefined ? {path: error.path} : {}),
  }));
};

const toProjectIssue = (message: string): StudioDocumentValidationIssue => {
  return {
    code: 'PROJECT_INVALID',
    message,
  };
};

export const loadStudioDocumentProjectContext = async (
  rootDir: string,
  slug: string,
): Promise<LoadStudioDocumentProjectContextResult> => {
  if (!isValidStudioSlug(slug)) {
    return {
      valid: false,
      errors: [
        {
          code: 'INVALID_SLUG',
          message: 'The project slug is not valid.',
          path: 'slug',
        },
      ],
    };
  }

  const resolvedRoot = path.resolve(rootDir);
  let discovery;
  try {
    discovery = await discoverProjects(resolvedRoot);
  } catch {
    return {
      valid: false,
      errors: [
        {
          code: 'PROJECT_DISCOVERY_FAILED',
          message: 'Projects could not be loaded safely.',
        },
      ],
    };
  }

  const project = discovery.valid.find((entry) => entry.slug === slug);
  if (project === undefined) {
    const invalid = discovery.invalid.find((entry) => entry.slug === slug);
    if (invalid !== undefined) {
      const safeErrors = sanitizeStudioErrors(
        invalid.errors,
        'Project validation failed safely.',
      );
      return {
        valid: false,
        errors: safeErrors.map(toProjectIssue),
      };
    }
    return {
      valid: false,
      errors: [
        {
          code: 'PROJECT_NOT_FOUND',
          message: 'Project was not found.',
          path: 'slug',
        },
      ],
    };
  }

  const catalog = loadReusableSceneCatalog(resolvedRoot);
  if (!catalog.valid) {
    const safeErrors = sanitizeStudioErrors(
      catalog.errors,
      'Scene catalog validation failed safely.',
    );
    return {
      valid: false,
      errors: safeErrors.map((message) => ({
        code: 'SCENE_CATALOG_ERROR',
        message,
      })),
    };
  }

  const resolvedPlan =
    project.planKind === 'script'
      ? project.resolvedPlan
      : resolveLegacyScenePlan(
          project.scenePlan,
          project.project.fps,
          project.project.title,
        );

  const templateSlotIds = isTemplateId(project.project.template)
    ? new Set(
        getTemplateEntry(project.project.template).slots.map((slot) => slot.id),
      )
    : null;

  return {
    valid: true,
    context: {
      rootDir: resolvedRoot,
      slug,
      projectDir: path.join(resolvedRoot, 'projects', slug),
      project,
      reusableSceneIds: catalog.catalog.ids,
      reusableScenePropsSchemas: catalog.catalog.propsSchemasByComponent,
      localSceneIds: project.localSceneIds,
      canonicalSceneIds: new Set(
        resolvedPlan.scenes.map((scene) => scene.id),
      ),
      templateSlotIds,
    },
  };
};

const validateSceneContext = (
  scenes: readonly StudioScene[],
  context: StudioDocumentProjectContext,
): StudioDocumentValidationIssue[] => {
  const errors: StudioDocumentValidationIssue[] = [];
  const reusableIds = new Set(context.reusableSceneIds);
  const localIds = new Set(context.localSceneIds);
  const propsValidators = new Map<string, ValidateFunction | null>();
  const ajv = new Ajv({allErrors: true, strict: true});

  const getPropsValidator = (
    component: string,
  ): ValidateFunction | null => {
    const cached = propsValidators.get(component);
    if (cached !== undefined) {
      return cached;
    }
    const schema = context.reusableScenePropsSchemas[component];
    if (
      schema === undefined ||
      schema === null ||
      typeof schema !== 'object' ||
      Array.isArray(schema)
    ) {
      propsValidators.set(component, null);
      return null;
    }
    try {
      const compiled = ajv.compile(schema);
      propsValidators.set(component, compiled);
      return compiled;
    } catch {
      propsValidators.set(component, null);
      return null;
    }
  };

  scenes.forEach((scene, index) => {
    const scenePath = `scenes[${index}]`;
    const isReusable = reusableIds.has(scene.component);
    const isLocal = localIds.has(scene.component);
    if (!isReusable && !isLocal) {
      errors.push({
        code: 'UNKNOWN_SCENE_COMPONENT',
        message: `Scene "${scene.id}" references unknown component "${scene.component}".`,
        path: `${scenePath}.component`,
      });
    }
    if (isReusable) {
      const validator = getPropsValidator(scene.component);
      if (validator === null) {
        errors.push({
          code: 'SCENE_PROPS_SCHEMA_ERROR',
          message: `Reusable scene component "${scene.component}" has no usable props schema.`,
          path: `${scenePath}.component`,
        });
      } else if (!validator(scene.props)) {
        for (const error of validator.errors ?? []) {
          const propertyPath =
            error.instancePath.length > 0 ? error.instancePath : '/';
          const extra =
            error.keyword === 'additionalProperties' &&
            typeof error.params.additionalProperty === 'string'
              ? ` ("${error.params.additionalProperty}")`
              : '';
          errors.push({
            code: 'INVALID_SCENE_PROPS',
            message: `Scene "${scene.id}" props ${propertyPath} ${error.message ?? 'are invalid'}${extra}.`,
            path: `${scenePath}.props${
              error.instancePath.length > 0 ? error.instancePath : ''
            }`,
          });
        }
      }
      if (
        scene.component === 'image' &&
        typeof scene.props.src === 'string' &&
        !scene.props.src.startsWith(`projects/${context.slug}/`)
      ) {
        errors.push({
          code: 'INVALID_SCENE_PROPS',
          message: `Scene "${scene.id}" props /src must reference files under projects/${context.slug}/.`,
          path: `${scenePath}.props.src`,
        });
      }
    }
    if (
      scene.slot !== undefined &&
      context.templateSlotIds !== null &&
      !context.templateSlotIds.has(scene.slot)
    ) {
      errors.push({
        code: 'INVALID_SCENE_SLOT',
        message: `Scene "${scene.id}" uses unknown template slot "${scene.slot}".`,
        path: `${scenePath}.slot`,
      });
    }
    if (
      scene.sourceSceneId !== undefined &&
      !context.canonicalSceneIds.has(scene.sourceSceneId)
    ) {
      errors.push({
        code: 'UNKNOWN_SOURCE_SCENE_ID',
        message: `Scene "${scene.id}" references unknown canonical scene "${scene.sourceSceneId}".`,
        path: `${scenePath}.sourceSceneId`,
      });
    }
  });

  return errors;
};

export const validateStudioDocumentContentForProject = (
  content: unknown,
  context: StudioDocumentProjectContext,
): StudioDocumentValidationResult<StudioDocumentContent> => {
  if (isRecord(content) && Object.hasOwn(content, 'revision')) {
    return failure([
      {
        code: 'CLIENT_REVISION_NOT_ALLOWED',
        message: 'Studio document content must not include a client-supplied revision.',
        path: 'revision',
      },
    ]);
  }

  const schemaResult = loadStudioSchema(context.rootDir);
  if (!schemaResult.valid) {
    return failure(schemaResult.errors);
  }
  if (!schemaResult.schema.contentValidator(content)) {
    return failure(
      (schemaResult.schema.contentValidator.errors ?? []).map((error) =>
        formatAjvError('studio.json content', error),
      ),
    );
  }

  const document = content as StudioDocumentContent;
  const errors: StudioDocumentValidationIssue[] = [];
  const semantic = validateTimelineDocument(document);
  if (!semantic.ok) {
    errors.push(...mapTimelineErrors(semantic.errors));
  }
  if (document.projectSlug !== context.slug) {
    errors.push({
      code: 'PROJECT_SLUG_MISMATCH',
      message: `Studio document projectSlug "${document.projectSlug}" must match project "${context.slug}".`,
      path: 'projectSlug',
    });
  }
  errors.push(...validateSceneContext(document.scenes, context));

  if (errors.length > 0) {
    return failure(errors);
  }
  return success(document);
};

export const validateStudioDocumentForProject = (
  document: unknown,
  context: StudioDocumentProjectContext,
): StudioDocumentValidationResult<StudioDocument> => {
  if (!isRecord(document) || Object.hasOwn(document, 'revision') === false) {
    return failure([
      {
        code: 'STUDIO_DOCUMENT_INVALID',
        message: 'Persisted Studio document must include a server-assigned revision.',
        path: 'revision',
      },
    ]);
  }

  const schemaResult = loadStudioSchema(context.rootDir);
  if (!schemaResult.valid) {
    return failure(schemaResult.errors);
  }
  if (!schemaResult.schema.documentValidator(document)) {
    return failure(
      (schemaResult.schema.documentValidator.errors ?? []).map((error) =>
        formatAjvError('studio.json', error),
      ),
    );
  }

  const {revision: _revision, ...content} = document;
  const contentResult = validateStudioDocumentContentForProject(
    content,
    context,
  );
  if (!contentResult.valid) {
    return contentResult;
  }
  return success(document as StudioDocument);
};

export const validateStudioDocumentContentAgainstProject = async (
  rootDir: string,
  slug: string,
  content: unknown,
): Promise<StudioDocumentValidatedResult<StudioDocumentContent>> => {
  const contextResult = await loadStudioDocumentProjectContext(rootDir, slug);
  if (!contextResult.valid) {
    return {valid: false, errors: contextResult.errors};
  }
  const result = validateStudioDocumentContentForProject(
    content,
    contextResult.context,
  );
  if (!result.valid) {
    return result;
  }
  return {
    valid: true,
    document: result.document,
    context: contextResult.context,
    errors: [],
  };
};

export const validateStudioDocumentAgainstProject = async (
  rootDir: string,
  slug: string,
  document: unknown,
): Promise<StudioDocumentValidatedResult<StudioDocument>> => {
  const contextResult = await loadStudioDocumentProjectContext(rootDir, slug);
  if (!contextResult.valid) {
    return {valid: false, errors: contextResult.errors};
  }
  const result = validateStudioDocumentForProject(
    document,
    contextResult.context,
  );
  if (!result.valid) {
    return result;
  }
  return {
    valid: true,
    document: result.document,
    context: contextResult.context,
    errors: [],
  };
};
