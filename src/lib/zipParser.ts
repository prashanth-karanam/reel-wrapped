import { strFromU8, unzip, type Unzipped } from 'fflate';
import type { RawInstagramExportFile } from './instagramParser';
import { parseInstagramHtmlExport } from './htmlExportParser';

/** True for chat HTML pages and JSON files inside an Instagram export ZIP. */
export function isNeededExportFile(name: string): boolean {
  const lower = String(name || '').toLowerCase().replace(/\\/g, '/');
  if (!lower || lower.endsWith('/') || lower.includes('__macosx')) return false;
  if (lower.endsWith('.json')) return true;
  if (!lower.endsWith('.html')) return false;
  if (lower.includes('/messages/inbox/') && /\/message[^/]*\.html$/.test(lower)) {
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
