const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Decodes Instagram JSON export Latin-1 UTF-8 Mojibake (e.g. "\u00f0\u009f\u0092\u0080" -> "💀").
 * Leaves valid Unicode and plain ASCII strings untouched.
 */
export function decodeIgMojibake(input: unknown): string {
  if (typeof input !== 'string' || !input) return '';
  let hasHighByte = false;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code > 0xff) return input;
    if (code >= 0x80) hasHighByte = true;
  }
  if (!hasHighByte) return input;

  try {
    const bytes = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) {
      bytes[i] = input.charCodeAt(i);
    }
    return utf8Decoder.decode(bytes);
  } catch {
    return input;
  }
}

/**
 * Generates clean 1-2 letter initials from a display name or handle.
 */
export function getInitials(nameOrHandle: string): string {
  const cleaned = String(nameOrHandle || '')
    .replace(/^@/, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim();
  if (!cleaned) return 'RW';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

/**
 * Extracts a shortcode from an Instagram reel/post URL if present.
 */
export function extractReelShortcode(urlOrText: string): string {
  if (!urlOrText) return '';
  const match = urlOrText.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : '';
}
