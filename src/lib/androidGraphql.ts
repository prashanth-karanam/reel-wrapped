import type { FriendDossier } from '../types/reel';
import { buildFriendsFromDirectInbox } from './directInboxParser';
import { decodeIgMojibake } from './mojibake';

/**
 * Instagram's web client no longer serves the legacy /api/v1/direct_v2/* REST
 * routes to logged-in browser sessions (www answers 404, i.instagram.com answers
 * 400 "Prompt has contribution"). DMs are read through persisted Relay GraphQL
 * operations instead. These are the doc ids shipped by the web client build we
 * captured; a rotated id shows up as a GraphQL error and falls back to REST.
 */
const INBOX_OPERATION = 'PolarisDirectInboxQuery';
const INBOX_DOC_ID = '27262915580045003';
const INBOX_FALLBACK_DOC_ID = '30045970898424867';
const INBOX_PAGE_OPERATION = 'IGDThreadListOffMsysPaginationQuery';
const INBOX_PAGE_DOC_ID = '29321173247509160';
const THREAD_OPERATION = 'IGDThreadDetailQuery';
const THREAD_DOC_ID = '37117700834487428';
const THREAD_FALLBACK_DOC_ID = '29559327337058420';
const MESSAGE_LIST_OPERATION = 'IGDMessageListOffMsysQuery';
const MESSAGE_LIST_DOC_ID = '40893411933605817';

/** Quick first paint: Instagram's own initial page size. */
export const INITIAL_PAGE_COUNT = 20;
/**
 * The persisted thread query ignores every cursor field (after/before/cursor...),
 * but honours __relay_internal__pv__IGDInitialMessagePageCountrelayprovider. Deep
 * passes start at 1500 and escalate up to MAX_GRAPHQL_PAGE_COUNT when a thread
 * hits the requested edge limit.
 */
export const FULL_HISTORY_PAGE_COUNT = 1000;
export const MAX_GRAPHQL_PAGE_COUNT = 25000;

