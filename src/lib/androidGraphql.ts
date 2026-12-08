import type { FriendDossier } from '../types/reel';
import { buildFriendsFromDirectInbox } from './directInboxParser';

/**
 * Instagram's web client no longer serves the legacy /api/v1/direct_v2/* REST
 * routes to logged-in browser sessions (www answers 404, i.instagram.com answers
 * 400 "Prompt has contribution"). DMs are read through persisted Relay GraphQL
 * operations instead. These are the doc ids shipped by the web client build we
 * captured; a rotated id shows up as a GraphQL error and falls back to REST.
 */
const INBOX_OPERATION = 'PolarisDirectInboxQuery';
const INBOX_DOC_ID = '27262915580045003';
const THREAD_OPERATION = 'IGDThreadDetailQuery';
const THREAD_DOC_ID = '37117700834487428';

/** Quick first paint: Instagram's own initial page size. */
export const INITIAL_PAGE_COUNT = 20;
/**
 * The persisted thread query ignores every cursor field (after/before/cursor...),
 * but honours __relay_internal__pv__IGDInitialMessagePageCountrelayprovider. Deep
 * passes start at 1500 and escalate up to MAX_GRAPHQL_PAGE_COUNT when a thread
 * hits the requested edge limit.
 */
export const FULL_HISTORY_PAGE_COUNT = 1500;
export const MAX_GRAPHQL_PAGE_COUNT = 25000;

export function computeHasMoreHistory(
  rawEdgeCount: number,
  requestedPageCount: number,
  hasPreviousPage?: boolean
): { hasOlder: boolean; nextPageCount: number | null } {
  if (hasPreviousPage === false) {
    return { hasOlder: false, nextPageCount: null };
  }
  const hitLimit = hasPreviousPage === true || rawEdgeCount >= requestedPageCount;
  if (hitLimit && requestedPageCount < MAX_GRAPHQL_PAGE_COUNT) {
    const nextPageCount = Math.min(
      MAX_GRAPHQL_PAGE_COUNT,
      Math.max(requestedPageCount * 3, FULL_HISTORY_PAGE_COUNT * 2)
    );
    return { hasOlder: true, nextPageCount };
  }
  return { hasOlder: false, nextPageCount: null };
}

interface GraphQLBridge {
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
}

const pendingAsyncCalls = new Map<string, (payload: string) => void>();
let asyncSeq = 0;

function ensureAsyncReceiver(): void {
  if (typeof window === 'undefined') return;
  const w = window as any;
  if (!w.__onAndroidAsyncReady) {
    w.__onAndroidAsyncReady = async (reqId: string) => {
      const resolver = pendingAsyncCalls.get(reqId);
      if (!resolver) return;
      pendingAsyncCalls.delete(reqId);
      try {
        const res = await fetch(`/api/android-async/${encodeURIComponent(reqId)}`);
        const text = await res.text();
        resolver(text);
      } catch {
        resolver('');
      }
    };
  }
  if (!w.__onAndroidAsyncResult) {
    w.__onAndroidAsyncResult = (reqId: string, payload: string) => {
      const resolver = pendingAsyncCalls.get(reqId);
      if (resolver) {
        pendingAsyncCalls.delete(reqId);
        resolver(payload);
      }
    };
  }
}

