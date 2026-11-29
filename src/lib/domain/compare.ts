import type { BorderFeature } from "@/lib/data/schemas";
import type { GlobePath } from "@/lib/domain/globe-shapes";

/** Every outer and inner ring of a snapshot as a surface line, for the compare overlay. */
export function featureOutlines(features: readonly BorderFeature[], color: string): GlobePath[] {
  const out: GlobePath[] = [];
  features.forEach((f, i) => {
    const g = f.geometry;
    const rings = g.type === "MultiPolygon" ? g.coordinates.flat(1) : g.coordinates;
    rings.forEach((ring, j) => {
      if (ring.length > 1) out.push({ id: `${i}:${j}`, points: ring, color });
    });
  });
  return out;
}