export function computeHasMoreHistory(
  rawEdgeCount: number,
  requestedPageCount: number,
  hasMoreOlder?: boolean
): { hasOlder: boolean; nextPageCount: number | null } {
  if (hasMoreOlder === false) {
    return { hasOlder: false, nextPageCount: null };
  }
  const hitLimit = hasMoreOlder === true || rawEdgeCount >= requestedPageCount;
  if (hitLimit && requestedPageCount < MAX_GRAPHQL_PAGE_COUNT) {
    const nextPageCount = Math.min(
      MAX_GRAPHQL_PAGE_COUNT,
      Math.max(requestedPageCount * 3, FULL_HISTORY_PAGE_COUNT * 3)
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
  fetchInstagramApiBatchAsync?: (
    reqId: string,
    pathsJson: string,
    cookieHeader: string
  ) => void;
  getInstagramViewer?: (cookieHeader: string) => string;
  logDiag?: (message: string) => void;
}

export async function callGraphQLAsync(
  operation: string,
  docId: string,
  variables: Record<string, unknown>,
  cookieHeader: string,
  timeoutMs: number = 45_000
): Promise<{ status: number; json: any | null; raw: string }> {
  const b = bridge();
  if (b?.fetchInstagramGraphQLAsync) {
    const raw = await invokeBridgeAsync(
      (reqId) =>
        b.fetchInstagramGraphQLAsync!(
          reqId,
          operation,
          docId,
          JSON.stringify(variables),
          cookieHeader
        ),
      timeoutMs
    );
    try {
      const outer = JSON.parse(raw || '{}');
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
  return callGraphQL(operation, docId, variables, cookieHeader);
}

export async function callApiBatchAsync(
  paths: string[],
  cookieHeader: string,
  timeoutMs: number = 35_000
): Promise<Array<{ status: number; json: any | null; body: string } | null>> {
  const b = bridge() as (GraphQLBridge & {
    fetchInstagramApiBatch?: (pathsJson: string, cookieHeader: string) => string;
  }) | undefined;
  const payload = JSON.stringify(paths);
  let raw = '';
  if (b?.fetchInstagramApiBatchAsync) {
    raw = await invokeBridgeAsync(
      (reqId) => b.fetchInstagramApiBatchAsync!(reqId, payload, cookieHeader),
      timeoutMs
    );
  } else if (b?.fetchInstagramApiBatch) {
    raw = b.fetchInstagramApiBatch(payload, cookieHeader);
  } else {
    return paths.map(() => null);
  }
  try {
    const outer = JSON.parse(raw || '{}');
    const results: any[] = Array.isArray(outer?.results) ? outer.results : [];
    return paths.map((_, i) => {
      const entry = results[i];
      if (!entry?.body) return entry ? { status: Number(entry.status || 0), json: null, body: '' } : null;
      let parsed: any = null;
      try {
        parsed = JSON.parse(entry.body);
      } catch {
        parsed = null;
      }
      return { status: Number(entry.status || 0), json: parsed, body: String(entry.body || '') };
    });
  } catch {
    return paths.map(() => null);
  }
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

export function invokeBridgeAsync(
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
  slideId?: string;
  title: string;
  isGroup: boolean;
  users: any[];
}

function toThread(node: any): GraphQLThread | null {
  const t = node?.as_ig_direct_thread || node;
  if (!t) return null;
  const fbid = String(t.thread_fbid || t.id || '');
  if (!fbid) return null;
  const slideId = String(node?.id || t.id || fbid);
  return {
    fbid,
    slideId,
    title: String(t.thread_title || ''),
    isGroup: Boolean(t.is_group) || (Array.isArray(t.users) && t.users.length > 1),
    users: Array.isArray(t.users) ? t.users : [],
  };
}

function senderPkMap(thread: any, extraMap?: Map<string, string> | Record<string, string>): Map<string, string> {
  const map = new Map<string, string>();
  if (extraMap) {
    const entries = extraMap instanceof Map ? Array.from(extraMap.entries()) : Object.entries(extraMap);
    for (const [k, v] of entries) {
      if (k && v) map.set(k, v);
    }
  }
  const add = (u: any) => {
    const fbid = String(u?.interop_messaging_user_fbid || u?.fbid_v2 || '');
    const pk = String(u?.id || u?.pk || u?.igid || '');
    if (fbid && pk) map.set(fbid, pk);
  };
  for (const u of thread?.users || []) add(u);
  add(thread?.viewer);
  return map;
}

function firstXmaObject(xma: any): any | null {
  if (!xma || typeof xma !== 'object') return null;
  if (xma.target_url || xma.cta_action_url || xma.action_url) return xma;
  if (Array.isArray(xma.hscrolls) && xma.hscrolls[0]) return xma.hscrolls[0];
  return xma;
}

function isInstagramReelOrPostUrl(url: string): boolean {
  return /instagram\.com\/(?:[^/?#]+\/)?(?:reel|reels|p|tv)\//i.test(url);
}

function unwrapReactionNodes(raw: unknown): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((entry) => (entry && typeof entry === 'object' && 'node' in entry ? entry.node : entry));
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.edges)) {
      return obj.edges.map((e: any) => (e && typeof e === 'object' && 'node' in e ? e.node : e));
    }
    if (Array.isArray(obj.nodes)) return obj.nodes;
    if (Array.isArray(obj.items)) return obj.items;
    if (Array.isArray(obj.emojis)) return obj.emojis;
  }
  return [];
}

let loggedReactionShapeOnce = false;

function extractSlideMessageReactions(message: any): {
  emojis: Array<{ emoji: string; timestamp?: number }>;
  likes: Array<{ timestamp?: number }>;
} {
  const emojis: Array<{ emoji: string; timestamp?: number }> = [];
  const likes: Array<{ timestamp?: number }> = [];

  const candidates = [
    message?.msg_reactions,
    message?.reactions,
    message?.message_reactions,
    message?.emoji_reactions,
    message?.ig_message_reactions,
    message?.slide_message_reactions,
    message?.reaction_summary,
    message?.reactions_summary,
    message?.content?.reactions,
    message?.content?.msg_reactions,
  ];

  for (const cand of candidates) {
    if (!cand) continue;
    if (typeof cand === 'object' && !Array.isArray(cand) && Array.isArray((cand as any).likes)) {
      for (const l of (cand as any).likes) {
        const ts = l?.timestamp ?? l?.reaction_timestamp ?? l?.timestamp_ms;
        likes.push(ts ? { timestamp: ts } : {});
      }
    }
    const list = unwrapReactionNodes(cand);
    for (const r of list) {
      if (!r || typeof r !== 'object') {
        if (typeof r === 'string' && r.trim()) {
          emojis.push({ emoji: decodeIgMojibake(r.trim()) });
        }
        continue;
      }
      const rawEmoji =
        r.reaction ??
        r.emoji ??
        r.reaction_unicode ??
        r.emoji_char ??
        r.reaction_emoji ??
        r.text ??
        r.glyph ??
        r.value ??
        '';
      const emoji = decodeIgMojibake(String(rawEmoji || '').trim());
      if (!emoji) continue;
      const timestamp = r.timestamp ?? r.reaction_timestamp ?? r.timestamp_ms ?? r.created_at;
      const count = Number(r.count ?? r.reaction_count ?? 1);
      const repeat = Number.isFinite(count) && count > 1 ? Math.min(200, Math.floor(count)) : 1;
      for (let i = 0; i < repeat; i++) {
        emojis.push(timestamp ? { emoji, timestamp } : { emoji });
      }
    }
    if (emojis.length > 0 || likes.length > 0) break;
  }

  // Fallback for map-shaped reaction summaries like { "❤️": 3 }.
  if (emojis.length === 0 && likes.length === 0 && message?.reaction_summary && typeof message.reaction_summary === 'object' && !Array.isArray(message.reaction_summary)) {
    for (const [k, v] of Object.entries(message.reaction_summary)) {
      const n = Number(v);
      const emoji = decodeIgMojibake(String(k || '').trim());
      if (emoji && Number.isFinite(n) && n > 0 && !/^[a-z0-9_]+$/i.test(emoji)) {
        const repeat = Math.min(200, Math.floor(n));
        for (let i = 0; i < repeat; i++) emojis.push({ emoji });
      }
    }
  }

  if (!loggedReactionShapeOnce && emojis.length === 0 && likes.length === 0 && message && typeof message === 'object') {
    for (const key of Object.keys(message)) {
      if (/react/i.test(key) && message[key] != null) {
        const val = message[key];
        const nonEmpty = Array.isArray(val) ? val.length > 0 : typeof val === 'object' ? Object.keys(val).length > 0 : Boolean(val);
        if (nonEmpty) {
          loggedReactionShapeOnce = true;
          bridge()?.logDiag?.(`[RW] reactionShape ${key}=${JSON.stringify(val).slice(0, 180)}`);
          break;
        }
      }
    }
  }

  return { emojis, likes };
}

/** Converts a Slide message into the item shape the dossier parser understands. */
function toLegacyItem(message: any, senderPk: string): any | null {
  const timestampMs = Number(message?.timestamp_ms || 0);
  if (!timestampMs) return null;

  const { emojis: emojiReactions, likes: likeReactions } = extractSlideMessageReactions(message);
  const reactionsField: Record<string, unknown> = {};
  if (emojiReactions.length > 0) reactionsField.emojis = emojiReactions;
  if (likeReactions.length > 0) reactionsField.likes = likeReactions;

  const base: Record<string, unknown> = {
    item_id: String(message?.id || message?.message_id || ''),
    user_id: senderPk,
    timestamp: timestampMs,
    ...(emojiReactions.length > 0 || likeReactions.length > 0 ? { reactions: reactionsField } : {}),
  };

  const contentType = String(message?.content_type || '');
  const xma = firstXmaObject(message?.content?.xma);
  const xmaUrl = String(xma?.target_url || xma?.cta_action_url || xma?.action_url || '');

  if (
    xma &&
    xmaUrl &&
    (contentType === 'MESSAGE_INLINE_SHARE' ||
      /REEL|CLIP|MEDIA_SHARE|XMA/i.test(contentType) ||
      isInstagramReelOrPostUrl(xmaUrl))
  ) {
    const rawVideoUrl = String(
      xma?.video_url ||
        xma?.playable_url ||
        xma?.preview_media?.video_versions?.[0]?.url ||
        message?.content?.video_versions?.[0]?.url ||
        ''
    );
    return {
      ...base,
      item_type: 'xma_media_share',
      xma_media_share: [
        {
          target_url: xmaUrl,
          header_title_text: String(xma?.header_title_text || xma?.xmaHeaderTitle || ''),
          caption_body_text: String(xma?.caption_body_text || xma?.title_text || xma?.xmaTitle || ''),
          ...(rawVideoUrl ? { video_url: rawVideoUrl } : {}),
          preview_image: {
            url: String(xma?.preview_image?.url || xma?.preview_cdn_url || xma?.preview_url || ''),
          },
        },
      ],
    };
  }

  if (contentType === 'TEXT' || message?.text_body || message?.content?.text_body) {
    const text = String(message?.text_body || message?.content?.text_body || '');
    if (!text) {
      return emojiReactions.length > 0 || likeReactions.length > 0
        ? { ...base, item_type: 'reaction_holder' }
        : null;
    }
    const inlineReel = text.match(/https?:\/\/(?:www\.)?instagram\.com\/(?:reel|reels)\/[A-Za-z0-9_-]+/i);
    if (inlineReel) {
      return {
        ...base,
        item_type: 'xma_media_share',
        text,
        xma_media_share: [
          {
            target_url: inlineReel[0],
            header_title_text: '',
            caption_body_text: text,
            preview_image: { url: '' },
          },
        ],
      };
    }
    return { ...base, item_type: 'text', text };
  }

  if (emojiReactions.length > 0 || likeReactions.length > 0) {
    return { ...base, item_type: 'reaction_holder' };
  }

  return null;
}

export function threadItemsFromDetail(
  detailJson: any,
  defaultViewerPk = '',
  extraFbidMap?: Map<string, string> | Record<string, string>
): {
  items: any[];
  viewerPk: string;
  rawEdgeCount: number;
  hasPreviousPage: boolean | undefined;
  hasNextPage: boolean | undefined;
  endCursor: string | null;
  slideThreadId: string;
  fbidToPk: Record<string, string>;
  skippedTypes?: string[];
} {
  const fetchNode = detailJson?.data?.fetch__SlideThread;
  const legacyNode = detailJson?.data?.get_slide_thread_nullable;
  const rootThread = fetchNode?.as_ig_direct_thread ? fetchNode : legacyNode;
  const thread = rootThread?.as_ig_direct_thread;
  if (!thread) {
    return {
      items: [],
      viewerPk: defaultViewerPk,
      rawEdgeCount: 0,
      hasPreviousPage: undefined,
      hasNextPage: undefined,
      endCursor: null,
      slideThreadId: '',
      fbidToPk: {},
      skippedTypes: [],
    };
  }
  const pkByFbid = senderPkMap(thread, extraFbidMap);
  const viewerPk = String(thread?.viewer?.id || thread?.viewer_id || defaultViewerPk || '');
  const slideThreadId = String(rootThread?.id || thread?.id || '');
  const edges: any[] = Array.isArray(thread?.slide_messages?.edges) ? thread.slide_messages.edges : [];
  const pageInfo = thread?.slide_messages?.page_info || {};
  const rawHasPrev = pageInfo?.has_previous_page;
  const rawHasNext = pageInfo?.has_next_page;
  const hasPreviousPage = typeof rawHasPrev === 'boolean' ? rawHasPrev : undefined;
  const hasNextPage = typeof rawHasNext === 'boolean' ? rawHasNext : undefined;
  const endCursor = typeof pageInfo?.end_cursor === 'string' && pageInfo.end_cursor ? pageInfo.end_cursor : null;
  const items: any[] = [];
  const seen = new Set<string>();
  const skippedSet = new Set<string>();
  for (const edge of edges) {
    const message = edge?.node;
    if (!message) continue;
    const id = String(message.id || message.message_id || '');
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const fbid = String(message.sender_fbid || '');
    const explicitIgid = String(
      message.sender_igid || message.user_dict?.pk || message.user_dict?.igid || message.sender?.igid || ''
    );
    if (fbid && explicitIgid && !pkByFbid.has(fbid)) {
      pkByFbid.set(fbid, explicitIgid);
    }
    const senderPk = explicitIgid || pkByFbid.get(fbid) || fbid;
    const item = toLegacyItem(message, senderPk);
    if (item) {
      items.push(item);
    } else if (skippedSet.size < 8) {
      const ct = String(message.content_type || 'UNKNOWN');
      const xmaType = String(message?.content?.xma?.__typename || '');
      skippedSet.add(xmaType ? `${ct}:${xmaType}` : ct);
    }
  }
  return {
    items,
    viewerPk,
    rawEdgeCount: edges.length,
    hasPreviousPage,
    hasNextPage,
    endCursor,
    slideThreadId,
    fbidToPk: Object.fromEntries(pkByFbid.entries()),
    skippedTypes: Array.from(skippedSet),
  };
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
    detail.hasNextPage ?? detail.hasPreviousPage
  );
  return {
    items: detail.items,
    viewerPk: detail.viewerPk,
    rawEdgeCount: detail.rawEdgeCount,
    hasOlder,
    nextPageCount,
  };
}

export interface ThreadItemsBatchResult {
  items: any[];
  viewerPk: string;
  rawEdgeCount: number;
  hasOlder: boolean;
  nextPageCount: number | null;
  endCursor: string | null;
  slideThreadId: string;
  fbidToPk: Record<string, string>;
}

export async function androidGraphQLThreadItemsAsync(
  cookieHeader: string,
  threadFbid: string,
  pageCount = 20
): Promise<ThreadItemsBatchResult | null> {
  const b = bridge();
  if (b?.fetchInstagramGraphQLAsync) {
    const vars = JSON.stringify(threadVariables(threadFbid, pageCount));
    const timeoutMs = pageCount >= 4000 ? 75_000 : pageCount >= 1000 ? 60_000 : 35_000;
    for (const docId of [THREAD_DOC_ID, THREAD_FALLBACK_DOC_ID]) {
      const raw = await invokeBridgeAsync(
        (reqId) =>
          b.fetchInstagramGraphQLAsync!(reqId, THREAD_OPERATION, docId, vars, cookieHeader),
        timeoutMs
      );
      try {
        const outer = JSON.parse(raw || '{}');
        if (typeof outer.status === 'number' && outer.status >= 500) {
          break;
        }
        const parsed = outer.body ? JSON.parse(outer.body) : null;
        if (parsed?.data?.get_slide_thread_nullable || parsed?.data?.fetch__SlideThread) {
          const detail = threadItemsFromDetail(parsed);
          const hasErrors = Array.isArray(parsed?.errors) && parsed.errors.length > 0;
          if (hasErrors && detail.rawEdgeCount === 0) {
            continue;
          }
          const { hasOlder: computedOlder, nextPageCount } = computeHasMoreHistory(
            detail.rawEdgeCount,
            pageCount,
            detail.hasNextPage ?? detail.hasPreviousPage
          );
          const hasOlder = hasErrors
            ? true
            : detail.rawEdgeCount >= pageCount
            ? true
            : detail.endCursor
            ? Boolean(detail.hasNextPage ?? computedOlder)
            : computedOlder;
          if (pageCount >= 500) {
            const oldestTs = detail.items.length
              ? new Date(Number(detail.items[detail.items.length - 1]?.timestamp || 0))
                  .toISOString()
                  .slice(0, 10)
              : '-';
            const diag = `[RW] detail=${threadFbid} req=${pageCount} edges=${detail.rawEdgeCount} items=${detail.items.length} hasNext=${detail.hasNextPage} hasPrev=${detail.hasPreviousPage} endCur=${Boolean(detail.endCursor)} oldest=${oldestTs} skipped=${(detail.skippedTypes || []).join(',')}`;
            console.warn(diag);
            b?.logDiag?.(diag);
          }
          return {
            items: detail.items,
            viewerPk: detail.viewerPk,
            rawEdgeCount: detail.rawEdgeCount,
            hasOlder,
            nextPageCount,
            endCursor: detail.endCursor,
            slideThreadId: detail.slideThreadId,
            fbidToPk: detail.fbidToPk,
          };
        }
      } catch {
        // try fallback docId
      }
    }
    return null;
  }
  const sync = androidGraphQLThreadItems(cookieHeader, threadFbid, pageCount);
  return sync ? { ...sync, endCursor: null, slideThreadId: threadFbid, fbidToPk: {} } : null;
}

/**
 * Fetches one page of older messages using Instagram's forward connection cursor
 * (`IGDMessageListOffMsysQuery`), avoiding the ~2k-3k message ceiling of initial
 * `IGDThreadDetailQuery` calls.
 */
export async function androidGraphQLMessagePageAsync(
  cookieHeader: string,
  slideThreadId: string,
  afterCursor: string | null = null,
  pageSize = 300,
  defaultViewerPk = '',
  fallbackThreadFbid?: string,
  knownFbidToPk?: Record<string, string>
): Promise<ThreadItemsBatchResult | null> {
  const candidates = Array.from(
    new Set([slideThreadId, fallbackThreadFbid || ''].filter(Boolean))
  );
  for (const id of candidates) {
    const vars = {
      after: afterCursor || null,
      before: null,
      first: pageSize,
      id,
      last: null,
      newer_than_message_id: null,
      older_than_message_id: null,
      __relay_internal__pv__IGDInitialMessagePageCountrelayprovider: pageSize,
      __relay_internal__pv__IGDStoryReplyGroupingEnabledrelayprovider: false,
    };
    let res = await callGraphQLAsync(MESSAGE_LIST_OPERATION, MESSAGE_LIST_DOC_ID, vars, cookieHeader);
    let hasThread = Boolean(res.json?.data?.fetch__SlideThread?.as_ig_direct_thread);
    let hasErrors =
      !res.json ||
      res.status === 0 ||
      res.status >= 400 ||
      (Array.isArray(res.json?.errors) && res.json.errors.length > 0);
    if (!hasThread || hasErrors) {
      await new Promise((r) => setTimeout(r, 600));
      res = await callGraphQLAsync(MESSAGE_LIST_OPERATION, MESSAGE_LIST_DOC_ID, vars, cookieHeader);
      hasThread = Boolean(res.json?.data?.fetch__SlideThread?.as_ig_direct_thread);
      hasErrors =
        !res.json ||
        res.status === 0 ||
        res.status >= 400 ||
        (Array.isArray(res.json?.errors) && res.json.errors.length > 0);
    }
    if (!hasThread) continue;
    const detail = threadItemsFromDetail(res.json, defaultViewerPk, knownFbidToPk);
    if (hasErrors && detail.rawEdgeCount === 0) {
      continue;
    }
    const moreFlag =
      detail.hasNextPage === true ||
      (detail.hasNextPage === undefined &&
        Boolean(detail.endCursor) &&
        detail.endCursor !== afterCursor &&
        detail.rawEdgeCount > 0);
    const hasNext = Boolean(
      (hasErrors && detail.endCursor) ||
        (moreFlag &&
          detail.endCursor &&
          detail.endCursor !== afterCursor &&
          detail.rawEdgeCount > 0)
    );
    const oldestTs = detail.items.length
      ? new Date(Number(detail.items[detail.items.length - 1]?.timestamp || 0))
          .toISOString()
          .slice(0, 10)
      : '-';
    const pageDiag = `[RW] msgPage=${id} edges=${detail.rawEdgeCount} items=${detail.items.length} hasNext=${detail.hasNextPage} endCur=${Boolean(detail.endCursor)} oldest=${oldestTs} skipped=${(detail.skippedTypes || []).join(',')}`;
    console.warn(pageDiag);
    bridge()?.logDiag?.(pageDiag);
    return {
      items: detail.items,
      viewerPk: detail.viewerPk,
      rawEdgeCount: detail.rawEdgeCount,
      hasOlder: hasNext,
      nextPageCount: null,
      endCursor: detail.endCursor,
      slideThreadId: detail.slideThreadId || id,
      fbidToPk: detail.fbidToPk,
    };
  }
  if (!afterCursor && fallbackThreadFbid) {
    return androidGraphQLThreadItemsAsync(cookieHeader, fallbackThreadFbid, pageSize);
  }
  return null;
}

function findThreadsFolderConnection(root: any): { edges: any[]; page_info?: any } | null {
  if (!root || typeof root !== 'object') return null;
  if (root.threads_by_folder && Array.isArray(root.threads_by_folder.edges)) {
    return root.threads_by_folder;
  }
  if (Array.isArray(root.edges) && root.page_info) {
    return root;
  }
  for (const key of Object.keys(root)) {
    const val = root[key];
    if (val && typeof val === 'object') {
      const found = findThreadsFolderConnection(val);
      if (found) return found;
    }
  }
  return null;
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
  const metaByThread = new Map<string, { slideThreadId?: string }>();
  for (const t of withItems) {
    if (t?.thread_id) {
      metaByThread.set(String(t.thread_id), { slideThreadId: t.slide_thread_id });
    }
  }
  const built = await buildFriendsFromDirectInbox(
    { viewer: { pk: viewerPk, username }, inbox: { threads: withItems } },
    viewerPk,
    0,
    async () => ({ status: 0, json: null })
  );
  for (const friend of built.friends) {
    const meta = friend.threadId ? metaByThread.get(friend.threadId) : undefined;
    if (meta?.slideThreadId) friend.slideThreadId = meta.slideThreadId;
    friend.historyCursorVer = 2;
  }
  return { username: built.username, friends: built.friends };
}

export interface ThreadArchiveBatch {
  threadId: string;
  slideThreadId: string;
  viewerPk: string;
  endCursor: string | null;
  hasOlder: boolean;
  fbidToPk: Record<string, string>;
  users: Array<{ pk: string; username: string; full_name: string; profile_pic_url: string }>;
  items: any[];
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
    /** Called immediately after each chat completes so totals and rows update live. */
    onPartial?: (friends: FriendDossier[]) => void;
    /** Called with compact raw items per thread so incremental scans merge new + archived DMs. */
    onThreadArchive?: (
      entry: ThreadArchiveBatch
    ) => Promise<{ items: any[]; oldestCursor: string | null; hasOlder: boolean } | void> | void;
    /** Index of the first inbox thread this pass should read. */
    threadOffset?: number;
    /** How many threads this pass reads (the manual "load more" batch size). */
    threadLimit?: number;
  }
): Promise<GraphQLScanResult | { ok: false; message: string }> {
  const inboxVars = {
    device_id_for_iris_subscription: deviceIdFromCookie(cookieHeader),
    __relay_internal__pv__IGDIsProfessionalAccountGKrelayprovider: false,
    __relay_internal__pv__IGDPinnedThreadsRenderEnabledGKrelayprovider: true,
    __relay_internal__pv__IGDMaxUnreadMessagesCountrelayprovider: 5,
    __relay_internal__pv__PolarisAIGMAccountLabelEnabledrelayprovider: false,
    __relay_internal__pv__IGDThreadListActionsEnabledGKrelayprovider: true,
  };
  let inboxRes = await callGraphQLAsync(INBOX_OPERATION, INBOX_DOC_ID, inboxVars, cookieHeader);
  if (!inboxRes.json?.data?.get_slide_mailbox_for_iris_subscription) {
    inboxRes = await callGraphQLAsync(INBOX_OPERATION, INBOX_FALLBACK_DOC_ID, inboxVars, cookieHeader);
  }

  const mailbox = inboxRes.json?.data?.get_slide_mailbox_for_iris_subscription;
  const mailboxId = String(mailbox?.id || '');
  const initialFolder = mailbox?.threads_by_folder;
  const initialEdges: any[] = Array.isArray(initialFolder?.edges) ? initialFolder.edges : [];

  if (!mailbox) {
    return {
      ok: false,
      message: `Instagram did not return your inbox (${graphqlErrorMessage(inboxRes)}).`,
    };
  }

  const allThreads: GraphQLThread[] = [];
  const seenFbids = new Set<string>();
  const appendEdges = (edgesToAdd: any[]) => {
    for (const edge of edgesToAdd) {
      const t = toThread(edge?.node);
      if (t && !seenFbids.has(t.fbid)) {
        seenFbids.add(t.fbid);
        allThreads.push(t);
      }
    }
  };
  appendEdges(initialEdges);

  const threadOffset = Math.max(0, Math.floor(options?.threadOffset ?? 0));
  const threadLimit = Math.max(1, Math.floor(options?.threadLimit ?? 15));
  const neededCount = threadOffset + threadLimit;

  let inboxCursor = String(initialFolder?.page_info?.end_cursor || '');
  let mailboxHasNext = Boolean(initialFolder?.page_info?.has_next_page && inboxCursor);
  let safetyPages = 0;

  while (allThreads.length < neededCount && mailboxHasNext && mailboxId && safetyPages < 80) {
    safetyPages += 1;
    const pageVars = {
      count: 15,
      cursor: inboxCursor,
      folder: 'INBOX',
      newer_than_timestamp_ms: null,
      id: mailboxId,
      __relay_internal__pv__IGDPinnedThreadsRenderEnabledGKrelayprovider: true,
      __relay_internal__pv__IGDMaxUnreadMessagesCountrelayprovider: 5,
      __relay_internal__pv__IGDThreadListActionsEnabledGKrelayprovider: true,
    };
    let pageRes = await callGraphQLAsync(INBOX_PAGE_OPERATION, INBOX_PAGE_DOC_ID, pageVars, cookieHeader);
    let conn = findThreadsFolderConnection(pageRes.json?.data);
    let pageErr =
      !pageRes.json ||
      pageRes.status === 0 ||
      pageRes.status >= 400 ||
      (Array.isArray(pageRes.json?.errors) && pageRes.json.errors.length > 0);
    if (!conn || pageErr) {
      await new Promise((r) => setTimeout(r, 700));
      pageRes = await callGraphQLAsync(INBOX_PAGE_OPERATION, INBOX_PAGE_DOC_ID, pageVars, cookieHeader);
      conn = findThreadsFolderConnection(pageRes.json?.data);
      pageErr =
        !pageRes.json ||
        pageRes.status === 0 ||
        pageRes.status >= 400 ||
        (Array.isArray(pageRes.json?.errors) && pageRes.json.errors.length > 0);
    }
    if (!conn || !Array.isArray(conn.edges) || conn.edges.length === 0) {
      // Never hallucinate end-of-inbox if the pagination query errored transiently.
      mailboxHasNext = Boolean(pageErr || !conn);
      break;
    }
    const prevCount = allThreads.length;
    appendEdges(conn.edges);
    const nextCursor = String(conn.page_info?.end_cursor || '');
    const nextFlag = Boolean(conn.page_info?.has_next_page);
    if (!nextFlag || !nextCursor || nextCursor === inboxCursor || allThreads.length === prevCount) {
      mailboxHasNext = false;
      break;
    }
    inboxCursor = nextCursor;
    mailboxHasNext = true;
  }

  const totalThreads = allThreads.length;
  const threads = allThreads.slice(threadOffset, neededCount);
  const nextOffset = threadOffset + threads.length;
  const hasMoreThreads = nextOffset < totalThreads || mailboxHasNext;

  const pageCount = options?.pageCount ?? INITIAL_PAGE_COUNT;
  const username = viewerNameFromBridge(cookieHeader) || 'instagram_user';
  const withItems: any[] = [];
  let viewerPk = dsUserId;
  const deep = pageCount >= FULL_HISTORY_PAGE_COUNT;
  const concurrency = deep ? 2 : 3;

  let nextIdx = 0;
  const runWorker = async (workerSlot: number) => {
    while (nextIdx < threads.length) {
      const idx = nextIdx++;
      const thread = threads[idx];
      if (idx > 0 || workerSlot > 0) {
        await new Promise((r) => setTimeout(r, (deep ? 200 : 100) + Math.floor(Math.random() * 150)));
      }
      let parsed = await androidGraphQLThreadItemsAsync(cookieHeader, thread.fbid, pageCount);
      if (!parsed) {
        await new Promise((r) => setTimeout(r, 600));
        parsed = await androidGraphQLThreadItemsAsync(
          cookieHeader,
          thread.fbid,
          Math.min(pageCount, 80)
        );
      }
      if (parsed?.viewerPk) viewerPk = parsed.viewerPk;

      const mappedUsers = thread.users.map((u: any) => ({
        pk: String(u?.id || u?.pk || ''),
        username: String(u?.username || ''),
        full_name: String(u?.full_name || ''),
        profile_pic_url: String(u?.profile_pic_url || ''),
      }));
      const slideThreadId = parsed?.slideThreadId || thread.slideId || thread.fbid;
      const effectiveHasOlder = parsed ? parsed.hasOlder : true;
      const cursorToken = effectiveHasOlder && parsed
        ? parsed.endCursor || (parsed.nextPageCount ? String(parsed.nextPageCount) : null)
        : null;
      const name = thread.title || thread.users[0]?.full_name || thread.users[0]?.username || 'thread';
      const threadEntry = {
        thread_id: thread.fbid,
        slide_thread_id: slideThreadId,
        thread_title: thread.title,
        is_group: thread.isGroup,
        users: mappedUsers,
        items: parsed ? parsed.items : [],
        oldest_cursor: cursorToken as string | null,
        has_older: effectiveHasOlder,
      };
      const mergedArchive = await options?.onThreadArchive?.({
        threadId: thread.fbid,
        slideThreadId,
        viewerPk: parsed?.viewerPk || viewerPk,
        endCursor: parsed?.endCursor || null,
        hasOlder: effectiveHasOlder,
        fbidToPk: parsed?.fbidToPk || {},
        users: mappedUsers,
        items: parsed ? parsed.items : [],
      });
      if (mergedArchive) {
        threadEntry.items = mergedArchive.items;
        threadEntry.oldest_cursor = mergedArchive.oldestCursor;
        threadEntry.has_older = mergedArchive.hasOlder;
      }
      withItems.push(threadEntry);
      onProgress?.(withItems.length, String(name));
      if (options?.onPartial) {
        const single = await friendsFromThreads([threadEntry], viewerPk, username);
        if (single.friends.length > 0) {
          options.onPartial(single.friends);
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, threads.length)) }, (_, slot) =>
      runWorker(slot)
    )
  );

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
