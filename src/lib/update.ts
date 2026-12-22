import { APP_VERSION_CODE, APP_VERSION_NAME, UPDATE_URL } from '../version';
import { invokeBridgeAsync } from './androidGraphql';

export interface UpdateInfo {
  versionCode: number;
  versionName: string;
  url: string;
  message: string;
  notes: string[];
}

export interface UpdateCheckOutcome {
  update: UpdateInfo | null;
  error?: string;
}

const RELEASES_LATEST_API_URL =
  'https://api.github.com/repos/prashanth-karanam/reel-wrapped/releases/latest';

export function compareVersionNames(remote: string, local: string): number {
  const parse = (v: string) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('.')
      .map((part) => {
        const m = part.match(/^\d+/);
        return m ? Number(m[0]) : 0;
      });
  const a = parse(remote);
  const b = parse(local);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  return 0;
}

export function parseUpdateManifest(
  data: any,
  currentVersionCode: number = APP_VERSION_CODE,
  currentVersionName: string = APP_VERSION_NAME
): UpdateInfo | null {
  if (!data || typeof data !== 'object') return null;
  const versionCode = Number(data?.versionCode ?? 0);
  const versionName = String(data?.versionName || data?.version || versionCode || '').trim();
  const url = String(data?.apkUrl || data?.latestApkUrl || data?.url || '').trim();
  if (!url) return null;

  const hasNewerCode = Number.isFinite(versionCode) && versionCode > currentVersionCode;
  const hasNewerName =
    (!Number.isFinite(versionCode) || versionCode <= 0) &&
    Boolean(versionName) &&
    compareVersionNames(versionName, currentVersionName) > 0;
  if (!hasNewerCode && !hasNewerName) return null;

  return {
    versionCode: Number.isFinite(versionCode) && versionCode > 0 ? versionCode : currentVersionCode + 1,
    versionName: versionName || String(versionCode),
    url,
    message: String(data?.message || 'A new version of InstaOne is ready.'),
    notes: Array.isArray(data?.notes) ? data.notes.map(String).filter(Boolean) : [],
  };
}

export function parseLatestReleasePayload(
  release: any,
  currentVersionCode: number = APP_VERSION_CODE,
  currentVersionName: string = APP_VERSION_NAME
): UpdateInfo | null {
  if (!release || typeof release !== 'object') return null;
  const tag = String(release.tag_name || '').trim();
  const versionName = tag.replace(/^v/i, '');
  const body = String(release.body || '');
  const codeMatch = body.match(/versionCode\s*[:=]\s*(\d+)/i);
  const versionCode = codeMatch ? Number(codeMatch[1]) : 0;

  const assets: any[] = Array.isArray(release.assets) ? release.assets : [];
  const apkAsset =
    assets.find((a) => /instaone-v.*\.apk$/i.test(String(a?.name || ''))) ||
    assets.find((a) => /\.apk$/i.test(String(a?.name || '')));
  const apkUrl = String(apkAsset?.browser_download_url || '').trim();
  if (!apkUrl) return null;

  const notes = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^versionCode\s*[:=]/i.test(line));

  return parseUpdateManifest(
    {
      versionCode: versionCode || undefined,
      versionName,
      apkUrl,
      message: notes[0]
        ? `InstaOne v${versionName}: ${notes[0]}`
        : `InstaOne v${versionName} is ready.`,
      notes: notes.slice(0, 4),
    },
    currentVersionCode,
    currentVersionName
  );
}

/**
 * Parses a raw JSON string delivered by the Android native updater (either
 * update.json or a synthesized /releases/latest payload).
 */
export function parseNativeUpdatePayload(
  rawJson: string | null | undefined,
  currentVersionCode: number = APP_VERSION_CODE,
  currentVersionName: string = APP_VERSION_NAME
): UpdateInfo | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object' && 'tag_name' in parsed && !('apkUrl' in parsed)) {
      return parseLatestReleasePayload(parsed, currentVersionCode, currentVersionName);
    }
    return parseUpdateManifest(parsed, currentVersionCode, currentVersionName);
  } catch {
    return null;
  }
}

/**
 * Reads the GitHub update manifest (preferring Android's multi-host native
 * fetcher when inside the APK, falling back to browser fetch + GitHub
 * Releases API). Distinguishes "already latest" from network failures.
 */
export async function checkForUpdateDetailed(): Promise<UpdateCheckOutcome> {
  let sawValidResponse = false;

  const bridge = typeof window !== 'undefined' ? (window as any).AndroidReelWrapped : undefined;
  if (bridge?.fetchUpdateManifestAsync) {
    try {
      const raw = await invokeBridgeAsync(
        (reqId) => bridge.fetchUpdateManifestAsync(reqId),
        12_000
      );
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (parsed.ok && parsed.body) {
            sawValidResponse = true;
            const info = parseNativeUpdatePayload(String(parsed.body));
            if (info) return { update: info };
          } else if (parsed.tag_name) {
            sawValidResponse = true;
            const info = parseLatestReleasePayload(parsed);
            if (info) return { update: info };
          } else if ('versionCode' in parsed || 'apkUrl' in parsed) {
            sawValidResponse = true;
            const info = parseUpdateManifest(parsed);
            if (info) return { update: info };
          }
        }
      }
    } catch {
      // fall through to WebView fetch
    }
  }

  try {
    const res = await fetch(`${UPDATE_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) {
      sawValidResponse = true;
      const data = await res.json();
      const info = parseUpdateManifest(data, APP_VERSION_CODE, APP_VERSION_NAME);
      if (info) return { update: info };
    }
  } catch {
    // try GitHub Releases API fallback
  }

  try {
    const res = await fetch(RELEASES_LATEST_API_URL, { cache: 'no-store' });
    if (res.ok) {
      sawValidResponse = true;
      const data = await res.json();
      const info = parseLatestReleasePayload(data, APP_VERSION_CODE, APP_VERSION_NAME);
      if (info) return { update: info };
    }
  } catch {
    // network unreachable
  }

  if (sawValidResponse) {
    return { update: null };
  }
  return {
    update: null,
    error: 'Could not reach GitHub to check for updates. Check your connection.',
  };
}

/**
 * Backwards-compatible wrapper returning UpdateInfo when a newer build exists.
 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  const outcome = await checkForUpdateDetailed();
  return outcome.update;
}
