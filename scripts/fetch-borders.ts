/**
 * Downloads the hour-cut subset of aourednik/historical-basemaps (GPL-3.0), simplifies each snapshot
 * with mapshaper (the raw files are 1–3 MB and re-triangulate with a visible hitch), validates the
 * result and writes public/data/borders/*.geojson + index.json.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import mapshaper from "mapshaper";
import { BorderSnapshotSchema, SnapshotIndexSchema } from "../src/lib/data/schemas";
import { SNAPSHOT_YEARS, UPSTREAM_SNAPSHOT_BASE, snapshotFileName } from "../src/lib/data/paths";

const UA =
  process.env["WIKI_USER_AGENT"] ?? "WorldHistoryWeb/0.1 (https://github.com/AGI-Junkie/WHW)";
const OUT_DIR = path.join(process.cwd(), "public/data/borders");
const INDEX = path.join(OUT_DIR, "index.json");

async function writeAtomically(target: string, contents: string): Promise<void> {
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, contents);
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

async function fetchSnapshot(year: number): Promise<string> {
  const name = snapshotFileName(year);
  const res = await fetch(UPSTREAM_SNAPSHOT_BASE + name, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.text();
}

async function simplify(raw: string): Promise<string> {
  const out = await mapshaper.applyCommands(
    "-i in.geojson -simplify 12% keep-shapes -clean -o out.geojson format=geojson precision=0.001",
    { "in.geojson": raw },
  );
  const result = out["out.geojson"];
  if (!result) throw new Error("mapshaper produced no output");
  return typeof result === "string" ? result : result.toString("utf8");
}

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const hash = createHash("sha256");
  for (const file of [
    "scripts/fetch-borders.ts",
    "src/lib/data/paths.ts",
    "src/lib/data/schemas.ts",
    "pnpm-lock.yaml",
  ]) {
    hash.update(await readFile(file));
  }
  const cacheKey = hash.digest("hex");
  const cachedYears = new Set<number>();
  if (!process.env["FORCE"]) {
    try {
      const index = JSON.parse(await readFile(INDEX, "utf8"));
      if (index.cacheKey === cacheKey) {
        SnapshotIndexSchema.parse(index).years.forEach((year) => cachedYears.add(year));
      }
    } catch {
      // Missing or corrupt index: don't trust the existing snapshots.
    }
  }
  const done: number[] = [];
  for (const year of SNAPSHOT_YEARS) {
    const name = snapshotFileName(year);
    const target = path.join(OUT_DIR, name);
    if (cachedYears.has(year)) {
      try {
        BorderSnapshotSchema.parse(JSON.parse(await readFile(target, "utf8")));
        done.push(year);
        console.log(`${name}: already present (FORCE=1 to refetch)`);
        continue;
      } catch {
        console.warn(`${name}: missing or invalid cache entry, rebuilding`);
      }
    }
    try {
      const raw = await fetchSnapshot(year);
      const simplified = await simplify(raw);
      // Drop non-polygon rows and polygons that collapse to an empty array during simplification.
      const raw2 = JSON.parse(simplified) as {
        features?: { geometry?: { type?: string; coordinates?: unknown } | null }[];
      };
      const polygonsOnly = {
        type: "FeatureCollection",
        features: (raw2.features ?? []).filter(
          (f) =>
            f.geometry &&
            (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon") &&
            !(Array.isArray(f.geometry.coordinates) && f.geometry.coordinates.length === 0),
        ),
      };
      const parsed = BorderSnapshotSchema.parse(polygonsOnly);
      const json = JSON.stringify(parsed);
      await writeAtomically(target, json);
      done.push(year);
      console.log(
        `${name}: ${parsed.features.length} polygons, ${(raw.length / 1e6).toFixed(2)} MB → ${(json.length / 1e6).toFixed(2)} MB`,
      );
    } catch (e) {
      console.error(`${name}: FAILED —`, e instanceof Error ? e.message : e);
    }
  }
  console.log(`index.json: ${done.length}/${SNAPSHOT_YEARS.length} snapshots`);
  // A partial set would ship a site whose borders silently jump between snapshots, so any miss fails the build.
  if (done.length < SNAPSHOT_YEARS.length) {
    const missing = SNAPSHOT_YEARS.filter((y) => !done.includes(y));
    console.error(`Missing border snapshots: ${missing.join(", ")}`);
    process.exit(1);
  }
  await writeAtomically(INDEX, JSON.stringify({ years: done, cacheKey }));
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