function invokeBridgeAsync(
  invoker: (reqId: string) => void,
  timeoutMs: number = 35_000
): Promise<string> {
  ensureAsyncReceiver();
  const reqId = `rw_${++asyncSeq}_${Date.now()}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingAsyncCalls.delete(reqId);
      resolve('');
    }, timeoutMs);
    pendingAsyncCalls.set(reqId, (payload: string) => {
      clearTimeout(timer);
      resolve(payload);
    });
    try {
      invoker(reqId);
    } catch {
      clearTimeout(timer);
      pendingAsyncCalls.delete(reqId);
      resolve('');
    }
  });
}

function bridge(): GraphQLBridge | undefined {
  return (window as any).AndroidReelWrapped as GraphQLBridge | undefined;
}

function callGraphQL(
  operation: string,
  docId: string,
  variables: Record<string, unknown>,
  cookieHeader: string
): { status: number; json: any | null; raw: string } {
  const b = bridge();
  if (!b?.fetchInstagramGraphQL) return { status: 0, json: null, raw: '' };
  try {
    const raw = b.fetchInstagramGraphQL(operation, docId, JSON.stringify(variables), cookieHeader);
    const outer = JSON.parse(raw);
    const body = String(outer.body || '');
    let parsed: any = null;
    try {
      parsed = body ? JSON.parse(body) : null;
    } catch {
      parsed = null;
    }
    return { status: Number(outer.status || 0), json: parsed, raw: body };
  } catch {
    return { status: 0, json: null, raw: '' };
  }
}

function graphqlErrorMessage(res: { status: number; json: any | null; raw: string }): string {
  const err = res.json?.errors?.[0]?.message;
  if (typeof err === 'string' && err) return err;
  if (res.status === 0) return 'network error talking to Instagram';
  const legacyError = res.raw.match(/"error":(\d+)/);
  if (legacyError) return `Instagram rejected the request (error ${legacyError[1]})`;
  return `HTTP ${res.status}`;
}

export interface GraphQLThread {
  fbid: string;
  title: string;
  isGroup: boolean;
  users: any[];
}

function toThread(node: any): GraphQLThread | null {
  const t = node?.as_ig_direct_thread || node;
  if (!t) return null;
  const fbid = String(t.thread_fbid || t.id || '');
  if (!fbid) return null;
  return {
    fbid,
    title: String(t.thread_title || ''),
    isGroup: Boolean(t.is_group) || (Array.isArray(t.users) && t.users.length > 1),
    users: Array.isArray(t.users) ? t.users : [],
  };
}

function senderPkMap(thread: any): Map<string, string> {
  const map = new Map<string, string>();
  const add = (u: any) => {
    const fbid = String(u?.interop_messaging_user_fbid || u?.fbid_v2 || '');
    const pk = String(u?.id || u?.pk || '');
    if (fbid && pk) map.set(fbid, pk);
  };
  for (const u of thread?.users || []) add(u);
  add(thread?.viewer);
  return map;
}

/** Converts a Slide message into the item shape the dossier parser understands. */
function toLegacyItem(message: any, senderPk: string): any | null {
  const timestampMs = Number(message?.timestamp_ms || 0);
  if (!timestampMs) return null;

  const base = {
    item_id: String(message?.id || ''),
    user_id: senderPk,
    timestamp: timestampMs,
  };

  const contentType = String(message?.content_type || '');

  if (contentType === 'MESSAGE_INLINE_SHARE') {
    const xma = message?.content?.xma;
    const targetUrl = String(xma?.target_url || '');
    if (!targetUrl) return null;
    return {
      ...base,
      item_type: 'xma_media_share',
      xma_media_share: [
        {
          target_url: targetUrl,
          header_title_text: String(xma?.header_title_text || ''),
          preview_image: { url: String(xma?.preview_image?.url || '') },
        },
      ],
    };
  }

  if (contentType === 'TEXT') {
    const text = String(message?.text_body || message?.content?.text_body || '');
    if (!text) return null;
    return { ...base, item_type: 'text', text };
  }

  return null;
}

export function threadItemsFromDetail(detailJson: any): {
  items: any[];
  viewerPk: string;
  rawEdgeCount: number;
  hasPreviousPage: boolean | undefined;
} {
  const thread = detailJson?.data?.get_slide_thread_nullable?.as_ig_direct_thread;
  if (!thread) return { items: [], viewerPk: '', rawEdgeCount: 0, hasPreviousPage: undefined };
  const pkByFbid = senderPkMap(thread);
  const viewerPk = String(thread?.viewer?.id || thread?.viewer_id || '');
  const edges: any[] = Array.isArray(thread?.slide_messages?.edges) ? thread.slide_messages.edges : [];
  const rawHasPrev = thread?.slide_messages?.page_info?.has_previous_page;
  const hasPreviousPage = typeof rawHasPrev === 'boolean' ? rawHasPrev : undefined;
  const items: any[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    const message = edge?.node;
    if (!message) continue;
    const id = String(message.id || '');
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const senderPk = pkByFbid.get(String(message.sender_fbid || '')) || '';
    const item = toLegacyItem(message, senderPk);
    if (item) items.push(item);
  }
  return { items, viewerPk, rawEdgeCount: edges.length, hasPreviousPage };
}

function threadVariables(fbid: string, pageCount = 20): Record<string, unknown> {
  return {
    min_uq_seq_id: null,
    thread_fbid: fbid,
    __relay_internal__pv__IGDEnableOffMsysChatThemesQErelayprovider: false,
    __relay_internal__pv__IGDInitialMessagePageCountrelayprovider: pageCount,
    __relay_internal__pv__PolarisAIGMAccountLabelEnabledrelayprovider: false,
  };
}

export function androidGraphQLThreadItems(
  cookieHeader: string,
  threadFbid: string,
  pageCount = 20
): {
  items: any[];
  viewerPk: string;
  rawEdgeCount: number;
  hasOlder: boolean;
  nextPageCount: number | null;
} | null {
  const res = callGraphQL(THREAD_OPERATION, THREAD_DOC_ID, threadVariables(threadFbid, pageCount), cookieHeader);
  if (!res.json?.data) return null;
  const detail = threadItemsFromDetail(res.json);
  const { hasOlder, nextPageCount } = computeHasMoreHistory(
    detail.rawEdgeCount,
    pageCount,
    detail.hasPreviousPage
  );
  return {
    items: detail.items,
    viewerPk: detail.viewerPk,
    rawEdgeCount: detail.rawEdgeCount,
    hasOlder,
    nextPageCount,
  };
}

export async function androidGraphQLThreadItemsAsync(
  cookieHeader: string,
  threadFbid: string,
  pageCount = 20
): Promise<{
  items: any[];
  viewerPk: string;
  rawEdgeCount: number;
  hasOlder: boolean;
  nextPageCount: number | null;
} | null> {
  const b = bridge();
  if (b?.fetchInstagramGraphQLAsync) {
    const vars = JSON.stringify(threadVariables(threadFbid, pageCount));
    const raw = await invokeBridgeAsync((reqId) =>
      b.fetchInstagramGraphQLAsync!(reqId, THREAD_OPERATION, THREAD_DOC_ID, vars, cookieHeader)
    );
    try {
      const outer = JSON.parse(raw || '{}');
      const parsed = outer.body ? JSON.parse(outer.body) : null;
      if (parsed?.data) {
        const detail = threadItemsFromDetail(parsed);
        const { hasOlder, nextPageCount } = computeHasMoreHistory(
          detail.rawEdgeCount,
          pageCount,
          detail.hasPreviousPage
        );
        return {
          items: detail.items,
          viewerPk: detail.viewerPk,
          rawEdgeCount: detail.rawEdgeCount,
          hasOlder,
          nextPageCount,
        };
      }
    } catch {
      return null;
    }
    return null;
  }
  return androidGraphQLThreadItems(cookieHeader, threadFbid, pageCount);
}

/** Fetches every thread detail through one parallel native batch without blocking the JS thread. */
async function fetchThreadDetailsAsync(
  cookieHeader: string,
  threads: GraphQLThread[],
  pageCount: number
): Promise<(any | null)[]> {
  const b = bridge() as
    | (GraphQLBridge & { fetchInstagramGraphQLBatch?: (requestsJson: string, cookieHeader: string) => string })
    | undefined;
  const payload = JSON.stringify(
    threads.map((t) => ({
      op: THREAD_OPERATION,
      docId: THREAD_DOC_ID,
      variables: threadVariables(t.fbid, pageCount),
    }))
  );

  if (b?.fetchInstagramGraphQLBatchAsync) {
    try {
      const rawStr = await invokeBridgeAsync((reqId) =>
        b.fetchInstagramGraphQLBatchAsync!(reqId, payload, cookieHeader)
      );
      const raw = JSON.parse(rawStr || '{}');
      const results: any[] = Array.isArray(raw?.results) ? raw.results : [];
      if (results.length === threads.length) {
        return results.map((r) => {
          try {
            return r?.body ? JSON.parse(r.body) : null;
          } catch {
            return null;
          }
        });
      }
    } catch {
      // fall through
    }
  }
  return fetchThreadDetails(cookieHeader, threads, pageCount);
}

/** Fetches every thread detail through one parallel native batch. */
function fetchThreadDetails(
  cookieHeader: string,
  threads: GraphQLThread[],
  pageCount: number
): (any | null)[] {
  const b = (window as any).AndroidReelWrapped as
    | { fetchInstagramGraphQLBatch?: (requestsJson: string, cookieHeader: string) => string }
    | undefined;
  if (b?.fetchInstagramGraphQLBatch) {
    try {
      const payload = JSON.stringify(
        threads.map((t) => ({
          op: THREAD_OPERATION,
          docId: THREAD_DOC_ID,
          variables: threadVariables(t.fbid, pageCount),
        }))
      );
      const raw = JSON.parse(b.fetchInstagramGraphQLBatch(payload, cookieHeader));
      const results: any[] = Array.isArray(raw?.results) ? raw.results : [];
      if (results.length === threads.length) {
        return results.map((r) => {
          try {
            return r?.body ? JSON.parse(r.body) : null;
          } catch {
            return null;
          }
        });
      }
    } catch {
      // fall through to per-thread calls
    }
  }
  return threads.map((t) => {
    const res = callGraphQL(
      THREAD_OPERATION,
      THREAD_DOC_ID,
      threadVariables(t.fbid, pageCount),
      cookieHeader
    );
    return res.json;
  });
}

function deviceIdFromCookie(cookieHeader: string): string {
  const match = cookieHeader.match(/(?:^|;\s*)ig_did=([^;]+)/);
  return match ? match[1] : '';
}

function viewerNameFromBridge(cookieHeader: string): string {
  try {
    return String(bridge()?.getInstagramViewer?.(cookieHeader) || '');
  } catch {
    return '';
  }
}

async function friendsFromThreads(
  withItems: any[],
  viewerPk: string,
  username: string
): Promise<{ username: string; friends: FriendDossier[] }> {
  const built = await buildFriendsFromDirectInbox(
    { viewer: { pk: viewerPk, username }, inbox: { threads: withItems } },
    viewerPk,
    0,
    async () => ({ status: 0, json: null })
  );
  return { username: built.username, friends: built.friends };
}

export interface GraphQLScanResult {
  ok: true;
  username: string;
  friends: FriendDossier[];
  sessionCookie: string;
  viewerPk: string;
  totalThreads: number;
  nextOffset: number;
  hasMoreThreads: boolean;
}

export async function buildFriendsFromGraphQL(
  cookieHeader: string,
  dsUserId: string,
  onProgress?: (count: number, name: string) => void,
  options?: {
    pageCount?: number;
    /** Called after each batch so the UI can show totals climbing. */
    onPartial?: (friends: FriendDossier[]) => void;
    /** Index of the first inbox thread this pass should read. */
    threadOffset?: number;
    /** How many threads this pass reads (the manual "load more" batch size). */
    threadLimit?: number;
  }
): Promise<GraphQLScanResult | { ok: false; message: string }> {
  const inboxRes = callGraphQL(
    INBOX_OPERATION,
    INBOX_DOC_ID,
    {
      device_id_for_iris_subscription: deviceIdFromCookie(cookieHeader),
      __relay_internal__pv__IGDIsProfessionalAccountGKrelayprovider: false,
      __relay_internal__pv__IGDPinnedThreadsRenderEnabledGKrelayprovider: true,
      __relay_internal__pv__IGDMaxUnreadMessagesCountrelayprovider: 5,
      __relay_internal__pv__PolarisAIGMAccountLabelEnabledrelayprovider: false,
      __relay_internal__pv__IGDThreadListActionsEnabledGKrelayprovider: true,
    },
    cookieHeader
  );

  const mailbox = inboxRes.json?.data?.get_slide_mailbox_for_iris_subscription;
  const edges: any[] = Array.isArray(mailbox?.threads_by_folder?.edges)
    ? mailbox.threads_by_folder.edges
    : [];

  if (!mailbox) {
    return {
      ok: false,
      message: `Instagram did not return your inbox (${graphqlErrorMessage(inboxRes)}).`,
    };
  }

  const allThreads = edges
    .map((edge) => toThread(edge?.node))
    .filter((t): t is GraphQLThread => Boolean(t));

  // Instagram hands back the whole inbox list, but decoding every thread's full
  // history at once is slow, so each pass reads one slice. The offset lets the
  // leaderboard keep pulling the next slice on demand until the inbox ends.
  const totalThreads = allThreads.length;
  const threadOffset = Math.max(0, Math.floor(options?.threadOffset ?? 0));
  const threadLimit = Math.max(1, Math.floor(options?.threadLimit ?? 15));
  const threads = allThreads.slice(threadOffset, threadOffset + threadLimit);
  const nextOffset = threadOffset + threads.length;
  const hasMoreThreads = nextOffset < totalThreads;

  // Each thread detail carries the reel links the inbox summary omits, and the
  // dashboard needs them for every thread. Threads are fetched in small chunks so
  // a deep scan can hand partial results to the UI as it goes.
  const pageCount = options?.pageCount ?? INITIAL_PAGE_COUNT;
  const username = viewerNameFromBridge(cookieHeader) || 'instagram_user';
  const withItems: any[] = [];
  let viewerPk = dsUserId;
  // Small batches on purpose. Instagram throttles and eventually signs out
  // sessions that fire wide bursts of thread queries, so this reads two at a
  // time with a short pause between chunks instead of hammering the mailbox.
  const deep = pageCount >= FULL_HISTORY_PAGE_COUNT;
  const chunkSize = deep ? 2 : 3;
  const chunkPauseMs = () => (deep ? 700 : 400) + Math.floor(Math.random() * 350);

  for (let start = 0; start < threads.length; start += chunkSize) {
    const chunk = threads.slice(start, start + chunkSize);
    const details = await fetchThreadDetailsAsync(cookieHeader, chunk, pageCount);
    const chunkWithItems: any[] = [];
    chunk.forEach((thread, index) => {
      const parsed = threadItemsFromDetail(details[index] || {});
      if (parsed.viewerPk) viewerPk = parsed.viewerPk;
      const { hasOlder, nextPageCount } = computeHasMoreHistory(
        parsed.rawEdgeCount,
        pageCount,
        parsed.hasPreviousPage
      );
      const name =
        thread.title || thread.users[0]?.full_name || thread.users[0]?.username || 'thread';
      const threadEntry = {
        thread_id: thread.fbid,
        thread_title: thread.title,
        is_group: thread.isGroup,
        users: thread.users.map((u: any) => ({
          pk: String(u?.id || u?.pk || ''),
          username: String(u?.username || ''),
          full_name: String(u?.full_name || ''),
          profile_pic_url: String(u?.profile_pic_url || ''),
        })),
        items: parsed.items,
        oldest_cursor: hasOlder && nextPageCount ? String(nextPageCount) : null,
        has_older: hasOlder,
      };
      withItems.push(threadEntry);
      chunkWithItems.push(threadEntry);
      onProgress?.(withItems.length, String(name));
    });
    if (options?.onPartial && chunkWithItems.length > 0) {
      options.onPartial((await friendsFromThreads(chunkWithItems, viewerPk, username)).friends);
    }
    if (start + chunkSize < threads.length) {
      await new Promise((resolve) => setTimeout(resolve, chunkPauseMs()));
    }
  }

  const built = await friendsFromThreads(withItems, viewerPk, username);

  return {
    ok: true,
    username: built.username,
    friends: built.friends,
    sessionCookie: cookieHeader,
    viewerPk,
    totalThreads,
    nextOffset,
    hasMoreThreads,
  };
}
