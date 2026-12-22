import type { FollowUser, FriendDossier } from '../types/reel';
import {
  buildFriendsFromDirectInbox,
  extractDirectItemData,
  parseTimestampMs,
} from './directInboxParser';
import {
  androidGraphQLMessagePageAsync,
  androidGraphQLThreadItems,
  androidGraphQLThreadItemsAsync,
  buildFriendsFromGraphQL,
  callGraphQLAsync,
  FULL_HISTORY_PAGE_COUNT,
  INITIAL_PAGE_COUNT,
  invokeBridgeAsync,
  type ThreadArchiveBatch,
} from './androidGraphql';
import { loadThreadArchive, mergeLegacyItems, saveThreadArchive } from './vaultDb';

interface AndroidReelWrappedNative {
  startOfficialInstagramLogin: () => void;
  cancelOfficialInstagramLogin?: () => void;
  getSavedInstagramCookies?: () => string;
  fetchInstagramApi: (apiPathAndQuery: string, cookieHeader: string) => string;
  fetchInstagramApiAsync?: (reqId: string, apiPathAndQuery: string, cookieHeader: string) => void;
  startFollowListsScan?: (reqId: string, viewerPk: string, viewerUsername?: string) => void;
  startFollowListsInteractiveScan?: (reqId: string, viewerPk: string, viewerUsername?: string) => void;
  startFollowListsResumeScan?: (
    reqId: string,
    viewerPk: string,
    viewerUsername: string,
    resumeJson: string,
    interactive: boolean
  ) => void;
  getPendingUpdateManifest?: () => string;
  fetchUpdateManifestAsync?: (reqId: string) => void;
  resolveReelVideoAsync?: (reqId: string, shortcode: string, cookieHeader: string) => void;
  openExternalUrl?: (url: string) => void;
  fetchInstagramApiBatch?: (pathsJson: string, cookieHeader: string) => string;
  fetchInstagramApiBatchAsync?: (reqId: string, pathsJson: string, cookieHeader: string) => void;
  fetchInstagramGraphQL?: (
    friendlyName: string,
    docId: string,
    variablesJson: string,
    cookieHeader: string
  ) => string;
  fetchInstagramGraphQLAsync?: (
    reqId: string,
    friendlyName: string,
    docId: string,
    variablesJson: string,
    cookieHeader: string
  ) => void;
  fetchInstagramGraphQLBatchAsync?: (
    reqId: string,
    requestsJson: string,
    cookieHeader: string
  ) => void;
  getInstagramViewer?: (cookieHeader: string) => string;
  savePngDataUrl?: (dataUrl: string, filename: string) => boolean;
  /** Opens the native auto-scrolling feed reader. */
  startFeedScan?: () => void;
  /** Opens a hidden background WebView on Your Activity -> Comments. */
  startCommentsActivityScan?: () => void;
  /** True when Android allows this app to keep running in the background. */
  isBackgroundUsageAllowed?: () => boolean;
  /** Opens the Android prompt to allow background usage (battery exemption). */
  requestBackgroundUsage?: () => void;
  /** Opens a hidden background WebView on Your Activity -> Watch history. */
  startWatchHistoryScan?: () => void;
}

let loginInFlight = false;

declare global {
  interface Window {
    AndroidReelWrapped?: AndroidReelWrappedNative;
    __onAndroidInstagramLoginResult?: (payloadJson: string) => void;
    __onAndroidCommentsScanResult?: (payloadJson: string) => void;
  }
}

export function isAndroidApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.AndroidReelWrapped);
}

export function isBackgroundUsageAvailable(): boolean {
  return isAndroidApp() && Boolean(window.AndroidReelWrapped?.requestBackgroundUsage);
}

export function isBackgroundUsageAllowed(): boolean {
  try {
    return Boolean(window.AndroidReelWrapped?.isBackgroundUsageAllowed?.());
  } catch {
    return true;
  }
}

