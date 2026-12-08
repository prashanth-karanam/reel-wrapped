import { androidFetchDirectJson } from './androidBridge';
import type { CommentCheckRecord, CommentSample } from '../types/reel';

interface NativeBatch {
  fetchInstagramApiBatch?: (requestsJson: string, cookieHeader: string) => string;
}

const MAX_POSTS = 8;
const MAX_COMMENTS = 60;

export function isCommentCheckAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).AndroidReelWrapped?.fetchInstagramApiBatch);
}

export type CommentScanResult =
  | { ok: true; record: CommentCheckRecord }
  | { ok: false; message: string; loginRequired?: boolean };

function toNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function collectComments(payload: any, viewerUsername: string) {
  const raw = Array.isArray(payload?.comments) ? payload.comments : [];
  const out: Array<CommentSample & { own: boolean }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const author = String(item.user?.username || '').trim();
    const text = String(item.text || '').replace(/\s+/g, ' ').trim();
    if (!author || !text) continue;
    out.push({
      author,
      text: text.slice(0, 160),
      likes: toNumber(item.comment_like_count),
      own: author.toLowerCase() === viewerUsername.toLowerCase(),
    });
  }
  return out;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Runs several authenticated GET requests through one native parallel batch. */
function batchGet(paths: string[], cookieHeader: string): any[] {
  const bridge = (window as any).AndroidReelWrapped as NativeBatch | undefined;
  if (!bridge?.fetchInstagramApiBatch) return paths.map(() => null);
  try {
    const raw = JSON.parse(bridge.fetchInstagramApiBatch(JSON.stringify(paths), cookieHeader));
    const results: any[] = Array.isArray(raw?.results) ? raw.results : [];
    return paths.map((_, index) => {
      const entry = results[index];
      if (!entry?.body) return null;
      try {
        return { status: Number(entry.status || 0), json: JSON.parse(entry.body) };
      } catch {
        return null;
      }
    });
  } catch {
    return paths.map(() => null);
  }
}

/**
 * Reads the signed-in user's recent posts, then the comment sections on them, and
 * reports which comments (theirs and everyone else's) collected the most likes.
 * Instagram has no "all likes on my comments" endpoint, so this covers only the
 * posts the app is allowed to open — the card says so.
 */
interface ViewerPosts {
  username: string;
  pk: string;
  posts: Array<{ code: string; author: string; commentCount: number; likeCount: number; id: string }>;
  status: number;
}

function dsUserIdFromCookies(cookieHeader: string): string {
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() !== 'ds_user_id') continue;
    const value = part.slice(idx + 1).trim();
    if (/^\d+$/.test(value)) return value;
  }
  return '';
}

/**
 * The signed-in viewer's own recent posts.
 *
 * web_profile_info is the endpoint the browser client uses (the app-only
 * `current_user` and `feed/user` routes answer 400/403 to these headers). Its
 * timeline edges already carry the media id, shortcode, like and comment counts,
 * so no extra per-post request is needed.
 */
