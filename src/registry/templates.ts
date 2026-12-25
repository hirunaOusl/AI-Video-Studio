import {explainerTemplate} from '../../templates/explainer/manifest';

/**
 * Maps template IDs to their machine-readable manifests.
 * Only the explainer template exists in Phase 1B.
 */
export const templateRegistry = {
  [explainerTemplate.id]: explainerTemplate,
} as const;

export type TemplateId = keyof typeof templateRegistry;
export type TemplateEntry = (typeof templateRegistry)[TemplateId];

export const isTemplateId = (id: string): id is TemplateId => {
  return Object.hasOwn(templateRegistry, id);
};

export const getTemplateEntry = (id: string): TemplateEntry => {
  if (!isTemplateId(id)) {
    const available = Object.keys(templateRegistry).join(', ');
    throw new Error(`Unknown template "${id}". Registered templates: ${available}`);
  }
  return templateRegistry[id];
};
