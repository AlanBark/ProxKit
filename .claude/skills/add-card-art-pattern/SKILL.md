---
name: add-card-art-pattern
description: Add or change a Card Art area fill pattern (src/utils/cardArt/patterns.ts registry - hatch, gears, swirls, pcb, music...). Use for any new fill pattern, pattern setting, or look-tuning of one. Has the recipe, the shared setting keys, the helpers to reuse, the tests to touch, and a script that draws a pattern to PNG for checking by eye.
---

# Adding a Card Art fill pattern

A pattern turns an area's rings (mm, even-odd) into **pen paths** (`Point[][]`, open polylines or closed loops) for a cutter's pen. Everything is in mm, y runs down, angles are anticlockwise as seen. Don't read whole files; everything needed is here.

## 1. Register it in `src/utils/cardArt/patterns.ts`

Add an entry to `PATTERNS` (the UI builds its controls from `params`: a param with `options` becomes a dropdown, otherwise a slider). The project file stores settings by key, so nothing else needs touching.

```ts
{
    id: "thing", label: "Thing", description: "One line for the picker",
    params: [SIZE_PARAM, DENSITY, ROTATION, VARIATION],
    generate: (rings, p) => thing(rings, p.size, p.density, p.rotation, p.seed),
},
```

**Setting keys are shared across patterns**: switching pattern keeps every value, clamped into the new range by `paramsWithDefaults`. Reuse a key only if it means the same thing; spread to relabel (`{ ...DENSITY, label: "Busyness" }`). A setting that only matters for one choice of another gets `onlyWhen: { key, value }`, and the panel hides it otherwise (as STAFF_GAP does for Staves). Once a pattern is committed, saved projects hold its values: widen a range rather than change what a value means. Existing ones:

| const | key | range, default | used by |
|---|---|---|---|
| SPACING | spacing | 0.2–10, 0.45 (solid hatch) | hatch, crosshatch, outline |
| FLOW_SPACING | spacing | 0.5–10, 1 | swirls, pcb |
| ANGLE | angle | -90–90, 0 | hatch |
| ROTATION | rotation | -90–90, 45 | polygon, gears, pcb |
| FLOW | rotation | -90–90, 0 | swirls, music |
| VARIATION | seed | 1–100, 1 | swirls, pcb, music |
| DENSITY | density | 10–100 %, 60 | pcb, music |
| TILE_SHAPE / TILE_SIZE | sides (options) / size | 1–20, 3 | polygon |
| GEAR_SIZE, GEAR_TEETH_PARAM, TOOTH_ANGLE | gearSize, teeth, toothAngle | | gears |
| SWIRL_SIZE | swirl | 3–40, 12 | swirls |
| MUSIC_STYLE / STAFF_SIZE / STAFF_GAP / WAVE | style (options) / staff 2–15 / gap 25–300 % / wave 0–200 % | | music |

## 2. Write the generator (new file, e.g. `src/utils/cardArt/thing.ts`)

Use the **sheet** approach that the other patterns use. Draw once across the whole card for a given set of settings, cache it, then cut it to the area. That way an area's pattern doesn't shift while the area is edited, and neighbouring areas with the same settings line up.

```ts
import { CARD_POLYGON } from "./card";                    // card outline (rounded corners)
import { MAX_ITEMS, cardBounds, frame, random, sheet, simplify } from "./fills";
import { pointInRings } from "./geometry";
import { clipToRegion, regionOf } from "./regions";

function thingSheet(size: number, angle: number, seed: number): Point[][] {
    return sheet(`thing:${size}:${angle}:${seed}`, () => {   // LRU-cached by key
        const f = frame(angle);          // f.toLocal / f.toCard: turn into the pattern's own frame and back
        const b = cardBounds(f);         // card extent in that frame: all the sheet must cover
        const rand = random(seed);       // seeded mulberry32: same seed, same drawing
        // ...build paths in the local frame, guard counts with MAX_ITEMS...
        return paths.map((p) => p.map(f.toCard));
    });
}
export function thing(rings: Point[][], size: number, angle: number, seed: number): Point[][] {
    if (!(size > 0)) return [];
    return clipToRegion(thingSheet(size, angle, seed), regionOf(rings));
}
```

There are other helpers to reuse, but they aren't exported yet; export them when you need them.

- In `fills.ts`: `circle(c, r, sides)`, `close(path)`, `cosSin(angle)` (exact at multiples of 90°), `bounds(points)`, and the `honeycomb` / `gears` / `swirlSheet` (evenly spaced streamlines) / `circuitSheet` examples. `CARD_DIMENSIONS` (63 × 88) is in `src/types/card.ts`.
- In `music.ts`:
  - `spline` (centripetal Catmull-Rom)
  - `solidOval` (outline then spiral in), `hollowOval` (ring with a hole), `solidBand` / `solidBox` (boustrophedon fill)
  - `solidBetween(edgeA, edgeB, ink)`: fills between two edges point for point; good for strokes that swell, such as flags, slurs or a clef's heavy curve
  - `crescent` and `densify`
  - its staff "warp": drawing in local units, then bending along a curve by arc length

### Pen rules (learned the hard way)
- Pen line ≈ **0.4 mm**. A solid area is pen lines ≤ 0.4 mm apart, inset half a pen from its edge, so the ink keeps to the shape.
- Spirals and rings filling an oval must step by the pen across its **longer** semi-axis, or gaps open at the ends.
- Shapes drawn as two outline strokes look double at large sizes. Fill between them with `solidBetween`.
- Check the **minimum size** at pen width. If the lines merge, raise the param's `min`, or, if small sizes are wanted for finer pens, step solid fills closer at small sizes (music's `penStep`) so they stay solid with any pen. `render.sh`'s last argument sets the pen width.
- Keep a full-card sheet well under 100 ms. Tests allow 2 s.

## 3. Tests
- `src/utils/cardArt/fills.test.ts`: add the id to the lists in the *"every new pattern"* tests (two of them: it draws inside an area with a hole, deterministically, and has its defaults in range) and in the *"sheets"* test (an edited area is cut from the same sheet).
- `src/utils/cardArt/patterns.test.ts`: add the default params to *"hatches new areas solid by default…"*.
- A new `src/utils/cardArt/<thing>.test.ts`:
  - a geometric property you can measure (as `music.test.ts` does for the gaps between staff lines)
  - another seed gives another layout, and the main setting changes the output
  - a full card at the finest and most extreme settings in under 2 s
  - nothing at size 0

## 4. Look at it: required, as tests can't tell if it looks right

```sh
R=.claude/skills/add-card-art-pattern/scripts/render.sh   # from the repo root
sh $R "<scratchpad>/thing.png" thing                      # whole card, defaults, 12 px/mm
sh $R "<scratchpad>/zoom.png" thing '{"size":20}' 0,0,25,15   # params JSON + x,y,w,h crop in mm
```
It prints the params used, the path and point counts and the time taken, then the PNG path. Open the PNG with Read. Check:
- the defaults on the whole card
- 1–2 zoomed crops of the details
- the minimum and maximum sizes
- a turned angle

## 5. Checks (run from `C:/...` with a capital C: vitest breaks on a lowercase `c:` cwd)
```sh
cd "C:/Users/Shado/Documents/Projects/silhouette-card-maker-website/proxy-print-and-cut"
npx vitest run src/utils/cardArt/<thing>.test.ts src/utils/cardArt/fills.test.ts src/utils/cardArt/patterns.test.ts
npx tsc -b --force && npx eslint . && npm test
```
Frontend only: the running dev app hot-reloads, and Rust needs no rebuild. Don't commit; the user tests and commits.
