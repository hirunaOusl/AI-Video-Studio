import type {ComponentType} from 'react';
import {
  ComparisonScene,
  CtaScene,
  HookScene,
  ImageScene,
  QuoteScene,
  SplitScreenScene,
  StatisticsScene,
  TextScene,
  TimelineScene,
  TitleScene,
} from '../components/scenes';

/**
 * Stable scene component IDs used by script.json entries and reusable scene
 * catalog consumers. Order is deterministic and tested.
 */
export const REUSABLE_SCENE_IDS = [
  'hook',
  'title',
  'text',
  'image',
  'split-screen',
  'comparison',
  'timeline',
  'quote',
  'statistics',
  'cta',
] as const;

export type ReusableSceneId = (typeof REUSABLE_SCENE_IDS)[number];

export type SceneComponent = ComponentType<Record<string, unknown>>;

export type ReusableSceneDescriptor = {
  readonly id: ReusableSceneId;
  readonly component: SceneComponent;
  /** Public-relative path to the draft-07 props schema. */
  readonly propsSchemaPath: string;
  readonly description: string;
};

const asSceneComponent = <Props extends object>(
  component: ComponentType<Props>,
): SceneComponent => {
  return component as unknown as SceneComponent;
};

/**
 * Central reusable scene catalog. IDs match script.json `component` values and
 * prop schema filenames under contracts/scene-props/.
 */
export const reusableSceneRegistry = {
  hook: {
    id: 'hook',
    component: asSceneComponent(HookScene),
    propsSchemaPath: 'contracts/scene-props/hook.schema.json',
    description:
      'Opening statement with eyebrow, headline, supporting line, and drawn accent rule.',
  },
  title: {
    id: 'title',
    component: asSceneComponent(TitleScene),
    propsSchemaPath: 'contracts/scene-props/title.schema.json',
    description:
      'Centered title card with optional eyebrow, subtitle, and accent rule.',
  },
  text: {
    id: 'text',
    component: asSceneComponent(TextScene),
    propsSchemaPath: 'contracts/scene-props/text.schema.json',
    description:
      'Editorial heading and body copy with an optional two-column bullet list.',
  },
  image: {
    id: 'image',
    component: asSceneComponent(ImageScene),
    propsSchemaPath: 'contracts/scene-props/image.schema.json',
    description:
      'Local project image panel with optional eyebrow, title, and caption.',
  },
  'split-screen': {
    id: 'split-screen',
    component: asSceneComponent(SplitScreenScene),
    propsSchemaPath: 'contracts/scene-props/split-screen.schema.json',
    description: 'Two side-by-side panels for parallel ideas.',
  },
  comparison: {
    id: 'comparison',
    component: asSceneComponent(ComparisonScene),
    propsSchemaPath: 'contracts/scene-props/comparison.schema.json',
    description:
      'Two labeled option columns with bullet points and a preferred-side accent.',
  },
  timeline: {
    id: 'timeline',
    component: asSceneComponent(TimelineScene),
    propsSchemaPath: 'contracts/scene-props/timeline.schema.json',
    description:
      'Horizontal step sequence with a frame-drawn connecting line.',
  },
  quote: {
    id: 'quote',
    component: asSceneComponent(QuoteScene),
    propsSchemaPath: 'contracts/scene-props/quote.schema.json',
    description: 'Centered pull quote with attribution and optional role.',
  },
  statistics: {
    id: 'statistics',
    component: asSceneComponent(StatisticsScene),
    propsSchemaPath: 'contracts/scene-props/statistics.schema.json',
    description: 'One to three metric cards with adaptive value sizing.',
  },
  cta: {
    id: 'cta',
    component: asSceneComponent(CtaScene),
    propsSchemaPath: 'contracts/scene-props/cta.schema.json',
    description:
      'Centered call to action with headline, support text, and contrast action label.',
  },
} as const satisfies Record<ReusableSceneId, ReusableSceneDescriptor>;

export const isReusableSceneId = (id: string): id is ReusableSceneId => {
  return Object.hasOwn(reusableSceneRegistry, id);
};

export const getReusableSceneEntry = (id: string): ReusableSceneDescriptor => {
  if (!isReusableSceneId(id)) {
    throw new Error(
      `Unknown reusable scene "${id}". Registered scenes: ${REUSABLE_SCENE_IDS.join(', ')}`,
    );
  }
  return reusableSceneRegistry[id];
};
