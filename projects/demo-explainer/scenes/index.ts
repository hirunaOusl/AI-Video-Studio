import type {ComponentType} from 'react';
import {S01Hook} from './S01Hook';
import {S02Problem} from './S02Problem';
import {S03Solution} from './S03Solution';
import {S04Cta} from './S04Cta';

/**
 * Common component boundary used by ProjectComposition.
 * Each scene keeps its own typed props; scene-plan.json is validated against
 * the JSON Schema before it is passed through this boundary.
 */
export type SceneComponent = ComponentType<Record<string, unknown>>;

const asSceneComponent = <Props extends object>(
  component: ComponentType<Props>,
): SceneComponent => {
  return component as unknown as SceneComponent;
};

export const sceneRegistry = {
  S01Hook: asSceneComponent(S01Hook),
  S02Problem: asSceneComponent(S02Problem),
  S03Solution: asSceneComponent(S03Solution),
  S04Cta: asSceneComponent(S04Cta),
} satisfies Record<string, SceneComponent>;

export type SceneId = keyof typeof sceneRegistry;
