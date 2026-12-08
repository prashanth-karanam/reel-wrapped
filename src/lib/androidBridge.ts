import type { FriendDossier } from '../types/reel';
import {
  buildFriendsFromDirectInbox,
  extractDirectItemData,
  parseTimestampMs,
} from './directInboxParser';
import {
  androidGraphQLThreadItems,
  androidGraphQLThreadItemsAsync,
  buildFriendsFromGraphQL,
  FULL_HISTORY_PAGE_COUNT,
  INITIAL_PAGE_COUNT,
} from './androidGraphql';

  interface AndroidReelWrappedNative {
  startOfficialInstagramLogin: () => void;
  cancelOfficialInstagramLogin?: () => void;
  getSavedInstagramCookies?: () => string;
  fetchInstagramApi: (apiPathAndQuery: string, cookieHeader: string) => string;
  fetchInstagramGraphQL?: (
    friendlyName: string,
    docId: string,
    variablesJson: string,
    cookieHeader: string
  ) => string;
  getInstagramViewer?: (cookieHeader: string) => string;
  savePngDataUrl?: (dataUrl: string, filename: string) => boolean;
  /** Opens the native auto-scrolling feed reader. */
  startFeedScan?: () => void;
}

let loginInFlight = false;

declare global {
  interface Window {
    AndroidReelWrapped?: AndroidReelWrappedNative;
    __onAndroidInstagramLoginResult?: (payloadJson: string) => void;
  }
}

export function isAndroidApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.AndroidReelWrapped);
}

