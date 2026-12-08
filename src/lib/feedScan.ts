import type { FeedPost } from '../types/reel';
import { callGraphQLAsync } from './androidGraphql';

const CLIPS_OPERATION = 'PolarisClipsTabRootPaginationQuery';
const CLIPS_DOC_ID = '29633519916309317';

export type FeedScanResult =
  | { ok: true; posts: FeedPost[]; scrolls: number; tookMs: number }
  | { ok: false; message: string; loginRequired?: boolean };

interface FeedScanBridge {
  startFeedScan?: () => void;
  getSavedInstagramCookies?: () => string;
  fetchInstagramGraphQLAsync?: (...args: any[]) => void;
}

declare global {
  interface Window {
    __onAndroidFeedScanResult?: (payloadJson: string) => void;
  }
}

let feedScanInFlight = false;

export function isFeedScanAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const b = (window as any).AndroidReelWrapped as FeedScanBridge | undefined;
  return Boolean(b?.fetchInstagramGraphQLAsync || b?.startFeedScan);
}

function sanitizePosts(raw: unknown): FeedPost[] {
  if (!Array.isArray(raw)) return [];
  const posts: FeedPost[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const author = String((item as any).author || '').replace(/^@/, '').trim();
    if (!author) continue;
    posts.push({
      author,
      caption: String((item as any).caption || '').slice(0, 240),
      likesText: String((item as any).likesText || '').slice(0, 24),
      hasVideo: Boolean((item as any).hasVideo),
      code: String((item as any).code || '').slice(0, 40),
      sponsored: Boolean((item as any).sponsored),
    });
    if (posts.length >= 200) break;
  }
  return posts;
}

