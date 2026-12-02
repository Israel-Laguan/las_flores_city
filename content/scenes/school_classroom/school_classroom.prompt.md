---
name: School Classroom
type: background
size: 1280x768
source: school_classroom.md
target: `background_urls[]` / `asset_paths.background` in content/scenes/school_classroom/scene_school_classroom.yaml
consumer: background
---

# Prompt: School Classroom

**Tool:** NIM (draft) → Flux/Seedance (refine)

## Prompt (Draft)
The classroom's windows stream rain-streaked neon from corporate billboards, casting electric shadows across desks wired with biometric scanners that track every keystroke. Holographic projectors flicker with corporate-curated lesson plans while the ventilation system hums with filtered air. Empty desks sit beneath inactive augmented-reality interfaces. Universidad del Valle. No people, no text, no logos. Cyberpunk, neon-lit urban environment.

## Prompt
School Classroom in Las Flores 2077. Cyberpunk aesthetic, neon-lit urban environment, rain-streaked windows casting electric shadows across desks wired with biometric scanners, holographic projectors flickering above. Surveillance-grade tension in the humid, filtered air. No people, no text, no logos.

## Negative Prompt
--no androids, no robots, no cybernetic humans, no extreme violence, no blood, no gore, no dismemberment, no guns, no modern day, no 2020s, no utopian, no pristine environments, no clean cityscapes, no oversaturated colors, no cartoonish, no anime, no comic book style, no fantasy elements, no magic, no supernatural

## Variations
- [ ] night — Night classroom
- [ ] sunset — Golden hour class
- [ ] day — Clear dry daylight

## Environment Variants
<!-- Environment variants staged as `assets/school_classroom__<tag>.png` and wired into
     `background_urls[]` (scenes) with a `variant` tag — see
     docs/authoring/ASSET_EXPRESSION_VOCABULARY.md. -->

- **`__night.png`**: Use the base scene as reference. Re-light the classroom as a night scene: outside darkness, corporate billboard neon through the rain-streaked windows much brighter, electric shadows deeper across the desks, cool blue palette. Same layout, same graphic novel style, no people. Clean confident linework with vector-like cleanliness, painterly soft shading, muted natural palette.
- **`__sunset.png`**: Use the base scene as reference. Re-light the classroom with golden-hour sun through the windows: warm amber mixing with the neon streaks, long soft shadows across the scanner desks. Same layout, same graphic novel style, no people. Clean confident linework with vector-like cleanliness, painterly soft shading, muted natural palette.
- **`__day.png`**: Use the base scene as reference. Re-light the classroom as a clear dry day: bright natural daylight through the windows, no rain streaks, muted cooler light on the desks and holographic displays. Same layout, same graphic novel style, no people. Clean confident linework with vector-like cleanliness, painterly soft shading, muted natural palette.