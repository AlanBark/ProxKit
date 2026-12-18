// Its ES module exports one object of operations, though its types name each.
import polygonClipping from "polygon-clipping";
import type { MultiPolygon, Polygon } from "polygon-clipping";
import { curvePath, makeVertex, roundPoint } from "./geometry";
import type { AreaShape, Vertex } from "./types";

/**
 * Areas as regions of the card, for combining them: their curves flattened
 * (within a hundredth of a millimetre) and worked on by polygon-clipping, an
 * implementation of the Martinez-Rueda-Feito boolean operations.
 */

const { intersection, union, xor } = polygonClipping;

/** Overlaps smaller than this, in square mm, are just edges touching. */
const TOUCHING_MM2 = 1e-4;

/** The region an area covers: its rings, filled even-odd. */
export function areaRegion(area: AreaShape): MultiPolygon {
    const polygons: Polygon[] = area.rings
        .map((ring) => curvePath(ring, true))
        .filter((path) => path.length >= 3)
        .map((path) => [path.map((p) => [p.x, p.y] as [number, number])]);
    if (polygons.length === 0) return [];
    const [first, ...rest] = polygons;
    return rest.length === 0 ? [first] : xor(first, ...rest);
}

function regionArea(region: MultiPolygon): number {
    let total = 0;
    for (const polygon of region) {
        polygon.forEach((ring, i) => {
            let twice = 0;
            for (let k = 0; k < ring.length; k++) {
                const [x1, y1] = ring[k];
                const [x2, y2] = ring[(k + 1) % ring.length];
                twice += x1 * y2 - x2 * y1;
            }
            // The first ring of each polygon is its outside, the rest holes in it.
            total += (i === 0 ? 1 : -1) * Math.abs(twice / 2);
        });
    }
    return total;
}

/** Whether any two of the areas overlap - rather than only touching, or being apart. */
export function anyOverlap(areas: AreaShape[]): boolean {
    const regions = areas.map(areaRegion);
    for (let i = 0; i < regions.length; i++) {
        for (let j = i + 1; j < regions.length; j++) {
            if (regions[i].length === 0 || regions[j].length === 0) continue;
            if (regionArea(intersection(regions[i], regions[j])) > TOUCHING_MM2) return true;
        }
    }
    return false;
}

/**
 * The outline of everything the areas cover between them, as rings of
 * corners - each region's outside and its holes, to fill even-odd.
 */
export function unionRings(areas: AreaShape[]): Vertex[][] {
    const regions = areas.map(areaRegion).filter((region) => region.length > 0);
    if (regions.length === 0) return [];
    const [first, ...rest] = regions;
    const merged = union(first, ...rest);
    return merged.flatMap((polygon) => polygon.map((ring) => {
        // polygon-clipping closes each ring by repeating its first point.
        const open = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
            ? ring.slice(0, -1)
            : ring;
        return open.map(([x, y]) => makeVertex(roundPoint({ x, y })));
    }));
}
