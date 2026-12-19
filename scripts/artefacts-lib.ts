// Shared by fetch-artefacts.ts and pin-artefacts.ts. The OpenPeppol and OASIS
// files are downloaded into artefacts/cache (git-ignored) and checked against
// artefacts/manifest.json, which holds SHA-256 digests only: OpenPeppol does
// not allow the PINT rules to be redistributed.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { join, relative } from "node:path";

export const ROOT = new URL("..", import.meta.url).pathname;
export const MANIFEST = join(ROOT, "artefacts/manifest.json");
export const CACHE = join(ROOT, "artefacts/cache");

export interface ArtefactSet {
  /** What the set is: the validator picks files by this. */
  kind: "pint-aunz" | "ubl";
  version: string;
  /** Where the archive is downloaded from. */
  source: string;
  /** "published" or "draft" (a release only on test-docs.peppol.eu). */
  status: "published" | "draft";
  archive: { sha256: string; bytes: number };
  /** Path inside the set's folder -> SHA-256 of the file. */
  files: Record<string, string>;
}

export interface Manifest {
  manifestVersion: 1;
  note: string;
  sets: Record<string, ArtefactSet>;
}

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function readManifest(): Promise<Manifest> {
  return JSON.parse(await readFile(MANIFEST, "utf8")) as Manifest;
}

export async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Unzip into a fresh temporary folder and return it with every file's relative path. */
export async function unzip(bytes: Uint8Array): Promise<{ dir: string; files: string[] }> {
  const dir = await mkdtemp(join(CACHE, ".unzip-"));
  const archive = join(dir, "archive.zip");
  await Bun.write(archive, bytes);
  const out = join(dir, "x");
  const run = Bun.spawnSync(["unzip", "-q", "-o", archive, "-d", out]);
  if (run.exitCode !== 0) throw new Error(`unzip failed: ${run.stderr.toString()}`);
  return { dir, files: (await walk(out)).map((file) => relative(out, file)) };
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory() ? walk(join(dir, entry.name)) : Promise.resolve([join(dir, entry.name)]),
    ),
  );
  return nested.flat();
}

export async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

export async function ensureCache(): Promise<void> {
  await mkdir(CACHE, { recursive: true });
}

export async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/** Which files of an archive a set keeps: the rules, code lists and examples, or the XSDs. */
export function kept(kind: ArtefactSet["kind"], path: string): string | null {
  if (kind === "ubl") {
    const at = path.indexOf("xsd/");
    return at === -1 || !path.endsWith(".xsd") ? null : path.slice(at);
  }
  return /^trn-(invoice|creditnote)\/(schematron\/.*\.sch|codelist\/.*\.gc|example\/.*\.xml)$/.test(
    path,
  )
    ? path
    : null;
}
