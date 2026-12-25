# Brief — Why Code-Based Video

## Goal

Create a short, hand-authored explainer that demonstrates the Phase 1B project pipeline:
a structured brief, a timed script, a validated scene plan, and four Remotion scenes
rendered in the `cinematic-dark` style using the `explainer` template.

## Audience

Creators and small teams who produce recurring videos and want a repeatable,
code-based production system instead of rebuilding every video by hand.

## Key Message

A reusable system of blueprints, templates, and scene code lets one good video become
a repeatable pipeline.

## Format

| Setting | Value |
|---|---|
| Template | `explainer` |
| Style | `cinematic-dark` |
| Aspect ratio | 16:9 (1920×1080) |
| Frame rate | 30 fps |
| Target duration | 27 seconds (810 frames) |

## Structure (4 scenes)

The `explainer` template defines five beats, with `proof` optional for short formats.
This project folds the proof beat into the `solution` scene, as recorded in its
`scene-plan.json` notes.

1. **Hook** — challenge the habit of starting every video from zero.
2. **Problem** — show the recurring cost of rebuilding layouts, timing, and exports.
3. **Solution + folded proof** — present the three reusable layers and one concrete proof line.
4. **Call to Action** — leave the viewer with "Build once. Re-render anytime."

## Style Direction

Follow `styles/cinematic-dark/STYLE_BLUEPRINT.md`: near-black frames, warm off-white type,
one muted gold accent, restrained fade-and-rise motion, system fonts only.

## Constraints

- Four simple hand-authored scene components; no AI generation.
- No external media, voiceover, or music in Phase 1B.
- All scene content is stored in `scene-plan.json` and passed through scene props.
- No MP4 rendering or FFmpeg export in this phase.
