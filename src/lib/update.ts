import { APP_VERSION_CODE, UPDATE_URL } from '../version';

export interface UpdateInfo {
  versionCode: number;
  versionName: string;
  url: string;
  message: string;
  notes: string[];
}

export function parseUpdateManifest(
  data: any,
  currentVersionCode: number = APP_VERSION_CODE
): UpdateInfo | null {
  if (!data || typeof data !== 'object') return null;
  const versionCode = Number(data?.versionCode ?? 0);
  const url = String(data?.apkUrl || data?.latestApkUrl || data?.url || '').trim();
  if (!Number.isFinite(versionCode) || versionCode <= currentVersionCode || !url) return null;
  return {
    versionCode,
    versionName: String(data?.versionName || data?.version || versionCode),
    url,
    message: String(data?.message || 'A new version of InstaOne is ready.'),
    notes: Array.isArray(data?.notes) ? data.notes.map(String).filter(Boolean) : [],
  };
}

/**
 * Reads the GitHub update manifest and returns the update when it is newer
 * than this build. Network errors and bad JSON return null so a missing
 * network never blocks the app.
 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  try {
    const res = await fetch(`${UPDATE_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    return parseUpdateManifest(data, APP_VERSION_CODE);
  } catch {
    return null;
  }
}
