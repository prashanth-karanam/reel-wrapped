import { strFromU8, unzip, type Unzipped } from 'fflate';
import type { FollowUser } from '../types/reel';
import type { RawInstagramExportFile } from './instagramParser';
import { decodeHtmlEntities, parseInstagramHtmlExport } from './htmlExportParser';

/** True for chat HTML pages and JSON files inside an Instagram export ZIP. */
export function isNeededExportFile(name: string): boolean {
  const lower = String(name || '').toLowerCase().replace(/\\/g, '/');
  if (!lower || lower.endsWith('/') || lower.includes('__macosx')) return false;
  if (lower.endsWith('.json')) return true;
  if (!lower.endsWith('.html')) return false;
  if (lower.includes('/messages/inbox/') && /\/message[^/]*\.html$/.test(lower)) {
    return true;
  }
  if (/followers_and_following\/(?:followers_\d+|following)\.html$/.test(lower)) {
    return true;
  }
  // Watch history pages (export's videos_watched / watch_history / viewed_reels).
  return /(?:^|\/)(?:watch_history|watched_videos|viewed_reels|videos_watched)\.html$/.test(lower);
}

function describeZipError(message: string): string {
  if (/invalid zip|unexpected eof|corrupt|invalid|truncated/i.test(message)) {
    return 'This ZIP could not be read. It may be incomplete or damaged. Download the export from Instagram again and pick the ZIP file itself (not a file inside an unzipped folder or part of a split archive).';
  }
  return `Failed to read ZIP archive: ${message}`;
}

/** Opens an Instagram export ZIP once and returns only the files the app reads. */
export async function unzipArchive(
  zipFileOrBuffer: File | Blob | ArrayBuffer | Uint8Array
): Promise<Unzipped> {
  let uint8: Uint8Array;

  if (zipFileOrBuffer instanceof Uint8Array) {
    uint8 = zipFileOrBuffer;
  } else if (zipFileOrBuffer instanceof ArrayBuffer) {
    uint8 = new Uint8Array(zipFileOrBuffer);
  } else {
    const arrayBuf = await zipFileOrBuffer.arrayBuffer();
    uint8 = new Uint8Array(arrayBuf);
  }

  if (uint8.length === 0) {
    throw new Error('This file is empty. Choose the export .zip file that Instagram gave you.');
  }

  // ZIP files start with "PK". HTML error pages and renamed files do not.
  const looksLikeZip = uint8.length >= 4 && uint8[0] === 0x50 && uint8[1] === 0x4b;
  if (!looksLikeZip) {
    const head = strFromU8(uint8.subarray(0, 64)).trimStart().toLowerCase();
    if (head.startsWith('<')) {
      throw new Error(
        'This file is a web page, not a ZIP archive. Open the export link from Instagram again and download the .zip file.'
      );
    }
    throw new Error(
      'This file is not a ZIP archive. Choose the Instagram export .zip file itself. Do not rename it or unzip it first.'
    );
  }

  return new Promise<Unzipped>((resolve, reject) => {
    unzip(uint8, { filter: (file) => isNeededExportFile(file.name) }, (err, data) => {
      if (err) reject(new Error(describeZipError(err.message || String(err))));
      else resolve(data);
    });
  });
}

/**
 * Extracts and parses all chat threads from an Instagram export ZIP archive.
 * Supports the modern HTML chat pages (`message_*.html`), older JSON exports
 * (`message_*.json`) and prebuilt Reel Wrapped vault JSON arrays.
 */