async function fetchReelsViaGraphQL(cookieHeader: string): Promise<{
  posts: FeedPost[];
  scrolls: number;
} | null> {
  if (!cookieHeader || !cookieHeader.includes('sessionid=')) return null;
  const posts: FeedPost[] = [];
  const seen = new Set<string>();
  const seenIds: string[] = [];
  let cursor: string | null = null;
  let pages = 0;

  while (posts.length < 18 && pages < 10) {
    pages += 1;
    const res = await callGraphQLAsync(
      CLIPS_OPERATION,
      CLIPS_DOC_ID,
      {
        after: cursor,
        before: null,
        data: {
          container_module: 'clips_viewer_clips_tab',
          seen_reels: JSON.stringify(seenIds.slice(-15)),
        },
        first: 12,
        last: null,
        __relay_internal__pv__PolarisReelsRecoDebugOverlayEnabledrelayprovider: false,
        __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: true,
        __relay_internal__pv__PolarisProductTagIndicatorEnabledrelayprovider: true,
        __relay_internal__pv__PolarisThreadsStyleCommentsEnabledrelayprovider: false,
      },
      cookieHeader,
      20_000
    );
    const conn = res.json?.data?.xdt_api__v1__clips__home__connection_v2;
    const edges: any[] = Array.isArray(conn?.edges) ? conn.edges : [];
    if (edges.length === 0) break;

    for (const edge of edges) {
      const media = edge?.node?.media;
      if (!media || typeof media !== 'object') continue;
      const author = String(media.user?.username || '').replace(/^@/, '').trim();
      if (!author) continue;
      const code = String(media.code || '').slice(0, 40);
      const id = String(media.id || media.pk || code || author);
      if (seen.has(id)) continue;
      seen.add(id);
      if (media.id) seenIds.push(String(media.id));

      const likes =
        typeof media.like_count === 'number' && Number.isFinite(media.like_count)
          ? String(media.like_count)
          : '';
      const inv = String(media.inventory_source || '').toLowerCase();
      posts.push({
        author,
        caption: String(media.caption?.text || '').slice(0, 240),
        likesText: likes.slice(0, 24),
        hasVideo:
          media.media_type === 2 ||
          Boolean(media.clips_metadata) ||
          (Array.isArray(media.video_versions) && media.video_versions.length > 0),
        code,
        sponsored: Boolean(media.is_paid_partnership || inv.includes('ad') || media.clips_metadata?.is_ad),
      });
    }

    const pi = conn?.page_info;
    const nextCursor = typeof pi?.end_cursor === 'string' && pi.end_cursor ? pi.end_cursor : null;
    if (!pi?.has_next_page || !nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }

  return posts.length > 0 ? { posts: posts.slice(0, 40), scrolls: pages } : null;
}

/**
 * Reads your personalized Reels feed quietly via GraphQL without opening any
 * Instagram web screen, falling back to a hidden background WebView only if needed.
 */
export async function androidScanFeed(
  cookieHeader: string = '',
  timeoutMs: number = 60_000
): Promise<FeedScanResult> {
  const bridge = (window as any).AndroidReelWrapped as FeedScanBridge | undefined;
  if (!bridge?.fetchInstagramGraphQLAsync && !bridge?.startFeedScan) {
    return {
      ok: false,
      message: 'Feed check runs in the Android app. Open Reel Wrapped on your phone to scan your feed.',
    };
  }
  if (feedScanInFlight) {
    return { ok: false, message: 'A feed scan is already running.' };
  }
  feedScanInFlight = true;
  const startedAt = Date.now();

  try {
    const resolvedCookie =
      cookieHeader || String(bridge.getSavedInstagramCookies?.() || '').trim();
    if (resolvedCookie && bridge.fetchInstagramGraphQLAsync) {
      const gql = await fetchReelsViaGraphQL(resolvedCookie);
      if (gql && gql.posts.length >= 4) {
        feedScanInFlight = false;
        return {
          ok: true,
          posts: gql.posts,
          scrolls: gql.scrolls,
          tookMs: Math.max(1, Date.now() - startedAt),
        };
      }
    }
  } catch {
    // Fall through cleanly to hidden WebView scanner if GraphQL fails.
  }

  if (!bridge.startFeedScan) {
    feedScanInFlight = false;
    return {
      ok: false,
      message: 'Could not load your Reels feed right now. Try again in a moment.',
    };
  }
  const startScan = bridge.startFeedScan;

  return new Promise<FeedScanResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: FeedScanResult) => {
      if (settled) return;
      settled = true;
      feedScanInFlight = false;
      window.__onAndroidFeedScanResult = undefined;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      finish({
        ok: false,
        message: 'The feed scan took too long. Check your connection and try again.',
      });
    }, timeoutMs);

    window.__onAndroidFeedScanResult = (payloadJson: string) => {
      let data: any = null;
      try {
        data = JSON.parse(payloadJson);
      } catch {
        finish({ ok: false, message: 'Instagram sent back an unreadable feed response.' });
        return;
      }

      const status = String(data?.status || '');
      if (status === 'ok') {
        const posts = sanitizePosts(data.items);
        if (posts.length === 0) {
          finish({
            ok: false,
            message:
              'Instagram loaded, but no posts could be read. It usually means the feed showed a sign-in or an empty page.',
            loginRequired: true,
          });
          return;
        }
        finish({
          ok: true,
          posts,
          scrolls: Number(data.scrolls || 0),
          tookMs: Number(data.tookMs || 0),
        });
        return;
      }

      if (status === 'login_required') {
        finish({
          ok: false,
          loginRequired: true,
          message: 'Instagram asked for a login before it would show your feed.',
        });
        return;
      }

      if (status === 'cancelled') {
        finish({ ok: false, message: 'Feed scan cancelled.' });
        return;
      }

      finish({
        ok: false,
        message: String(data?.message || 'Instagram did not let the feed load. Try again in a minute.'),
      });
    };

    try {
      startScan.call(bridge);
    } catch (err: any) {
      finish({ ok: false, message: err?.message || 'Could not open the feed scanner.' });
    }
  });
}