export function requestBackgroundUsage(): void {
  try {
    window.AndroidReelWrapped?.requestBackgroundUsage?.();
  } catch {
    // ignore bridge failures
  }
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
export async function androidFetchViewerProfileAsync(
  rawCookie: string
): Promise<{ username: string; avatarUrl: string; pk: string } | null> {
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

  // Prefer PolarisProfilePageContentQuery & PolarisProfilePostsQuery over REST
  // web_profile_info because Instagram aggressively rate-limits REST with 429.
  if (parsedAuth.dsUserId) {
    try {
      const res = await callGraphQLAsync(
        'PolarisProfilePageContentQuery',
        '29367295022924226',
        {
          enable_integrity_filters: true,
          id: parsedAuth.dsUserId,
          __relay_internal__pv__PolarisCannesGuardianExperienceEnabledrelayprovider: true,
          __relay_internal__pv__PolarisCASB976ProfileEnabledrelayprovider: false,
          __relay_internal__pv__PolarisProfileInformTreatmentBannerEnabledrelayprovider: false,
          __relay_internal__pv__PolarisWebSchoolsEnabledrelayprovider: false,
          __relay_internal__pv__PolarisProfileRingsGradientEnabledrelayprovider: true,
          __relay_internal__pv__PolarisDSA16EntrypointEnabledrelayprovider: false,
          __relay_internal__pv__PolarisRepostsConsumptionEnabledrelayprovider: false,
          __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: true,
        },
        parsedAuth.cookieHeader
      );
      const user = res.json?.data?.user || res.json?.data?.xdt_api__v1__users__web_profile_info?.user || null;
      if (user) {
        const avatarUrl = String(
          user.hd_profile_pic_url_info?.url ||
            user.profile_pic_url_hd ||
            user.profile_pic_url ||
            ''
        );
        return {
          username: String(user.username || username),
          avatarUrl,
          pk: String(user.pk || user.id || parsedAuth.dsUserId || ''),
        };
      }
    } catch {
      // fall through
    }
  }

  if (username) {
    try {
      const res = await callGraphQLAsync(
        'PolarisProfilePostsQuery',
        '28799618243050172',
        {
          data: {
            count: 6,
            include_reel_media_seen_timestamp: true,
            include_relationship_info: true,
            latest_besties_reel_media: true,
            latest_reel_media: true,
          },
          username,
          __relay_internal__pv__PolarisProductTagIndicatorEnabledrelayprovider: true,
          __relay_internal__pv__PolarisLinksInMediaEnabledrelayprovider: false,
          __relay_internal__pv__PolarisMultiCaptionCarouselEnabledrelayprovider: true,
          __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: true,
          __relay_internal__pv__PolarisSEOIsCrawlerrelayprovider: false,
          __relay_internal__pv__PolarisThreadsStyleCommentsEnabledrelayprovider: false,
          __relay_internal__pv__PolarisReelsRecoDebugOverlayEnabledrelayprovider: false,
        },
        parsedAuth.cookieHeader
      );
      const edges: any[] =
        res.json?.data?.xdt_api__v1__feed__user_timeline_graphql_connection?.edges || [];
      const user = edges[0]?.node?.user || null;
      if (user) {
        const avatarUrl = String(
          user.hd_profile_pic_url_info?.url ||
            user.profile_pic_url_hd ||
            user.profile_pic_url ||
            ''
        );
        return {
          username: String(user.username || username),
          avatarUrl,
          pk: String(user.pk || user.id || parsedAuth.dsUserId || ''),
        };
      }
    } catch {
      // fall through
    }
  }

  return androidFetchViewerProfile(rawCookie);
}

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
  /** Optional message page size override for inbox slices. */
  pageCount?: number;
  /** Account key used to persist incremental raw items per thread in IndexedDB. */
  accountKey?: string;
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
    const profile = await androidFetchViewerProfileAsync(parsedAuth.cookieHeader);
    profileUsername = profile?.username || '';
    viewerAvatar = profile?.avatarUrl
      ? `/api/ig/media-proxy?url=${encodeURIComponent(profile.avatarUrl)}`
      : '';
  }

  const handleArchive = async (entry: ThreadArchiveBatch) => {
    if (!options?.accountKey) return;
    const acct = options.accountKey;
    const existing = await loadThreadArchive(acct, entry.threadId);
    const mergedItems = existing
      ? mergeLegacyItems(existing.items, entry.items)
      : entry.items;
    const existingOldest = existing ? oldestItemTimestamp(existing.items) : Number.POSITIVE_INFINITY;
    const entryOldest = oldestItemTimestamp(entry.items);
    const entryIsOlder = Boolean(existing && entry.endCursor && entryOldest < existingOldest);
    const keepExistingCursor = Boolean(
      existing &&
        existing.historyCursorVer === 2 &&
        !entryIsOlder &&
        (Boolean(existing.endCursor) || existing.items.length > entry.items.length)
    );
    const nextEndCursor = (keepExistingCursor ? existing?.endCursor : entry.endCursor) || null;
    const nextHasOlder = keepExistingCursor ? Boolean(existing?.hasOlder) : entry.hasOlder;
    await saveThreadArchive({
      threadKey: `${acct}::${entry.threadId}`,
      viewerPk: entry.viewerPk || existing?.viewerPk || parsedAuth.dsUserId,
      slideThreadId: entry.slideThreadId || existing?.slideThreadId || entry.threadId,
      endCursor: nextEndCursor,
      hasOlder: nextHasOlder,
      historyCursorVer: 2,
      fbidToPk: { ...(existing?.fbidToPk || {}), ...entry.fbidToPk },
      users: entry.users.length > 0 ? entry.users : existing?.users || [],
      items: mergedItems,
      updatedAt: Date.now(),
    });
    if (existing && (mergedItems.length > entry.items.length || keepExistingCursor)) {
      return {
        items: mergedItems,
        oldestCursor: nextEndCursor,
        hasOlder: nextHasOlder,
      };
    }
  };

  // The web client reads DMs through GraphQL now; the REST routes below are kept
  // only as a fallback in case Instagram restores them for some accounts.
  const graphqlScan = await buildFriendsFromGraphQL(
    parsedAuth.cookieHeader,
    parsedAuth.dsUserId,
    onProgress,
    {
      pageCount: options?.pageCount ?? (maxPages >= 2 ? 350 : INITIAL_PAGE_COUNT),
      onPartial,
      onThreadArchive: options?.accountKey ? handleArchive : undefined,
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

function oldestItemTimestamp(items: any[]): number {
  let oldest = Number.POSITIVE_INFINITY;
  for (const it of items) {
    const ts = Number(it?.timestamp || 0);
    if (ts > 0 && ts < oldest) oldest = ts;
  }
  return oldest;
}

function formatOldestDate(items: any[]): string {
  const ts = oldestItemTimestamp(items);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  try {
    return new Date(ts).toISOString().slice(0, 10);
  } catch {
    return '';
  }
}

export interface FriendDeepProgress {
  stepsDone: number;
  itemsCount: number;
  oldestDate: string;
}

export interface FriendDeepOptions {
  /** Maximum cursor pages to fetch in this invocation (defaults to scanning until true end). */
  maxCursorSteps?: number;
  /** Emits an updated dossier incrementally as pages stream in. */
  onProgress?: (dossier: FriendDossier, meta: FriendDeepProgress) => void | Promise<void>;
  /** Checked between requests so the caller can pause cleanly without losing progress. */
  shouldStop?: () => boolean;
}

async function rebuildFriendFromArchive(
  threadId: string,
  friend: FriendDossier,
  usersForBuild: any[],
  accumulatedItems: any[],
  cursor: string | null,
  hasOlder: boolean,
  viewerPk: string,
  slideThreadId: string
): Promise<FriendDossier | null> {
  const built = await buildFriendsFromDirectInbox(
    {
      viewer: { pk: viewerPk, username: 'instagram_user' },
      inbox: {
        threads: [
          {
            thread_id: threadId,
            thread_title: friend.isGroup ? friend.name : '',
            is_group: friend.isGroup,
            users: usersForBuild,
            items: accumulatedItems,
            oldest_cursor: cursor,
            has_older: hasOlder,
          },
        ],
      },
    },
    viewerPk,
    0,
    async () => ({ status: 0, json: null })
  );
  const rebuilt = built.friends[0];
  if (!rebuilt) return null;
  return {
    ...rebuilt,
    id: friend.id,
    name: friend.name,
    handle: friend.handle,
    avatar: friend.avatar || rebuilt.avatar,
    participants: friend.participants.length > 0 ? friend.participants : rebuilt.participants,
    slideThreadId,
    historyCursorVer: 2,
    scanComplete: !hasOlder,
    aiAnalysis: friend.aiAnalysis ?? null,
  };
}

export async function androidScanFriendDeep(
  rawCookie: string,
  friend: FriendDossier,
  accountKey?: string,
  options?: FriendDeepOptions
): Promise<{ ok: true; dossier: FriendDossier; interrupted?: boolean } | { ok: false; message: string }> {
  const parsedAuth = parseSessionCookieBasics(rawCookie);
  if (!parsedAuth.sessionid || !friend.threadId) {
    return { ok: false, message: 'Missing session or thread ID.' };
  }

  const threadId = friend.threadId;
  const archive = accountKey ? await loadThreadArchive(accountKey, threadId) : null;
  let accumulatedItems: any[] = archive?.items ? [...archive.items] : [];
  let fbidToPk: Record<string, string> = { ...(archive?.fbidToPk || {}) };
  let slideThreadId = friend.slideThreadId || archive?.slideThreadId || threadId;
  let viewerPk = archive?.viewerPk || parsedAuth.dsUserId;

  const friendCursor =
    friend.oldestCursor && !/^\d+$/.test(friend.oldestCursor) ? friend.oldestCursor : null;
  let cursor: string | null = archive?.endCursor || friendCursor || null;
  let hasOlder = true;
  let anySucceeded = false;
  let interrupted = false;

  const initialCount = accumulatedItems.length;
  const usersForBuild =
    archive?.users && archive.users.length > 0
      ? archive.users
      : friend.isGroup
      ? friend.participants.map((p) => ({ pk: '', full_name: p, username: p, profile_pic_url: '' }))
      : [
          {
            pk: '',
            username: friend.handle.replace(/^@/, ''),
            full_name: friend.name,
            profile_pic_url: '',
          },
        ];

  const persistCheckpoint = async () => {
    if (!accountKey) return;
    await saveThreadArchive({
      threadKey: `${accountKey}::${threadId}`,
      viewerPk,
      slideThreadId,
      endCursor: cursor,
      hasOlder,
      historyCursorVer: 2,
      fbidToPk,
      users: usersForBuild,
      items: accumulatedItems,
      updatedAt: Date.now(),
    });
  };

  let lastEmittedLen = initialCount;
  const emitProgress = async (stepsDone: number, force = false) => {
    if (!options?.onProgress) return;
    if (!force && accumulatedItems.length === lastEmittedLen) return;
    const partial = await rebuildFriendFromArchive(
      threadId,
      friend,
      usersForBuild,
      accumulatedItems,
      cursor,
      hasOlder,
      viewerPk,
      slideThreadId
    );
    if (!partial) return;
    lastEmittedLen = accumulatedItems.length;
    await options.onProgress(partial, {
      stepsDone,
      itemsCount: accumulatedItems.length,
      oldestDate: formatOldestDate(accumulatedItems),
    });
  };

  // Pull a single <=3,000-message IGDThreadDetailQuery jump only when no cursor exists
  // or the local archive is still below 2,400 messages (4,000+ often triggers HTTP 500s).
  // Beyond 2,400 messages, IGDMessageListOffMsysQuery advances cleanly step by step.
  const targetJumpCount = Math.min(3000, Math.max(2500, accumulatedItems.length + 1500));
  if ((!cursor || accumulatedItems.length < 2400) && !options?.shouldStop?.()) {
    const jump = await androidGraphQLThreadItemsAsync(
      parsedAuth.cookieHeader,
      threadId,
      targetJumpCount
    );
    if (jump) {
      anySucceeded = true;
      viewerPk = jump.viewerPk || viewerPk;
      slideThreadId = jump.slideThreadId || slideThreadId;
      fbidToPk = { ...fbidToPk, ...jump.fbidToPk };
      const prevOldest = oldestItemTimestamp(accumulatedItems);
      const jumpOldest = oldestItemTimestamp(jump.items);
      accumulatedItems = mergeLegacyItems(accumulatedItems, jump.items);
      if (jump.endCursor && (!cursor || jumpOldest < prevOldest)) {
        cursor = jump.endCursor;
        hasOlder = jump.hasOlder;
      }
      await persistCheckpoint();
      await emitProgress(0, true);
    }
  }

  // Advance backward via IGDMessageListOffMsysQuery until the true end of the conversation
  // (or until maxCursorSteps / user stop / repeated transient network failures).
  const maxSteps = options?.maxCursorSteps ?? 5000;
  let stepsRun = 0;
  const seenCursors = new Set<string>();
  if (cursor) seenCursors.add(cursor);

  for (let step = 0; step < maxSteps && hasOlder && cursor; step++) {
    if (options?.shouldStop?.()) {
      interrupted = true;
      break;
    }
    if (step > 0 || anySucceeded) {
      await new Promise((resolve) => setTimeout(resolve, 75 + Math.floor(Math.random() * 65)));
    }
    if (options?.shouldStop?.()) {
      interrupted = true;
      break;
    }

    let page = await androidGraphQLMessagePageAsync(
      parsedAuth.cookieHeader,
      slideThreadId,
      cursor,
      200,
      viewerPk,
      threadId,
      fbidToPk
    );
    for (let retry = 0; !page && retry < 2 && !options?.shouldStop?.(); retry++) {
      await new Promise((resolve) => setTimeout(resolve, 800 * (retry + 1)));
      page = await androidGraphQLMessagePageAsync(
        parsedAuth.cookieHeader,
        slideThreadId,
        cursor,
        200,
        viewerPk,
        threadId,
        fbidToPk
      );
    }
    if (!page) {
      // Transient failure or server backoff: keep hasOlder=true and preserve cursor.
      interrupted = true;
      hasOlder = true;
      break;
    }

    stepsRun += 1;
    anySucceeded = true;
    viewerPk = page.viewerPk || viewerPk;
    slideThreadId = page.slideThreadId || slideThreadId;
    fbidToPk = { ...fbidToPk, ...page.fbidToPk };

    accumulatedItems = mergeLegacyItems(accumulatedItems, page.items);
    const nextCursor = page.endCursor;
    const repeatedCursor = Boolean(nextCursor && seenCursors.has(nextCursor));
    if (nextCursor && !repeatedCursor) {
      seenCursors.add(nextCursor);
    }
    cursor = repeatedCursor ? null : nextCursor;
    hasOlder = Boolean(page.hasOlder && cursor && !repeatedCursor && page.rawEdgeCount > 0);

    if (stepsRun % 2 === 0 || !hasOlder) {
      await emitProgress(stepsRun, !hasOlder);
    }
    if (stepsRun % 6 === 0) {
      await persistCheckpoint();
    }
  }

  // Fallback to legacy pageCount escalation only when there was no cursor progress yet.
  if (!anySucceeded && !options?.shouldStop?.() && (!cursor || accumulatedItems.length < 2400)) {
    const requestedCount = (() => {
      const parsed = Number(friend.oldestCursor || 0);
      return Number.isFinite(parsed) && parsed > FULL_HISTORY_PAGE_COUNT
        ? Math.floor(parsed)
        : FULL_HISTORY_PAGE_COUNT * 3;
    })();
    const fallback = await androidGraphQLThreadItemsAsync(
      parsedAuth.cookieHeader,
      threadId,
      requestedCount
    );
    if (!fallback) {
      return { ok: false, message: 'Could not load older messages from Instagram.' };
    }
    anySucceeded = true;
    interrupted = false;
    viewerPk = fallback.viewerPk || viewerPk;
    slideThreadId = fallback.slideThreadId || slideThreadId;
    fbidToPk = { ...fbidToPk, ...fallback.fbidToPk };
    const prevOldest = oldestItemTimestamp(accumulatedItems);
    const fallbackOldest = oldestItemTimestamp(fallback.items);
    accumulatedItems = mergeLegacyItems(accumulatedItems, fallback.items);
    if (!cursor || fallbackOldest < prevOldest) {
      cursor = fallback.endCursor || (fallback.nextPageCount ? String(fallback.nextPageCount) : null);
      hasOlder = fallback.hasOlder;
    }
  } else if (!anySucceeded && !options?.shouldStop?.()) {
    return {
      ok: false,
      message: 'Instagram temporarily paused message loading. Your progress is safe — tap Scan More to continue.',
    };
  }

  const oldestIso = formatOldestDate(accumulatedItems) || '-';
  (window as any).AndroidBridge?.logDiag?.(
    `[RW] deep=${threadId} items=${initialCount}->${accumulatedItems.length} steps=${stepsRun} hasOlder=${hasOlder} interrupted=${interrupted} oldest=${oldestIso}`
  );

  await persistCheckpoint();

  const rebuilt = await rebuildFriendFromArchive(
    threadId,
    friend,
    usersForBuild,
    accumulatedItems,
    cursor,
    hasOlder,
    viewerPk,
    slideThreadId
  );
  if (!rebuilt) {
    return { ok: false, message: 'No messages returned for this thread.' };
  }

  return {
    ok: true,
    dossier: rebuilt,
    interrupted,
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

/**
 * Resolves a playable MP4 URL for a Reel shortcode on Android using the
 * signed-in Instagram session (or public reel embed fallback).
 */
export async function androidResolveReelVideo(
  shortcodeOrUrl: string,
  cookieHeader?: string
): Promise<{ videoUrl: string; directUrl: string } | null> {
  const bridge = window.AndroidReelWrapped;
  if (!bridge?.resolveReelVideoAsync) return null;
  const codeMatch = String(shortcodeOrUrl || '').match(
    /(?:instagram\.com\/(?:[^/?#]+\/)?(?:reel|reels|p|tv)\/|^)([A-Za-z0-9_-]{5,24})/i
  );
  const shortcode = codeMatch ? codeMatch[1] : '';
  if (!shortcode) return null;

  const cookies = cookieHeader || getAndroidSavedCookies();
  const raw = await invokeBridgeAsync(
    (reqId) => bridge.resolveReelVideoAsync!(reqId, shortcode, cookies),
    20_000
  );
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const directUrl = String(parsed?.videoUrl || '').trim();
    if (!directUrl.startsWith('https://')) return null;
    return {
      directUrl,
      videoUrl: `/api/ig/media-proxy?url=${encodeURIComponent(directUrl)}`,
    };
  } catch {
    return null;
  }
}

/**
 * Async single-endpoint Instagram REST request via the Android bridge so the
 * WebView UI thread stays responsive during paginated fetches.
 */
export async function androidFetchDirectJsonAsync(
  apiPathAndQuery: string,
  cookieHeader: string,
  timeoutMs: number = 25_000
): Promise<{ status: number; json: any | null }> {
  const bridge = window.AndroidReelWrapped;
  if (!bridge) {
    return { status: 0, json: null };
  }
  if (!bridge.fetchInstagramApiAsync) {
    return androidFetchDirectJson(apiPathAndQuery, cookieHeader);
  }
  const raw = await invokeBridgeAsync(
    (reqId) => bridge.fetchInstagramApiAsync!(reqId, apiPathAndQuery, cookieHeader),
    timeoutMs
  );
  if (!raw) {
    return { status: 0, json: null };
  }
  try {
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
 * Fetches the signed-in user's followers and following lists from Instagram.
 * Best-effort and paginated; returns empty arrays on failure.
 */
export interface FollowListsPartial {
  followers: FollowUser[];
  following: FollowUser[];
  followersLoaded?: number;
  followingLoaded?: number;
  phase?: string;
  note?: string;
  page?: number;
  complete: boolean;
  followersComplete?: boolean;
  followingComplete?: boolean;
  expectedFollowers?: number;
  expectedFollowing?: number;
  followersNextMaxId?: string;
  followingNextMaxId?: string;
}

export interface FollowListsResumeState {
  followers?: FollowUser[];
  following?: FollowUser[];
  followersComplete?: boolean;
  followingComplete?: boolean;
  expectedFollowers?: number;
  expectedFollowing?: number;
  followersNextMaxId?: string;
  followingNextMaxId?: string;
}

let followProgressSink: ((partial: FollowListsPartial) => void) | null = null;

function ensureFollowProgressReceiver(): void {
  if (typeof window === 'undefined') return;
  const w = window as any;
  if (w.__onFollowProgress) return;
  w.__onFollowProgress = (payloadJson: string) => {
    if (!followProgressSink) return;
    try {
      const parsed = JSON.parse(payloadJson || '{}');
      const followers = Array.isArray(parsed?.followers) ? parsed.followers : [];
      const following = Array.isArray(parsed?.following) ? parsed.following : [];
      followProgressSink({
        followers,
        following,
        followersLoaded:
          typeof parsed?.followersLoaded === 'number' ? parsed.followersLoaded : followers.length,
        followingLoaded:
          typeof parsed?.followingLoaded === 'number' ? parsed.followingLoaded : following.length,
        phase: typeof parsed?.phase === 'string' ? parsed.phase : undefined,
        note: typeof parsed?.note === 'string' ? parsed.note : undefined,
        page: typeof parsed?.page === 'number' ? parsed.page : undefined,
        complete: Boolean(parsed?.complete),
        followersComplete:
          typeof parsed?.followersComplete === 'boolean' ? parsed.followersComplete : undefined,
        followingComplete:
          typeof parsed?.followingComplete === 'boolean' ? parsed.followingComplete : undefined,
        expectedFollowers:
          typeof parsed?.expectedFollowers === 'number' ? parsed.expectedFollowers : undefined,
        expectedFollowing:
          typeof parsed?.expectedFollowing === 'number' ? parsed.expectedFollowing : undefined,
        followersNextMaxId:
          typeof parsed?.followersNextMaxId === 'string' ? parsed.followersNextMaxId : undefined,
        followingNextMaxId:
          typeof parsed?.followingNextMaxId === 'string' ? parsed.followingNextMaxId : undefined,
      });
    } catch {
      // ignore malformed partial payloads
    }
  };
}

export interface FollowListsFetchResult {
  followers: FollowUser[];
  following: FollowUser[];
  complete?: boolean;
  followersComplete?: boolean;
  followingComplete?: boolean;
  expectedFollowers?: number;
  expectedFollowing?: number;
  followersNextMaxId?: string;
  followingNextMaxId?: string;
  error?: string;
}

export async function androidFetchFollowLists(
  rawCookie: string,
  viewerPk: string,
  onPartial?: (partial: FollowListsPartial) => void,
  viewerUsername?: string,
  mode: 'auto' | 'interactive' = 'auto',
  resume?: FollowListsResumeState | null
): Promise<FollowListsFetchResult> {
  const parsedAuth = parseSessionCookieBasics(rawCookie);
  let pk = String(viewerPk || parsedAuth.dsUserId || '').trim();
  const cleanUsername = String(viewerUsername || '')
    .replace(/^@/, '')
    .trim();
  if (!pk && parsedAuth.sessionid) {
    try {
      const profile = await androidFetchViewerProfileAsync(rawCookie);
      pk = String(profile?.pk || '').trim();
    } catch {
      pk = '';
    }
  }
  const out: FollowListsFetchResult = {
    followers: [] as FollowUser[],
    following: [] as FollowUser[],
    complete: false,
    followersComplete: undefined,
    followingComplete: undefined,
    expectedFollowers: undefined,
    expectedFollowing: undefined,
    error: undefined as string | undefined,
  };
  if (!parsedAuth.sessionid) {
    out.error = 'No session cookie. Sign in with Instagram first.';
    return out;
  }
  if (!pk && !cleanUsername) {
    out.error = 'Could not resolve your Instagram user id. Sign in again.';
    return out;
  }

  ensureFollowProgressReceiver();
  const previousSink = followProgressSink;
  followProgressSink = onPartial || null;
  const finishOut = () => {
    followProgressSink = previousSink;
    return out;
  };

  // Prefer the real-Instagram-page WebView scraper (sharing the active session):
  // it navigates to the user's profile followers/following page, scrolls
  // naturally, and collects both DOM rows and intercepted API responses.
  const bridge = window.AndroidReelWrapped;
  const hasResume = Boolean(
    resume &&
      ((resume.followers && resume.followers.length > 0) ||
        (resume.following && resume.following.length > 0) ||
        resume.followersNextMaxId ||
        resume.followingNextMaxId ||
        resume.followersComplete ||
        resume.followingComplete)
  );
  const useResumeBridge = Boolean(hasResume && bridge?.startFollowListsResumeScan);
  const launchScanner =
    mode === 'interactive'
      ? bridge?.startFollowListsInteractiveScan || bridge?.startFollowListsScan
      : bridge?.startFollowListsScan;
  if (useResumeBridge || launchScanner) {
    let raw = '';
    try {
      const resumeJson = useResumeBridge ? JSON.stringify(resume) : '';
      raw = await invokeBridgeAsync(
        (reqId) =>
          useResumeBridge
            ? bridge!.startFollowListsResumeScan!(reqId, pk, cleanUsername, resumeJson, mode === 'interactive')
            : launchScanner!.call(bridge, reqId, pk, cleanUsername),
        mode === 'interactive' ? 370_000 : 250_000
      );
    } catch {
      raw = '';
    }
    if (!raw) {
      out.error = 'Follow check timed out. Check your connection and tap Refresh.';
      return finishOut();
    }
    let parsed: any = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (!parsed) {
      out.error = 'Follow check returned an unreadable response. Tap Refresh to retry.';
      return finishOut();
    }
    const followers: FollowUser[] = Array.isArray(parsed.followers) ? parsed.followers : [];
    const following: FollowUser[] = Array.isArray(parsed.following) ? parsed.following : [];
    const message = String(parsed.error || parsed.message || '').trim();
    out.followers = followers;
    out.following = following;
    out.complete = Boolean(parsed.complete);
    if (typeof parsed.followersComplete === 'boolean') {
      out.followersComplete = parsed.followersComplete;
    }
    if (typeof parsed.followingComplete === 'boolean') {
      out.followingComplete = parsed.followingComplete;
    }
    if (typeof parsed.expectedFollowers === 'number' && parsed.expectedFollowers > 0) {
      out.expectedFollowers = parsed.expectedFollowers;
    }
    if (typeof parsed.expectedFollowing === 'number' && parsed.expectedFollowing > 0) {
      out.expectedFollowing = parsed.expectedFollowing;
    }
    if (typeof parsed.followersNextMaxId === 'string') {
      out.followersNextMaxId = parsed.followersNextMaxId;
    }
    if (typeof parsed.followingNextMaxId === 'string') {
      out.followingNextMaxId = parsed.followingNextMaxId;
    }
    if (parsed.status === 'login_required') {
      out.error = message || 'Instagram session expired. Sign in again.';
      return finishOut();
    }
    if (parsed.status === 'rate_limited') {
      out.error =
        message ||
        'Instagram rate-limited this check (HTTP 429). Wait 2 minutes and retry, or import an export ZIP.';
      return finishOut();
    }
    if (parsed.status === 'ok') {
      if (followers.length === 0 && following.length === 0) {
        out.error = message || 'Instagram returned empty lists. You may need to sign in again.';
      } else if (message) {
        out.error = message;
      }
      return finishOut();
    }
    out.error = message || 'Could not load followers and following. Tap Refresh to retry.';
    return finishOut();
  }

  const fetchList = async (kind: 'followers' | 'following'): Promise<{ users: FollowUser[]; status: number; message: string }> => {
    const collected: FollowUser[] = [];
    const seen = new Set<string>();
    let maxId: string | null = null;
    let lastStatus = 0;
    let lastMessage = '';
    for (let page = 0; page < 40; page++) {
      const qs = maxId
        ? `?count=50&max_id=${encodeURIComponent(maxId)}&search_surface=follow_list_page`
        : '?count=50&search_surface=follow_list_page';
      const res = await androidFetchDirectJsonAsync(
        `api/v1/friendships/${encodeURIComponent(pk)}/${kind}/${qs}`,
        parsedAuth.cookieHeader
      );
      lastStatus = Number(res?.status || 0);
      const users: any[] = Array.isArray(res?.json?.users) ? res.json.users : [];
      lastMessage = String(res?.json?.message || '');
      if (lastStatus === 429) {
        return {
          users: collected,
          status: 429,
          message: lastMessage || 'Instagram rate-limited this check (HTTP 429). Wait 2 minutes and retry, or import an export ZIP.',
        };
      }
      for (const u of users) {
        const username = String(u?.username || '').replace(/^@/, '');
        if (!username || seen.has(username.toLowerCase())) continue;
        seen.add(username.toLowerCase());
        collected.push({
          username: `@${username}`,
          fullName: String(u?.full_name || ''),
          avatar: String(u?.profile_pic_url || u?.profile_pic_url_hd || ''),
          pk: String(u?.pk || u?.id || ''),
        });
      }
      const next = res?.json?.next_max_id ? String(res.json.next_max_id) : '';
      const hasMore = Boolean(next) && next !== maxId && res?.json?.has_more !== false;
      if (users.length === 0 || !hasMore) break;
      maxId = next;
      await new Promise((r) => setTimeout(r, 1100));
    }
    return { users: collected, status: lastStatus, message: lastMessage };
  };

  try {
    const r = await fetchList('followers');
    out.followers = r.users;
    if (r.status === 429) {
      out.error = r.message;
      return finishOut();
    }
    if (out.followers.length === 0 && (r.status >= 400 || r.status === 0 || r.message)) {
      out.error = r.message || `Followers request failed (HTTP ${r.status || 'network'}).`;
    }
  } catch (e: any) {
    out.followers = [];
    out.error = e?.message || 'Could not load followers.';
  }
  await new Promise((r) => setTimeout(r, 1200));
  try {
    const r = await fetchList('following');
    out.following = r.users;
    if (out.following.length === 0 && (r.status >= 400 || r.status === 0 || r.message) && !out.error) {
      out.error = r.message || `Following request failed (HTTP ${r.status || 'network'}).`;
    }
  } catch (e: any) {
    out.following = [];
    if (!out.error) out.error = e?.message || 'Could not load following.';
  }
  if (out.followers.length === 0 && out.following.length === 0 && !out.error) {
    out.error = 'Instagram returned empty lists. You may need to sign in again.';
  }
  if (!out.error) out.complete = true;
  return finishOut();
}