function loadViewerPosts(cookieHeader: string, fallbackUsername?: string): ViewerPosts | null {
  let username = '';
  try {
    username = String(
      (window as any).AndroidReelWrapped?.getInstagramViewer?.(cookieHeader) || ''
    ).trim();
  } catch {
    username = '';
  }
  if (!username && fallbackUsername) {
    username = String(fallbackUsername).replace(/^@/, '').trim();
  }

  let status = 0;
  if (username) {
    const profile = androidFetchDirectJson(
      `api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
      cookieHeader
    );
    status = profile.status;
    const user = profile.json?.data?.user || null;
    if (user) {
      const edges: any[] = Array.isArray(user.edge_owner_to_timeline_media?.edges)
        ? user.edge_owner_to_timeline_media.edges
        : [];
      const posts = edges
        .map((edge) => edge?.node)
        .filter(Boolean)
        .map((node: any) => ({
          id: String(node.id || ''),
          code: String(node.shortcode || ''),
          author: String(user.username || username),
          commentCount: toNumber(node.edge_media_to_comment?.count),
          likeCount: toNumber(node.edge_liked_by?.count ?? node.edge_media_preview_like?.count),
        }))
        .filter((post) => post.id);
      return {
        username: String(user.username || username),
        pk: String(user.id || dsUserIdFromCookies(cookieHeader) || ''),
        posts,
        status,
      };
    }
  }

  const pk = dsUserIdFromCookies(cookieHeader);
  if (!pk) return null;
  const feed = androidFetchDirectJson(`api/v1/feed/user/${pk}/?count=12`, cookieHeader);
  status = feed.status || status;
  const items: any[] = Array.isArray(feed.json?.items) ? feed.json.items : [];
  const posts = items
    .map((item) => ({
      id: String(item.pk || item.id || ''),
      code: String(item.code || ''),
      author: String(item.user?.username || username || 'you'),
      commentCount: toNumber(item.comment_count),
      likeCount: toNumber(item.like_count),
    }))
    .filter((post) => post.id);
  if (!posts.length) {
    return { username: username || 'you', pk, posts: [], status };
  }
  return { username: username || 'you', pk, posts, status };
}

export function androidScanComments(
  cookieHeader: string,
  fallbackUsername?: string
): CommentScanResult {
  if (!cookieHeader) {
    return { ok: false, loginRequired: true, message: 'Sign in to Instagram to read your comments.' };
  }

  const viewer = loadViewerPosts(cookieHeader, fallbackUsername);
  if (!viewer) {
    return {
      ok: false,
      loginRequired: false,
      message: 'Could not find your Instagram username to load post comments.',
    };
  }

  const { username, posts } = viewer;
  if (posts.length === 0) {
    const authRejected = viewer.status === 401 || viewer.status === 403;
    return {
      ok: false,
      loginRequired: authRejected,
      message: authRejected
        ? 'Instagram rejected the profile check (session expired). Sign in again to read comments.'
        : 'No posts were found on your profile, so there are no post comment sections to open.',
    };
  }

  // Posts whose comment count is known to be zero are skipped; when the profile
  // payload has no counts at all, the newest few are opened anyway.
  const withComments = posts.filter((post) => post.commentCount > 0).slice(0, MAX_POSTS);
  const targets = withComments.length ? withComments : posts.slice(0, 3);
  const paths = targets.map(
    (post) => `api/v1/media/${post.id}/comments/?can_support_threading=true&permalink_enabled=false`
  );
  const responses = batchGet(paths, cookieHeader);

  const comments: Array<CommentSample & { own: boolean; postCode: string }> = [];
  responses.forEach((res, index) => {
    if (!res?.json) return;
    const postCode = targets[index]?.code || '';
    for (const comment of collectComments(res.json, username)) {
      comments.push({ ...comment, postCode });
      if (comments.length >= MAX_COMMENTS) break;
    }
  });

  if (comments.length === 0) {
    return {
      ok: false,
      message:
        'No comments could be read. Instagram usually hides them when the session is stale or the posts have comments turned off.',
    };
  }

  const own = comments.filter((comment) => comment.own).sort((a, b) => b.likes - a.likes);
  const topComments = [...comments].sort((a, b) => b.likes - a.likes).slice(0, 5);
  const allLikeCounts = comments.map((comment) => comment.likes);

  const record: CommentCheckRecord = {
    scannedAt: Date.now(),
    viewer: username,
    postsRead: posts.length,
    commentSectionsRead: targets.length,
    commentsRead: comments.length,
    ownComments: own.length,
    ownCommentLikes: own.reduce((sum, comment) => sum + comment.likes, 0),
    ownTopComment: own[0] ? { author: own[0].author, text: own[0].text, likes: own[0].likes } : null,
    topComments: topComments.map(({ author, text, likes }) => ({ author, text, likes })),
    medianCommentLikes: median(allLikeCounts),
    posts: targets.map((post) => ({
      code: post.code,
      author: post.author,
      commentCount: post.commentCount,
      likeCount: post.likeCount,
    })),
  };

  return { ok: true, record };
}
