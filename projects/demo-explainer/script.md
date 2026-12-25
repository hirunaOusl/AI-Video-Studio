# Script — Why Code-Based Video

**Runtime:** 00:27 · **Frames:** 810 at 30 fps · **Scenes:** 4

| Scene | Slot | Time | Frames |
|---|---|---|---|
| S01Hook | hook | 0:00.0 – 0:05.0 | 0 – 149 |
| S02Problem | problem | 0:05.0 – 0:12.0 | 150 – 359 |
| S03Solution | solution (+ folded proof) | 0:12.0 – 0:22.0 | 360 – 659 |
| S04Cta | cta | 0:22.0 – 0:27.0 | 660 – 809 |

---

## Scene 1 — Hook (S01Hook)

- **Eyebrow:** AI Video Studio
- **Headline:** Your next video shouldn't start from zero.
- **Support:** Reusable templates, styles, and scenes turn one good layout into every video you make.
- **Direction:** Hero statement, left-aligned, with a gold accent rule drawing in last.

## Scene 2 — Problem (S02Problem)

- **Eyebrow:** The problem
- **Headline:** Every new video restarts the same manual work.
- **Closing line:** That is not a system. It is a recurring cost.
- **Points (staggered):**
  1. Layouts rebuilt from scratch
  2. Timing re-guessed on every edit
  3. Exports handled one file at a time
- **Direction:** Headline on the left, numbered list on the right, each row revealing in sequence.

## Scene 3 — Solution + folded proof (S03Solution)

- **Eyebrow:** The solution
- **Headline:** One reusable system, from blueprint to scene.
- **Pillars (left to right):**
  1. **STYLE — Cinematic Dark:** One blueprint and token set keep every frame on brand.
  2. **TEMPLATE — Explainer:** A repeatable story structure for short videos.
  3. **CODE — React Components:** Each scene is code: versioned, reviewable, reusable.
- **Proof line:** Proof: four scenes, one scene plan, and a single calculated timeline.
- **Direction:** Three surface panels reveal left to right, then the proof line settles beneath them.
- **Template note:** This scene merges the optional `proof` slot.

## Scene 4 — Call to Action (S04Cta)

- **Eyebrow:** The takeaway
- **Headline:** Build once. Re-render anytime.
- **Support:** AI Video Studio is a reusable, code-based pipeline for every video you make.
- **Action:** Start with one reusable blueprint.
- **Direction:** Centered hero close, outlined gold action label, slow settle.

---

## Timing Notes

- Scene durations are defined in frames in `scene-plan.json`: 150 + 210 + 300 + 150 = 810 frames.
- Each scene fades in over 12 frames and fades out over 12 frames using the `motion.fast` token.
- Content reveals use the `motion.medium` (24 frame) and `motion.slow` (48 frame) tokens with the
  `motion.easeOut` curve from `cinematic-dark`.
- There is no voiceover or music in Phase 1B; on-screen reading time is the pacing constraint.
