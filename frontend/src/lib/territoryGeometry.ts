import { Delaunay } from "d3-delaunay";
import { MAP_SIZE, type StaticBattlefield } from "@/lib/warMap";

/** Maximum Delaunay triangle edge length used for the territory coverage mask. */
export const MAX_COVERAGE_EDGE = 80;

function pointDistance(a: StaticBattlefield, b: StaticBattlefield): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function buildTerritoryGeometry(battlefields: StaticBattlefield[]): {
  cellPaths: string[];
  coveragePath: string;
} {
  const points = battlefields.map(
    (battlefield) => [battlefield.x, battlefield.y] as [number, number],
  );
  const delaunay = Delaunay.from(points);
  const voronoi = delaunay.voronoi([0, 0, MAP_SIZE, MAP_SIZE]);
  const fragments: string[] = [];
  for (let index = 0; index < delaunay.triangles.length; index += 3) {
    const a = battlefields[delaunay.triangles[index]];
    const b = battlefields[delaunay.triangles[index + 1]];
    const c = battlefields[delaunay.triangles[index + 2]];
    const maxEdge = Math.max(pointDistance(a, b), pointDistance(b, c), pointDistance(c, a));
    if (maxEdge <= MAX_COVERAGE_EDGE) {
      fragments.push(`M${a.x} ${a.y}L${b.x} ${b.y}L${c.x} ${c.y}Z`);
    }
  }
  return {
    cellPaths: battlefields.map((_, index) => voronoi.renderCell(index) ?? ""),
    coveragePath: fragments.join(""),
  };
}