export async function extractInstagramJsonFromUnzipped(
  unzipped: Unzipped
): Promise<RawInstagramExportFile[]> {
  const parsedFiles: RawInstagramExportFile[] = [];

  for (const [relativePath, fileBytes] of Object.entries(unzipped)) {
    const lowerPath = relativePath.toLowerCase();

    const isJson = lowerPath.endsWith('.json');
    // Newer Instagram exports ship chat pages as message_1.html under inbox/.
    const isMessageHtml =
      lowerPath.endsWith('.html') &&
      lowerPath.includes('/messages/inbox/') &&
      /\/message[^/]*\.html$/i.test(lowerPath);

    // Skip directories, mac metadata, and unrelated files
    if (
      lowerPath.endsWith('/') ||
      lowerPath.includes('__macosx') ||
      (!isJson && !isMessageHtml)
    ) {
      continue;
    }

    try {
      if (isMessageHtml) {
        const html = strFromU8(fileBytes);
        const thread = parseInstagramHtmlExport(html, relativePath);
        if (thread) {
          const htmlParts = relativePath.split(/[/\\]/);
          const fileName = htmlParts.slice(-2).join('/');
          parsedFiles.push({ fileName: fileName || relativePath, data: thread });
        }
        continue;
      }

      const text = strFromU8(fileBytes);
      const json = JSON.parse(text);

      // Check if it's an Instagram thread (contains messages array) or prebuilt vault array
      const isIgThread =
        json && typeof json === 'object' && Array.isArray((json as { messages?: unknown }).messages);
      const isVaultArray = Array.isArray(json) && json.some((item) => item?.totalReels !== undefined);

      if (isIgThread || isVaultArray) {
        // Use the base filename or parent folder for friendly display
        const pathParts = relativePath.split(/[/\\]/);
        const fileName = pathParts.slice(-2).join('/');
        parsedFiles.push({ fileName: fileName || relativePath, data: json });
      }
    } catch {
      // Ignore unparseable or corrupted JSON entries in archive
    }
  }

  return parsedFiles;
}

export async function extractInstagramJsonFromZip(
  zipFileOrBuffer: File | Blob | ArrayBuffer | Uint8Array
): Promise<RawInstagramExportFile[]> {
  const unzipped = await unzipArchive(zipFileOrBuffer);
  return extractInstagramJsonFromUnzipped(unzipped);
}

function addFollowUser(
  target: FollowUser[],
  seen: Set<string>,
  rawUsername: string,
  fullName: string = ''
): void {
  const clean = String(rawUsername || '')
    .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
    .replace(/^@/, '')
    .split(/[/?#]/)[0]
    .trim();
  if (!clean || !/^[A-Za-z0-9._]{1,40}$/.test(clean)) return;
  const key = clean.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  target.push({ username: `@${clean}`, fullName: fullName.trim() });
}

function extractFollowEntriesFromJson(json: unknown, out: FollowUser[], seen: Set<string>): void {
  const list = Array.isArray(json)
    ? json
    : json && typeof json === 'object'
    ? (json as any).relationships_following ||
      (json as any).relationships_followers ||
      (json as any).users ||
      []
    : [];
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const sld = Array.isArray((item as any).string_list_data) ? (item as any).string_list_data[0] : null;
    const value =
      sld?.value ||
      (item as any).string_map_data?.Username?.value ||
      (item as any).title ||
      (item as any).username ||
      sld?.href ||
      '';
    if (value) addFollowUser(out, seen, String(value));
  }
}

function extractFollowEntriesFromHtml(html: string, out: FollowUser[], seen: Set<string>): void {
  const hrefRe = /href="https?:\/\/(?:www\.)?instagram\.com\/(?:_u\/)?([A-Za-z0-9._]{1,40})\/?"/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefRe.exec(html))) {
    addFollowUser(out, seen, decodeHtmlEntities(match[1]));
  }
}

/** Reads followers and following lists from an Instagram export ZIP when present. */
export function extractFollowListsFromUnzipped(
  unzipped: Unzipped
): { followers: FollowUser[]; following: FollowUser[] } {
  const followers: FollowUser[] = [];
  const following: FollowUser[] = [];
  const seenFollowers = new Set<string>();
  const seenFollowing = new Set<string>();

  for (const [relativePath, fileBytes] of Object.entries(unzipped)) {
    const lower = relativePath.toLowerCase().replace(/\\/g, '/');
    const isFollowers = /followers_and_following\/followers_\d+\.(json|html)$/.test(lower);
    const isFollowing = /followers_and_following\/following\.(json|html)$/.test(lower);
    if (!isFollowers && !isFollowing) continue;

    const text = strFromU8(fileBytes);
    const target = isFollowers ? followers : following;
    const seen = isFollowers ? seenFollowers : seenFollowing;

    if (lower.endsWith('.json')) {
      try {
        extractFollowEntriesFromJson(JSON.parse(text), target, seen);
      } catch {
        // ignore malformed json
      }
    } else {
      extractFollowEntriesFromHtml(text, target, seen);
    }
  }

  return { followers, following };
}
