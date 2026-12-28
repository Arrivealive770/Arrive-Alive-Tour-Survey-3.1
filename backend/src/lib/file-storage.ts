import { mkdir, readFile, writeFile, unlink } from "fs/promises";
import { existsSync } from "fs";
import { join, extname } from "path";
import { randomUUID } from "crypto";
import { env } from "../env";

/**
 * File storage on the server's own disk.
 *
 * Overlays, event artwork and finished pledge photos used to be pushed to
 * storage.vibecodeapp.com. That only ever worked from inside Vibecode: the
 * storage service identifies the project from the calling sandbox, so the same
 * request from the desktop server has no project to land in and is rejected.
 * The visible symptom was an overlay upload that failed with no useful reason.
 *
 * Everything is written to ./uploads instead, which src/index.ts already serves
 * at /uploads/*, and which the nightly backup already covers. The tour's server
 * now owns its own files and needs nothing from Vibecode to run.
 */

const UPLOADS_DIR = join(process.cwd(), "uploads");

const ensureUploadsDir = async () => {
  if (!existsSync(UPLOADS_DIR)) {
    await mkdir(UPLOADS_DIR, { recursive: true });
  }
};

/** Mirrors the response shape the remote storage service used to return. */
export interface StoredFile {
  id: string;
  url: string;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
}

const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

const TYPE_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/**
 * Absolute URL for a stored file.
 *
 * Absolute rather than "/uploads/x.png" because the tablets render these
 * straight into an <Image>, which cannot resolve a server-relative path. The
 * server itself never opens this URL: it reads the file (see loadImage below).
 * BACKEND_URL is whatever the desktop is reachable as (the Tailscale address in
 * the field), so the address only lives in one place.
 */
export function publicUrlFor(filename: string): string {
  return `${env.BACKEND_URL.replace(/\/$/, "")}/uploads/${filename}`;
}

/**
 * Write bytes to the uploads directory and return where they can be reached.
 *
 * `preferredName` is only used for its extension and to remember what the
 * operator called the file; the stored name is always a fresh UUID so two
 * uploads of "frame.png" cannot overwrite each other.
 */
export async function storeFile(options: {
  buffer: Buffer;
  preferredName?: string;
  contentType?: string;
}): Promise<StoredFile> {
  await ensureUploadsDir();

  const originalFilename = options.preferredName?.trim() || "upload";
  const contentType = options.contentType?.trim() || "application/octet-stream";
  const extension =
    extname(originalFilename).toLowerCase() ||
    EXTENSION_BY_TYPE[contentType.toLowerCase()] ||
    "";

  const id = randomUUID();
  const filename = `${id}${extension}`;

  await writeFile(join(UPLOADS_DIR, filename), options.buffer);

  return {
    id: filename,
    url: publicUrlFor(filename),
    originalFilename,
    contentType,
    sizeBytes: options.buffer.length,
  };
}

/**
 * Delete a stored file. Best-effort: a missing file is the desired end state,
 * so this never throws and never blocks a purge or a delete.
 */
export async function deleteStoredFile(idOrUrl: string): Promise<void> {
  try {
    const filename = storedFilenameFor(idOrUrl);
    if (!filename) return;
    await unlink(join(UPLOADS_DIR, filename));
  } catch {
    // Already gone, or never ours to begin with.
  }
}

/**
 * Pull the on-disk filename out of either a bare id or a /uploads/ URL.
 * Returns null for anything that isn't ours — remote URLs from before the
 * move to local storage still exist in the database and must be left alone.
 */
export function storedFilenameFor(idOrUrl: string): string | null {
  if (!idOrUrl) return null;

  const name = idOrUrl.includes("/uploads/")
    ? ((idOrUrl.split("/uploads/").pop() ?? "").split(/[?#]/)[0] ?? "")
    : idOrUrl; // A bare id, as stored in Overlay.fileId.

  // Reject anything path-like so a crafted value cannot climb out of the
  // uploads directory. Backslashes too: the live server runs on Windows, where
  // they separate folders just as well.
  if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) {
    return null;
  }
  return name;
}

/** Is this one of our own /uploads/ files, whichever address it was stored under? */
export function isUploadUrl(url: string): boolean {
  return url.includes("/uploads/");
}

const NETWORK_IMAGE_TIMEOUT_MS = 20_000;

/**
 * The bytes of an image, given the URL stored for it.
 *
 * Files this server holds are read straight off disk, never over HTTP. The
 * stored URL is the address the TABLETS use, and a computer cannot always open
 * its own Tailscale address: when it couldn't, no pledge photo could be framed
 * and none could be attached to its email, while the tablets went on showing
 * the photos perfectly. The address is ignored for the same reason — a photo
 * handled while the backup computer was in charge carries the backup's.
 *
 * Throws with a readable reason when the image can't be had.
 */
export async function loadImage(url: string): Promise<{ buffer: Buffer; contentType: string }> {
  const filename = isUploadUrl(url) ? storedFilenameFor(url) : null;

  if (filename) {
    const contentType = TYPE_BY_EXTENSION[extname(filename).toLowerCase()] ?? "image/jpeg";
    try {
      return { buffer: await readFile(join(UPLOADS_DIR, filename)), contentType };
    } catch {
      if (url.startsWith("/") || url === publicUrlFor(filename)) {
        throw new Error("The photo is no longer on this server");
      }
      // Stored under another address, so another computer may still have it.
    }
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(NETWORK_IMAGE_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The photo could not be downloaded (HTTP ${response.status})`);
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get("content-type") || "image/jpeg",
  };
}
