import type { FriendDossier } from '../types/reel';
import {
  buildFriendsFromDirectInbox,
  extractDirectItemData,
  parseTimestampMs,
} from './directInboxParser';

interface AndroidReelWrappedNative {
  startOfficialInstagramLogin: () => void;
  cancelOfficialInstagramLogin?: () => void;
  fetchInstagramApi: (apiPathAndQuery: string, cookieHeader: string) => string;
  savePngDataUrl?: (dataUrl: string, filename: string) => boolean;
}

declare global {
  interface Window {
    AndroidReelWrapped?: AndroidReelWrappedNative;
    __onAndroidInstagramLoginResult?: (payloadJson: string) => void;
  }
}

export function isAndroidApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.AndroidReelWrapped);
}

function parseSessionCookieBasics(rawInput: string): {
  sessionid: string;
  dsUserId: string;
  csrftoken: string;
  cookieHeader: string;
} {
  const trimmed = String(rawInput || '').trim();
  const extra = new Map<string, string>();
  let sessionid = '';
  let dsUserId = '';
  let csrftoken = '';

  if (trimmed.includes('sessionid=')) {
    for (const part of trimmed.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (!k || !v) continue;
      if (k === 'sessionid') {
        try {
          sessionid = decodeURIComponent(v);
        } catch {
          sessionid = v;
        }
      } else if (k === 'ds_user_id') {
        dsUserId = v;
      } else if (k === 'csrftoken') {
        csrftoken = v;
      } else {
        extra.set(k, v);
      }
    }
  } else {
    try {
      sessionid = decodeURIComponent(trimmed);
    } catch {
      sessionid = trimmed;
    }
  }

  if (!dsUserId && sessionid) {
    const firstPart = sessionid.split(/%3A|:/)[0];
    if (/^\d+$/.test(firstPart)) dsUserId = firstPart;
  }

  const parts = [`sessionid=${encodeURIComponent(sessionid)}`];
  if (dsUserId) parts.push(`ds_user_id=${dsUserId}`);
  if (csrftoken) parts.push(`csrftoken=${csrftoken}`);
  for (const [k, v] of extra.entries()) parts.push(`${k}=${v}`);

  return { sessionid, dsUserId, csrftoken, cookieHeader: parts.join('; ') };
}

export function androidFetchDirectJson(
  apiPathAndQuery: string,
  cookieHeader: string
): { status: number; json: any | null } {
  const bridge = window.AndroidReelWrapped;
  if (!bridge) {
    return { status: 0, json: null };
  }
  try {
    const raw = bridge.fetchInstagramApi(apiPathAndQuery, cookieHeader);
    const outer = JSON.parse(raw);
    let parsed: any = null;
    try {
      parsed = outer.body ? JSON.parse(outer.body) : null;
    } catch {
      parsed = null;
    }
    return { status: Number(outer.status || 0), json: parsed };
  } catch {
    return { status: 0, json: null };
  }
}

export async function androidScanSession(
  rawCookie: string,
  maxPages: number = 3
): Promise<{
  ok: true;
  username: string;
  friends: FriendDossier[];
  sessionCookie: string;
} | {
  ok: false;
  message: string;
}> {
  const parsedAuth = parseSessionCookieBasics(rawCookie);
  if (!parsedAuth.sessionid) {
    return { ok: false, message: 'Could not find a valid sessionid cookie.' };
  }

  const inboxRes = androidFetchDirectJson(
    'direct_v2/inbox/?persistentBadging=true&folder=&limit=20&thread_message_limit=25',
    parsedAuth.cookieHeader
  );

  if (!inboxRes.json || inboxRes.status >= 400 || !inboxRes.json?.inbox) {
    const detail = inboxRes.json?.message || `HTTP ${inboxRes.status}`;
    return {
      ok: false,
      message: `Instagram denied inbox access (${detail}). Please sign in again.`,
    };
  }

  const built = await buildFriendsFromDirectInbox(
    inboxRes.json,
    parsedAuth.dsUserId,
    maxPages,
    async (p) => androidFetchDirectJson(p, parsedAuth.cookieHeader)
  );

  return {
    ok: true,
    username: built.username,
    friends: built.friends,
    sessionCookie: parsedAuth.cookieHeader,
  };
}

export async function androidScanThread(
  rawCookie: string,
  threadId: string,
  startCursor: string,
  pages: number = 5
): Promise<{
  ok: boolean;
  viewerPk: string;
  items: any[];
  nextCursor: string | null;
  hasOlder: boolean;
  message?: string;
}> {
  const parsedAuth = parseSessionCookieBasics(rawCookie);
  let cursor: string | null = startCursor;
  let hasOlder = true;
  const collected: any[] = [];

  for (let p = 0; p < pages && hasOlder && cursor; p++) {
    const tRes = androidFetchDirectJson(
      `direct_v2/threads/${encodeURIComponent(threadId)}/?cursor=${encodeURIComponent(cursor)}&limit=40`,
      parsedAuth.cookieHeader
    );
    if (tRes.status !== 200 || !tRes.json) break;
    const pageThread = tRes.json?.thread;
    const pageItems: any[] = pageThread?.items || [];
    for (const item of pageItems) {
      const extracted = extractDirectItemData(item);
      const tsMs = parseTimestampMs(item.timestamp);
      if (extracted.isReel) {
        collected.push({
          id: String(item.item_id || ''),
          userId: String(item.user_id || ''),
          timestampMs: tsMs,
          isReel: true,
          ownerHandle: extracted.ownerHandle,
          captionText: extracted.captionText,
          shortcode: extracted.shortcode,
          reelUrl: extracted.reelUrl,
          videoUrl: extracted.videoUrl,
        });
      }
    }
    cursor = pageThread?.oldest_cursor || null;
    hasOlder = Boolean(pageThread?.has_older && cursor && pageItems.length > 0);
  }

  return {
    ok: true,
    viewerPk: parsedAuth.dsUserId,
    items: collected,
    nextCursor: cursor,
    hasOlder,
  };
}

export function androidStartOfficialLogin(): Promise<{
  status: 'ok' | 'cancelled' | 'error';
  username?: string;
  friends?: FriendDossier[];
  sessionCookie?: string;
  message?: string;
}> {
  const bridge = window.AndroidReelWrapped;
  if (!bridge) {
    return Promise.resolve({ status: 'error', message: 'Android bridge unavailable.' });
  }

  return new Promise((resolve) => {
    window.__onAndroidInstagramLoginResult = async (payloadJson: string) => {
      window.__onAndroidInstagramLoginResult = undefined;
      try {
        const data = JSON.parse(payloadJson);
        if (data.status !== 'ok' || !data.sessionCookie) {
          resolve({
            status: data.status === 'cancelled' ? 'cancelled' : 'error',
            message: data.message || 'Instagram login was cancelled.',
          });
          return;
        }
        const scan = await androidScanSession(String(data.sessionCookie), 3);
        if (!scan.ok) {
          resolve({ status: 'error', message: scan.message });
          return;
        }
        resolve({
          status: 'ok',
          username: scan.username,
          friends: scan.friends,
          sessionCookie: scan.sessionCookie,
        });
      } catch (err: any) {
        resolve({ status: 'error', message: err?.message || 'Failed to parse Android login result.' });
      }
    };

    bridge.startOfficialInstagramLogin();
  });
}

export function androidSavePngDataUrl(dataUrl: string, filename: string): boolean {
  const bridge = window.AndroidReelWrapped;
  if (!bridge?.savePngDataUrl) return false;
  try {
    return Boolean(bridge.savePngDataUrl(dataUrl, filename));
  } catch {
    return false;
  }
}