export function getAndroidSavedCookies(): string {
  try {
    return String(window.AndroidReelWrapped?.getSavedInstagramCookies?.() || '').trim();
  } catch {
    return '';
  }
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

/**
 * Reads the signed-in user's own profile (username + avatar).
 *
 * `api/v1/accounts/current_user/` is the *app* endpoint and rejects these web
 * headers, so the lookup goes through web_profile_info — the endpoint the
 * browser client itself calls — after resolving the username natively from the
 * signed-in inbox page. Best-effort: the header falls back to initials.
 */
export function androidFetchViewerProfile(
  rawCookie: string
): { username: string; avatarUrl: string; pk: string } | null {
  const parsedAuth = parseSessionCookieBasics(rawCookie);
  if (!parsedAuth.sessionid) return null;

  let username = '';
  try {
    username = String(
      window.AndroidReelWrapped?.getInstagramViewer?.(parsedAuth.cookieHeader) || ''
    ).trim();
  } catch {
    username = '';
  }

  if (username) {
    const res = androidFetchDirectJson(
      `api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
      parsedAuth.cookieHeader
    );
    const user = res.json?.data?.user || null;
    if (user) {
      const avatarUrl = String(
        user.profile_pic_url_hd ||
          user.profile_pic_url ||
          user.hd_profile_pic_url_info?.url ||
          ''
      );
      return {
        username: String(user.username || username),
        avatarUrl,
        pk: String(user.id || parsedAuth.dsUserId || ''),
      };
    }
  }

  const candidates = [
    'api/v1/accounts/current_user/?edit=true',
    'api/v1/accounts/current_user/',
  ];
  for (const path of candidates) {
    const res = androidFetchDirectJson(path, parsedAuth.cookieHeader);
    const user = res.json?.user || res.json?.logged_in_user || null;
    if (!user) continue;
    const avatarUrl = String(
      user.profile_pic_url_hd ||
        user.profile_pic_url ||
        user.hd_profile_pic_url_info?.url ||
        ''
    );
    const accountName = String(user.username || '');
    if (!avatarUrl && !accountName) continue;
    return { username: accountName, avatarUrl, pk: String(user.pk || parsedAuth.dsUserId || '') };
  }
  return null;
}

export interface AndroidScanOptions {
  /** Index of the first inbox thread to read (manual "load more" paging). */
  threadOffset?: number;
  /** Threads read in this pass. */
  threadLimit?: number;
  /** Skip the extra profile lookup when the avatar is already known. */
  skipViewerProfile?: boolean;
}

export interface AndroidScanSuccess {
  ok: true;
  username: string;
  friends: FriendDossier[];
  sessionCookie: string;
  viewerAvatar: string;
  viewerPk: string;
  totalThreads: number;
  nextOffset: number;
  hasMoreThreads: boolean;
}

export async function androidScanSession(
  rawCookie: string,
  maxPages: number = 3,
  onProgress?: (count: number, name: string) => void,
  onPartial?: (friends: FriendDossier[]) => void,
  options?: AndroidScanOptions
): Promise<AndroidScanSuccess | { ok: false; message: string }> {
  const parsedAuth = parseSessionCookieBasics(rawCookie);
  if (!parsedAuth.sessionid) {
    return { ok: false, message: 'Could not find a valid sessionid cookie.' };
  }

  // The viewer's own picture only changes between sign-ins, so the extra lookup
  // is skipped for the follow-up "load more" passes.
  let viewerAvatar = '';
  let profileUsername = '';
  if (!options?.skipViewerProfile) {
    const profile = androidFetchViewerProfile(parsedAuth.cookieHeader);
    profileUsername = profile?.username || '';
    viewerAvatar = profile?.avatarUrl
      ? `/api/ig/media-proxy?url=${encodeURIComponent(profile.avatarUrl)}`
      : '';
  }

  // The web client reads DMs through GraphQL now; the REST routes below are kept
  // only as a fallback in case Instagram restores them for some accounts.
  // maxPages >= 2 is the deep pass: pull every thread's messages instead of the
  // newest page, which is what makes the totals keep counting up after login.
  const graphqlScan = await buildFriendsFromGraphQL(
    parsedAuth.cookieHeader,
    parsedAuth.dsUserId,
    onProgress,
    {
      pageCount: maxPages >= 2 ? FULL_HISTORY_PAGE_COUNT : INITIAL_PAGE_COUNT,
      onPartial,
      threadOffset: options?.threadOffset,
      threadLimit: options?.threadLimit,
    }
  );
  if (graphqlScan.ok) {
    const username =
      graphqlScan.username === 'instagram_user' && profileUsername
        ? profileUsername
        : graphqlScan.username;
    return { ...graphqlScan, username, viewerAvatar };
  }
  const graphqlFailure = graphqlScan.message;

  const inboxPaths = [
    'direct_v2/inbox/?persistentBadging=true&folder=&limit=20&thread_message_limit=25',
    'direct_v2/inbox/?limit=20',
  ];
  let inboxRes = androidFetchDirectJson(inboxPaths[0], parsedAuth.cookieHeader);
  for (let attempt = 0; attempt < 3 && !(inboxRes.status === 200 && inboxRes.json?.inbox); attempt++) {
    if (inboxRes.status === 401) break;
    for (let p = attempt === 0 ? 1 : 0; p < inboxPaths.length; p++) {
      inboxRes = androidFetchDirectJson(inboxPaths[p], parsedAuth.cookieHeader);
      if (inboxRes.status === 200 && inboxRes.json?.inbox) break;
    }
    if (inboxRes.status === 200 && inboxRes.json?.inbox) break;
    await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
  }

  if (!inboxRes.json || inboxRes.status >= 400 || !inboxRes.json?.inbox) {
    const detail =
      inboxRes.status === 0
        ? 'network error talking to Instagram'
        : inboxRes.json?.message || `HTTP ${inboxRes.status}`;
    return {
      ok: false,
      message:
        graphqlFailure ||
        `Instagram did not allow inbox access (${detail}). Try again in a minute or sign in again.`,
    };
  }

  const built = await buildFriendsFromDirectInbox(
    inboxRes.json,
    parsedAuth.dsUserId,
    maxPages,
    async (p) => androidFetchDirectJson(p, parsedAuth.cookieHeader),
    onProgress
  );

  return {
    ok: true,
    username: built.username,
    friends: built.friends,
    sessionCookie: parsedAuth.cookieHeader,
    viewerAvatar,
    viewerPk: parsedAuth.dsUserId,
    // The REST inbox route has no usable thread paging, so this pass is final.
    totalThreads: built.friends.length,
    nextOffset: built.friends.length,
    hasMoreThreads: false,
  };
}

export async function androidScanFriendDeep(
  rawCookie: string,
  friend: FriendDossier
): Promise<{ ok: true; dossier: FriendDossier } | { ok: false; message: string }> {
  const parsedAuth = parseSessionCookieBasics(rawCookie);
  if (!parsedAuth.sessionid || !friend.threadId) {
    return { ok: false, message: 'Missing session or thread ID.' };
  }

  const requestedCount = (() => {
    const parsed = Number(friend.oldestCursor || 0);
    return Number.isFinite(parsed) && parsed > FULL_HISTORY_PAGE_COUNT
      ? Math.floor(parsed)
      : FULL_HISTORY_PAGE_COUNT * 3;
  })();

  const graphqlThread = await androidGraphQLThreadItemsAsync(
    parsedAuth.cookieHeader,
    friend.threadId,
    requestedCount
  );
  if (!graphqlThread) {
    return { ok: false, message: 'Could not load older messages from Instagram.' };
  }

  const viewerPk = graphqlThread.viewerPk || parsedAuth.dsUserId;
  const built = await buildFriendsFromDirectInbox(
    {
      viewer: { pk: viewerPk, username: 'instagram_user' },
      inbox: {
        threads: [
          {
            thread_id: friend.threadId,
            thread_title: friend.isGroup ? friend.name : '',
            is_group: friend.isGroup,
            users: friend.isGroup
              ? friend.participants.map((p) => ({ full_name: p, username: p }))
              : [
                  {
                    pk: '',
                    username: friend.handle.replace(/^@/, ''),
                    full_name: friend.name,
                    profile_pic_url: '',
                  },
                ],
            items: graphqlThread.items,
            oldest_cursor: graphqlThread.nextPageCount ? String(graphqlThread.nextPageCount) : null,
            has_older: graphqlThread.hasOlder,
          },
        ],
      },
    },
    viewerPk,
    0,
    async () => ({ status: 0, json: null })
  );

  const rebuilt = built.friends[0];
  if (!rebuilt) {
    return { ok: false, message: 'No messages returned for this thread.' };
  }

  return {
    ok: true,
    dossier: {
      ...rebuilt,
      id: friend.id,
      name: friend.name,
      handle: friend.handle,
      avatar: friend.avatar || rebuilt.avatar,
      participants: friend.participants.length > 0 ? friend.participants : rebuilt.participants,
      aiAnalysis: friend.aiAnalysis ?? null,
    },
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

  const requestedCount = (() => {
    const parsed = Number(startCursor || 0);
    return Number.isFinite(parsed) && parsed > FULL_HISTORY_PAGE_COUNT
      ? Math.floor(parsed)
      : FULL_HISTORY_PAGE_COUNT * 3;
  })();

  const graphqlThread = androidGraphQLThreadItems(
    parsedAuth.cookieHeader,
    threadId,
    requestedCount
  );
  if (graphqlThread) {
    return {
      ok: true,
      viewerPk: graphqlThread.viewerPk || parsedAuth.dsUserId,
      items: graphqlThread.items,
      nextCursor: graphqlThread.nextPageCount ? String(graphqlThread.nextPageCount) : null,
      hasOlder: graphqlThread.hasOlder,
    };
  }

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

export interface AndroidLoginPayload {
  status: 'ok' | 'cancelled' | 'error';
  username?: string;
  friends?: FriendDossier[];
  sessionCookie?: string;
  message?: string;
}

/**
 * Opens the native Instagram sign-in and resolves the moment the native dialog
 * closes with a session cookie. It does NOT scan the inbox, so the app regains
 * focus immediately after sign-in completes.
 */
export function androidAwaitOfficialLogin(timeoutMs: number = 5 * 60 * 1000): Promise<AndroidLoginPayload> {
  const bridge = window.AndroidReelWrapped;
  if (!bridge) {
    return Promise.resolve({ status: 'error', message: 'Android bridge unavailable.' });
  }
  if (loginInFlight) {
    return Promise.resolve({
      status: 'error',
      message: 'An Instagram sign-in is already in progress. Finish it or cancel it first.',
    });
  }

  loginInFlight = true;

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: AndroidLoginPayload) => {
      if (settled) return;
      settled = true;
      loginInFlight = false;
      window.__onAndroidInstagramLoginResult = undefined;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      try {
        bridge.cancelOfficialInstagramLogin?.();
      } catch {
        // ignore bridge cancel failures
      }
      finish({
        status: 'error',
        message: 'Instagram sign-in timed out. Please try again.',
      });
    }, timeoutMs);

    window.__onAndroidInstagramLoginResult = (payloadJson: string) => {
      try {
        const data = JSON.parse(payloadJson);
        if (data.status !== 'ok' || !data.sessionCookie) {
          finish({
            status: data.status === 'cancelled' ? 'cancelled' : 'error',
            message: data.message || 'Instagram login was cancelled.',
          });
          return;
        }
        finish({ status: 'ok', sessionCookie: String(data.sessionCookie) });
      } catch (err: any) {
        finish({
          status: 'error',
          message: err?.message || 'Failed to parse Android login result.',
        });
      }
    };

    try {
      bridge.startOfficialInstagramLogin();
    } catch (err: any) {
      finish({
        status: 'error',
        message: err?.message || 'Could not open Instagram sign-in.',
      });
    }
  });
}

/** Backwards-compatible helper: awaits sign-in, then scans the inbox. */
export async function androidStartOfficialLogin(timeoutMs: number = 5 * 60 * 1000): Promise<AndroidLoginPayload> {
  const result = await androidAwaitOfficialLogin(timeoutMs);
  if (result.status !== 'ok' || !result.sessionCookie) return result;
  const scan = await androidScanSession(result.sessionCookie, 3);
  if (!scan.ok) return { status: 'error', message: scan.message };
  return {
    status: 'ok',
    username: scan.username,
    friends: scan.friends,
    sessionCookie: scan.sessionCookie,
  };
}

export function androidCancelOfficialLogin(): void {
  try {
    window.AndroidReelWrapped?.cancelOfficialInstagramLogin?.();
  } catch {
    // ignore
  }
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
