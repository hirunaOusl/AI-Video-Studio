# STYLE_BLUEPRINT — Cinematic Dark

## Identity

Cinematic Dark is a restrained, high-contrast look for serious, focused storytelling.
It should feel like a title sequence rather than a slideshow: deep near-black frames, warm
off-white type, and a single muted gold accent used sparingly.

- **Mood:** deliberate, premium, calm, confident.
- **Best for:** explainers, announcements, and narrative pieces with a serious tone.
- **Not for:** playful, bright, or high-energy social content.

## Color Palette

| Token | Value | Usage |
|---|---|---|
| `colors.background` | `#07090D` | Base frame color |
| `colors.surface` | `#11151D` | Cards and elevated panels |
| `colors.surfaceRaised` | `#171C26` | Secondary panels, hover/active surfaces |
| `colors.text` | `#F4F1EA` | Primary text |
| `colors.textMuted` | `#9AA3B2` | Supporting text, captions |
| `colors.accent` | `#E0B15C` | Single accent: rules, key words, highlights |
| `colors.accentSoft` | `rgba(224, 177, 92, 0.16)` | Soft glow or tinted fills |
| `colors.border` | `rgba(244, 241, 234, 0.14)` | Hairline dividers and outlines |
| `colors.shadow` | `rgba(0, 0, 0, 0.55)` | Depth under elevated panels |

Rules:

- Keep at least 85% of the frame in neutral tones.
- Never introduce a second accent hue. For emphasis, use `colors.accent` or weight/size changes.
- Body text must use `colors.text` or `colors.textMuted`; never place accent-colored text on bright surfaces.

## Typography

The current implementation uses a system font stack so no font assets are downloaded:

- Display / body: `"Segoe UI", "Helvetica Neue", Arial, sans-serif`
- Labels / code: `Consolas, "Cascadia Mono", "Courier New", monospace`

Scale (1920×1080 reference):

| Role | Size | Weight | Line height | Tracking |
|---|---|---|---|---|
| Hero | 96 px | 700 | 1.04 | -0.03em |
| Heading | 60 px | 600 | 1.10 | -0.02em |
| Body | 30 px | 400 | 1.45 | -0.005em |
| Label | 22 px | 600 | 1.20 | 0.20em (uppercase) |
| Caption | 18 px | 400 | 1.30 | 0.04em |

Rules:

- Maximum two type families per scene (display stack + mono stack).
- Keep body copy at 30 px or larger at 1080p; captions never below 18 px.
- Avoid paragraphs wider than 1100 px at 1080p.
- Prefer sentence case for headings and uppercase with wide tracking for short labels.

## Layout and Grid

- Safe area: **120 px horizontal, 72 px vertical** at 1920×1080; scale proportionally for other sizes.
- Keep all critical text and logos inside the safe area.
- Composition anchor: left-aligned content block with generous negative space.
- Default to one focal idea per frame. If a frame needs two, split it into two scenes.
- Use `surface` panels with 1 px `border` hairlines and subtle `shadow`; avoid heavy blurs and stacked glass effects.
- Use the 8 px spacing scale: 8, 16, 24, 32, 48, 72.

## Motion Grammar

| Token | Frames (at 30 fps) | Intended use |
|---|---|---|
| `motion.fast` | 12 | Micro feedback, line draws, word emphasis |
| `motion.medium` | 24 | Element entrances, card reveals |
| `motion.slow` | 48 | Scene-level fades, large title moves |

- Default easing: `cubic-bezier(0.16, 1, 0.3, 1)` (`motion.easeOut`).
- Motion is restrained: fade plus a small translate (16–32 px). No bouncing, spinning, or elastic springs.
- Reveal order: label → heading → supporting text → accent rule. Stagger by 6–10 frames.
- Scene transitions: hard cut or a 12-frame fade to `colors.background`. No flashy wipes.
- Never animate more than three elements at once.

## Scene Composition Patterns

1. **Statement frame** — large left-aligned heading, one line of muted support, thin gold rule.
2. **Focus frame** — one number, keyword, or diagram centered in the safe area with a dimmed background.
3. **Proof frame** — quote, metric, or before/after comparison inside a `surface` panel.
4. **Call to action** — short imperative line with one accent highlight and generous empty space.

## Do

- Start scenes on the dark background and let content settle quickly (within ~24 frames).
- Use contrast and scale to create hierarchy before adding color.
- Keep text on screen long enough to read: roughly 2.5 seconds per 7 words plus 1 second of entrance.
- Use the accent for one focal detail per scene.

## Don't

- Don't use bright white backgrounds, neon gradients, or extra accent colors.
- Don't stack multiple cards, glow effects, or large blur layers; they hurt readability and render slowly on integrated graphics.
- Don't use fast zooms, camera shake, or continuous background motion.
- Don't hardcode colors or font sizes inside scene components; always read from `tokens.ts`.

## Performance Notes

Target hardware is a Windows 11 laptop with 16 GB RAM and Intel UHD graphics. Keep animations to
`opacity` and `transform`, avoid full-frame blur filters, and prefer 1080p at 30 fps.
