# TEMPLATE — Explainer

## Purpose

A short, structured explainer that moves from a hook to a call to action in five beats.
It is designed to pair with a single style blueprint and per-project scene components.

## When to Use

- You need to explain a problem, product, or idea in roughly 30–45 seconds.
- The message has a clear problem → solution → proof arc.
- The output is 16:9 at 30 fps.

## Format Defaults

| Setting | Default |
|---|---|
| Aspect ratio | 16:9 (1920×1080) |
| Frame rate | 30 fps |
| Total duration | 36 seconds (1080 frames) |
| Supported styles | `cinematic-dark` |

## Scene Sequence

| # | Slot | Label | Default duration | Required | Job of the scene |
|---|---|---|---|---|---|
| 1 | `hook` | Hook | 5 s | Yes | Stop the viewer with one bold claim or question. No preamble. |
| 2 | `problem` | Problem | 8 s | Yes | Name the tension or cost the audience recognizes. |
| 3 | `solution` | Solution | 10 s | Yes | Introduce the idea or product and how it resolves the problem. |
| 4 | `proof` | Proof | 8 s | Yes | Give one concrete reason to believe: metric, quote, or demo moment. |
| 5 | `cta` | Call to Action | 5 s | Yes | Tell the viewer exactly what to do next. |

Slots may be merged or reordered by a project only when its `scene-plan.json` explains why.
The machine-readable source of these defaults is `manifest.ts`.

## Scene Requirements

Every scene in an explainer must:

- Belong to exactly one slot from the list above.
- Declare a `startFrame`, `durationInFrames`, and `props` in the project's `scene-plan.json`.
- Start from the selected style blueprint's tokens and motion rules.
- Make sense on its own if a viewer looks away and back.

## Content Guidance

- **Words on screen:** prefer 12 words or fewer per frame at 1080p.
- **Reading time:** allow about 1 second of entrance plus 2.5 seconds per 7 words.
- **One idea per scene:** if a beat needs two ideas, split it into two scenes.
- **CTA:** one imperative sentence, one accent highlight, no secondary links.

## Out of Scope (for the initial version)

- Voiceover and music mixing.
- Multiple aspect ratios.
- Multiple styles or additional templates.
- AI-generated scripts or scenes.

These will be added in later phases once the manual rendering pipeline is in place.
