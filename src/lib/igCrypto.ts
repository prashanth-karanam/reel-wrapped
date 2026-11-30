import crypto from 'node:crypto';
import sealedbox from 'tweetnacl-sealedbox-js';

export interface IgLoginKeyMeta {
  keyId: number;
  publicKeyHex: string;
  version: string;
  csrfToken?: string;
  rolloutHash?: string;
  datr?: string;
  mid?: string;
}

export function encryptInstagramPassword(
  password: string,
  publicKeyHex: string,
  keyId: number | string,
  version: string = '10',
  timestampSec: number = Math.floor(Date.now() / 1000)
): string {
  const cleanHex = String(publicKeyHex || '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(cleanHex)) {
    throw new Error('Invalid Instagram encryption public key.');
  }

  const parsedKeyId = Number(keyId);
  if (!Number.isInteger(parsedKeyId) || parsedKeyId < 0 || parsedKeyId > 255) {
    throw new Error('Invalid Instagram encryption key ID.');
  }

  const timeStr = String(Math.floor(timestampSec));
  const aesKey = crypto.randomBytes(32);
  const iv = Buffer.alloc(12, 0);

  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  cipher.setAAD(Buffer.from(timeStr, 'utf8'));
  const encryptedPassword = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const publicKeyBytes = Uint8Array.from(Buffer.from(cleanHex, 'hex'));
  const sealedKey = Buffer.from(sealedbox.seal(Uint8Array.from(aesKey), publicKeyBytes));

  const keyLenBuf = Buffer.alloc(2);
  keyLenBuf.writeUInt16LE(sealedKey.length, 0);

  const payload = Buffer.concat([
    Buffer.from([1, parsedKeyId & 0xff]),
    keyLenBuf,
    sealedKey,
    authTag,
    encryptedPassword,
  ]);

  return `#PWD_INSTAGRAM_BROWSER:${version}:${timeStr}:${payload.toString('base64')}`;
}

export function extractSetCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!setCookieHeader) return result;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) {
    const firstPart = String(raw || '').split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const val = firstPart.slice(eqIdx + 1).trim();
    if (!name || val === '""' || val === '') continue;
    result[name] = val;
  }
  return result;
}

export function mergeCookieJar(
  existing: Record<string, string>,
  setCookieHeader: string | string[] | undefined
): Record<string, string> {
  return {
    ...existing,
    ...extractSetCookies(setCookieHeader),
  };
}

export function formatCookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .filter(([, val]) => val !== undefined && val !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export function parseInstagramLoginMeta(
  headers: Record<string, string | string[] | undefined>,
  bodyText: string = ''
): IgLoginKeyMeta | null {
  const getHeader = (name: string): string => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    if (Array.isArray(val)) return String(val[0] || '');
    return String(val || '');
  };

  let keyIdStr = getHeader('ig-set-password-encryption-web-key-id');
  let pubKeyHex = getHeader('ig-set-password-encryption-web-pub-key');
  let version = getHeader('ig-set-password-encryption-web-key-version') || '';

  if (!keyIdStr || !pubKeyHex) {
    // Parse strictly within the InstagramPasswordEncryption config object first
    // so unrelated "version":2 fields in page HTML are never matched.
    const encBlockMatch = bodyText.match(
      /"InstagramPasswordEncryption"[^{]*(\{[^}]*"public_key"\s*:\s*"[0-9a-fA-F]{64}"[^}]*\})/
    );
    const localBlockMatch =
      encBlockMatch ||
      bodyText.match(/(\{[^{}]*"key_id"\s*:\s*"?\d+"?[^{}]*"public_key"\s*:\s*"[0-9a-fA-F]{64}"[^{}]*\})/) ||
      bodyText.match(/(\{[^{}]*"public_key"\s*:\s*"[0-9a-fA-F]{64}"[^{}]*"key_id"\s*:\s*"?\d+"?[^{}]*\})/);

    const scope = localBlockMatch ? localBlockMatch[1] : bodyText;
    const keyIdMatch = scope.match(/"key_id"\s*:\s*"?(\d+)"?/);
    const pubKeyMatch = scope.match(/"public_key"\s*:\s*"([0-9a-fA-F]{64})"/);
    const verMatch = localBlockMatch ? scope.match(/"version"\s*:\s*"?(\d+)"?/) : null;

    if (keyIdMatch && pubKeyMatch) {
      keyIdStr = keyIdMatch[1];
      pubKeyHex = pubKeyMatch[1];
      if (verMatch) version = verMatch[1];
    }
  }

  if (!version) version = '10';

  const csrfToken = bodyText.match(/"csrf_token"\s*:\s*"([^"]+)"/)?.[1];
  const rolloutHash =
    bodyText.match(/"rollout_hash"\s*:\s*"([^"]+)"/)?.[1] ||
    bodyText.match(/"client_revision"\s*:\s*(\d+)/)?.[1];
  const datr = bodyText.match(/"_js_datr"\s*:\s*\{\s*"value"\s*:\s*"([^"]+)"/)?.[1];
  const mid = bodyText.match(/"_js_mid"\s*:\s*\{\s*"value"\s*:\s*"([^"]+)"/)?.[1];

  if (!keyIdStr || !/^[0-9a-fA-F]{64}$/.test(pubKeyHex)) {
    return null;
  }

  const keyId = Number(keyIdStr);
  if (!Number.isInteger(keyId) || keyId < 0 || keyId > 255) {
    return null;
  }

  return {
    keyId,
    publicKeyHex: pubKeyHex,
    version,
    csrfToken,
    rolloutHash,
    datr,
    mid,
  };
}

export function sanitizeInstagramChallengePath(rawUrl: string): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const u = trimmed.startsWith('/')
      ? new URL(trimmed, 'https://www.instagram.com')
      : new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || (host !== 'www.instagram.com' && host !== 'instagram.com')) {
      return null;
    }
    if (
      !u.pathname.startsWith('/challenge') &&
      !u.pathname.startsWith('/api/v1/challenge') &&
      !u.pathname.startsWith('/accounts/')
    ) {
      return null;
    }
    return `${u.pathname}${u.search}`;
  } catch {
    return null;
  }
}

export function toInstagramChallengeApiPath(safePath: string): string {
  if (safePath.startsWith('/api/v1/')) return safePath;
  if (safePath.startsWith('/challenge')) return `/api/v1${safePath}`;
  return safePath;
}

