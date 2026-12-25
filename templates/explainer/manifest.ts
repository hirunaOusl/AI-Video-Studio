/**
 * Machine-readable definition of the explainer template.
 * Keep in sync with TEMPLATE.md.
 */
export type ExplainerSlotId = 'hook' | 'problem' | 'solution' | 'proof' | 'cta';

export type ExplainerSlot = {
  readonly id: ExplainerSlotId;
  readonly label: string;
  readonly purpose: string;
  readonly defaultDurationSeconds: number;
  readonly required: boolean;
};

export type ExplainerTemplate = {
  readonly id: 'explainer';
  readonly name: string;
  readonly description: string;
  readonly supportedStyles: readonly string[];
  readonly supportedAspectRatios: readonly string[];
  readonly defaultAspectRatio: string;
  readonly defaultFps: number;
  readonly slots: readonly ExplainerSlot[];
};

export const explainerTemplate: ExplainerTemplate = {
  id: 'explainer',
  name: 'Explainer',
  description:
    'A five-beat explainer: hook, problem, solution, proof, and call to action.',
  supportedStyles: ['cinematic-dark'],
  supportedAspectRatios: ['16:9'],
  defaultAspectRatio: '16:9',
  defaultFps: 30,
  slots: [
    {
      id: 'hook',
      label: 'Hook',
      purpose: 'Stop the viewer with one bold claim or question.',
      defaultDurationSeconds: 5,
      required: true,
    },
    {
      id: 'problem',
      label: 'Problem',
      purpose: 'Name the tension or cost the audience recognizes.',
      defaultDurationSeconds: 8,
      required: true,
    },
    {
      id: 'solution',
      label: 'Solution',
      purpose: 'Introduce the idea or product and how it resolves the problem.',
      defaultDurationSeconds: 10,
      required: true,
    },
    {
      id: 'proof',
      label: 'Proof',
      purpose:
        'Give one concrete reason to believe. Optional for short formats: fold this beat into the solution or call to action.',
      defaultDurationSeconds: 8,
      required: false,
    },
    {
      id: 'cta',
      label: 'Call to Action',
      purpose: 'Tell the viewer exactly what to do next.',
      defaultDurationSeconds: 5,
      required: true,
    },
  ],
};
