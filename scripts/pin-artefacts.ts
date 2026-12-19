// Pin an artefact set: download it, and write its archive and file digests to
// artefacts/manifest.json. Run when a new PINT A-NZ or UBL release is adopted:
//   bun scripts/pin-artefacts.ts <set-id> <kind> <version> <url> <published|draft>
// Review the manifest diff before committing it.
import { join } from "node:path";
import {
  type ArtefactSet,
  cleanup,
  download,
  ensureCache,
  kept,
  MANIFEST,
  type Manifest,
  readManifest,
  sha256,
  unzip,
} from "./artefacts-lib";

const [id, kind, version, source, status] = process.argv.slice(2);
if (
  !id ||
  (kind !== "pint-aunz" && kind !== "ubl") ||
  !version ||
  !source ||
  (status !== "published" && status !== "draft")
) {
  console.error(
    "usage: bun scripts/pin-artefacts.ts <set-id> <pint-aunz|ubl> <version> <url> <published|draft>",
  );
  process.exit(2);
}
await ensureCache();
const bytes = await download(source);
const { dir, files } = await unzip(bytes);
const digests: Record<string, string> = {};
for (const file of files.sort()) {
  const path = kept(kind, file);
  if (path !== null)
    digests[path] = sha256(new Uint8Array(await Bun.file(join(dir, "x", file)).arrayBuffer()));
}
await cleanup(dir);
const manifest: Manifest = await readManifest().catch(() => ({
  manifestVersion: 1,
  note: "SHA-256 digests of the official artefacts. The files themselves are never committed or packaged: download them with `bun run artefacts`.",
  sets: {},
}));
const set: ArtefactSet = {
  kind,
  version,
  source,
  status,
  archive: { sha256: sha256(bytes), bytes: bytes.length },
  files: digests,
};
manifest.sets[id] = set;
manifest.sets = Object.fromEntries(
  Object.entries(manifest.sets).sort(([a], [b]) => a.localeCompare(b)),
);
await Bun.write(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${id}: ${Object.keys(digests).length} files pinned, archive ${set.archive.sha256}`);
