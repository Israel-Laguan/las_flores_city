---
name: Welcome Center
type: background
size: 1280x768
source: welcome_center.md
target: `background_urls[]` / `asset_paths.background` in content/scenes/welcome_center/welcome_center.yaml
consumer: background
---

# Prompt: Welcome Center

**Tool:** NIM (draft) → Flux/Seedance (refine)

## Prompt (Draft)
Interior of a sleek modern welcome center in Las Flores 2077, processing and orienting new arrivals. A large holographic map cycles district data, processing desks and orientation kiosks, monorail station glowing beyond rain-streaked glass walls. Clean overhead lighting, neutral and polished mood. No people, no text, no logos. Cyberpunk, neon-lit urban environment.

## Prompt
The official welcome center of Las Flores 2077: a sleek, modern processing hall. A large holographic map cycles district data, orientation kiosks and desks line the clean floor, and the monorail station glows through rain-streaked glass. Polished, neutral, efficient. Premium graphic novel realism, no people, no text, no logos.

## Negative Prompt
--no androids, no robots, no cybernetic humans, no extreme violence, no blood, no gore, no dismemberment, no guns, no modern day, no 2020s, no utopian, no pristine environments, no clean cityscapes, no oversaturated colors, no cartoonish, no anime, no comic book style, no fantasy elements, no magic, no supernatural

## Variations
- [ ] night — Night arrivals hall
- [ ] sunset — Golden hour through the glass
- [ ] day — Clear dry arrivals

## Environment Variants
<!-- Environment variants staged as `assets/welcome_center__<tag>.png` and wired into
     `background_urls[]` (scenes) with a `variant` tag — see
     docs/authoring/ASSET_EXPRESSION_VOCABULARY.md. -->

- **`__night.png`**: Use the base scene as reference. Re-light the hall as a night scene: the glass walls dark, the holographic map and monorail lights brighter, rain streaks glowing with city neon, cooler palette. Same layout, same graphic novel style, no people. Clean confident linework with vector-like cleanliness, painterly soft shading, muted natural palette.
- **`__sunset.png`**: Use the base scene as reference. Re-light the hall with golden-hour light through the glass walls: warm amber over the floor and kiosks, the holographic map catching soft light, long reflections. Same layout, same graphic novel style, no people. Clean confident linework with vector-like cleanliness, painterly soft shading, muted natural palette.
- **`__day.png`**: Use the base scene as reference. Re-light the hall as a clear dry day: bright daylight through the glass, no rain streaks, crisp clean light on the desks and map. Same layout, same graphic novel style, no people. Clean confident linework with vector-like cleanliness, painterly soft shading, muted natural palette.