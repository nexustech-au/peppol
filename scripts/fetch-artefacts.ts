// Download the pinned artefacts into artefacts/cache/<set-id>/ and check every
// digest. A file whose digest differs is not written, and the run fails.
//   bun run artefacts            all sets
//   bun run artefacts <set-id>   one set
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  CACHE,
  cleanup,
  download,
  ensureCache,
  exists,
  readManifest,
  sha256,
  unzip,
} from "./artefacts-lib";

const manifest = await readManifest();
const wanted = process.argv.slice(2);
const ids = wanted.length > 0 ? wanted : Object.keys(manifest.sets);
await ensureCache();
let failed = false;
for (const id of ids) {
  const set = manifest.sets[id];
  if (set === undefined) {
    console.error(`${id}: not in the manifest`);
    failed = true;
    continue;
  }
  const target = join(CACHE, id);
  const present = await Promise.all(
    Object.entries(set.files).map(async ([path, digest]) => {
      const file = join(target, path);
      return (
        (await exists(file)) &&
        sha256(new Uint8Array(await Bun.file(file).arrayBuffer())) === digest
      );
    }),
  );
  if (present.every(Boolean)) {
    console.log(`${id}: already present and verified`);
    continue;
  }
  const bytes = await download(set.source);
  if (sha256(bytes) !== set.archive.sha256) {
    console.error(
      `${id}: the archive at ${set.source} has digest ${sha256(bytes)}, not the pinned ${set.archive.sha256}. ` +
        "It has probably been replaced by a newer release: pin it with scripts/pin-artefacts.ts after review.",
    );
    failed = true;
    continue;
  }
  const { dir, files } = await unzip(bytes);
  const byPath = new Map(
    files.map((file) => [set.kind === "ubl" ? file.slice(file.indexOf("xsd/")) : file, file]),
  );
  for (const [path, digest] of Object.entries(set.files)) {
    const source = byPath.get(path);
    const content =
      source === undefined
        ? null
        : new Uint8Array(await Bun.file(join(dir, "x", source)).arrayBuffer());
    if (content === null || sha256(content) !== digest) {
      console.error(`${id}: ${path} is missing or has the wrong digest`);
      failed = true;
      continue;
    }
    await mkdir(dirname(join(target, path)), { recursive: true });
    await Bun.write(join(target, path), content);
  }
  await cleanup(dir);
  console.log(`${id}: ${Object.keys(set.files).length} files verified into artefacts/cache/${id}`);
}
process.exit(failed ? 1 : 0);
