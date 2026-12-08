import { androidFetchDirectJson } from './androidBridge';
import { callApiBatchAsync, callGraphQLAsync } from './androidGraphql';
import type { CommentCheckRecord, CommentSample } from '../types/reel';

const PROFILE_POSTS_OPERATION = 'PolarisProfilePostsQuery';
const PROFILE_POSTS_DOC_ID = '28799618243050172';
const POST_ROOT_OPERATION = 'PolarisPostRootQuery';
const POST_ROOT_DOC_ID = '29317772057850588';

const MAX_POSTS = 14;
const MAX_COMMENTS = 60;

export function isCommentCheckAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const b = (window as any).AndroidReelWrapped;
  return Boolean(
    b?.startCommentsActivityScan ||
      b?.fetchInstagramGraphQLAsync ||
      b?.fetchInstagramApiBatchAsync ||
      b?.fetchInstagramApiBatch
  );
}

interface ActivityCommentItem {
  commentId: string;
  mediaId: string;
  shortcode: string;
  text: string;
  likes: number;
  postAuthor: string;
}

interface ActivityCommentsScanPayload {
  status: 'ok' | 'login_required' | 'error';
  items?: ActivityCommentItem[];
  empty?: boolean;
  message?: string;
}

function androidFetchActivityComments(
  timeoutMs = 42_000
): Promise<ActivityCommentsScanPayload> {
  const b = (window as any).AndroidReelWrapped;
  if (!b?.startCommentsActivityScan) {
    return Promise.resolve({ status: 'error', message: 'Activity comments scanner unavailable.' });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: ActivityCommentsScanPayload) => {
      if (settled) return;
      settled = true;
      (window as any).__onAndroidCommentsScanResult = undefined;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => {
      finish({ status: 'error', message: 'Your Activity comments check timed out.' });
    }, timeoutMs);
    (window as any).__onAndroidCommentsScanResult = (payloadJson: string) => {
      try {
        const parsed = JSON.parse(String(payloadJson || '{}'));
        finish(parsed);
      } catch {
        finish({ status: 'error', message: 'Could not read Activity comments response.' });
      }
    };
    try {
      b.startCommentsActivityScan();
    } catch {
      finish({ status: 'error', message: 'Could not start Activity comments scanner.' });
    }
  });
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

interface ViewerPostEntry {
  code: string;
  author: string;
  commentCount: number;
  likeCount: number;
  id: string;
  previewComments?: Array<CommentSample & { own: boolean }>;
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
  posts: ViewerPostEntry[];
  status: number;
  authRejected: boolean;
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

function collectPreviewComments(node: any, viewerUsername: string): Array<CommentSample & { own: boolean }> {
  const list = Array.isArray(node?.preview_comments)
    ? node.preview_comments
    : Array.isArray(node?.comments)
      ? node.comments
      : [];
  return collectComments({ comments: list }, viewerUsername);
}

/**
 * Loads the signed-in viewer's own recent posts primarily through GraphQL
 * (`PolarisProfilePostsQuery`), which works reliably without triggering REST 429 limits.
 */
async function loadViewerPostsAsync(
  cookieHeader: string,
  fallbackUsername?: string
): Promise<ViewerPosts | null> {
  let username = '';
  try {
    username = String(
      (window as any).AndroidReelWrapped?.getInstagramViewer?.(cookieHeader) || ''
    ).trim();
  } catch {
    username = '';
  }
  if (!username && fallbackUsername) {
    const cleaned = String(fallbackUsername).replace(/^@/, '').trim();
    if (/^[A-Za-z0-9._]{2,30}$/.test(cleaned)) username = cleaned;
  }

  let status = 0;
  if (username) {
    try {
      const gql = await callGraphQLAsync(
        PROFILE_POSTS_OPERATION,
        PROFILE_POSTS_DOC_ID,
        {
          data: {
            count: 12,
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
        cookieHeader
      );
      status = gql.status || status;
      const conn = gql.json?.data?.xdt_api__v1__feed__user_timeline_graphql_connection;
      if (conn && Array.isArray(conn.edges)) {
        const posts: ViewerPostEntry[] = conn.edges
          .map((edge: any) => edge?.node)
          .filter(Boolean)
          .map((node: any) => ({
            id: String(node.pk || node.id || '').split('_')[0],
            code: String(node.code || ''),
            author: String(node.user?.username || username),
            commentCount: toNumber(node.comment_count),
            likeCount: toNumber(node.like_count),
            previewComments: collectPreviewComments(node, username),
          }))
          .filter((p: ViewerPostEntry) => p.id || p.code);
        return {
          username: String(conn.edges[0]?.node?.user?.username || username),
          pk: String(conn.edges[0]?.node?.user?.pk || dsUserIdFromCookies(cookieHeader) || ''),
          posts,
          status: 200,
          authRejected: false,
        };
      }
    } catch {
      // fall through to REST fallback below
    }

    const profile = androidFetchDirectJson(
      `api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
      cookieHeader
    );
    status = profile.status || status;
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
        authRejected: false,
      };
    }
  }

  const pk = dsUserIdFromCookies(cookieHeader);
  if (!pk && !username) return null;
  const authRejected =
    status === 401 ||
    (status === 403 && Boolean(cookieHeader && !cookieHeader.includes('sessionid=')));
  return { username: username || 'you', pk, posts: [], status, authRejected };
}

function resolveViewerUsername(cookieHeader: string, fallbackUsername?: string): string {
  try {
    const bridgeName = String(
      (window as any).AndroidReelWrapped?.getInstagramViewer?.(cookieHeader) || ''
    ).trim();
    if (bridgeName) return bridgeName;
  } catch {
    // ignore bridge lookup failures
  }
  if (fallbackUsername) {
    const cleaned = String(fallbackUsername).replace(/^@/, '').trim();
    if (/^[A-Za-z0-9._]{2,30}$/.test(cleaned)) return cleaned;
  }
  return 'you';
}

function normalizeCommentText(text: string, viewerUsername: string): string {
  let out = String(text || '').replace(/\s+/g, ' ').trim();
  if (viewerUsername && viewerUsername !== 'you') {
    const esc = viewerUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`^@?${esc}\\s+`, 'i'), '').trim();
  }
  return out;
}

async function scanWrittenCommentsActivity(
  cookieHeader: string,
  username: string
): Promise<CommentScanResult | null> {
  const b = (window as any).AndroidReelWrapped;
  if (!b?.startCommentsActivityScan) return null;

  const activity = await androidFetchActivityComments();
  if (activity.status === 'login_required') {
    return {
      ok: false,
      loginRequired: true,
      message: 'Sign in to Instagram again to read comments you wrote.',
    };
  }

  const rawItems: ActivityCommentItem[] = Array.isArray(activity.items) ? activity.items : [];
  if (rawItems.length === 0) {
    if (activity.empty) {
      return {
        ok: false,
        loginRequired: false,
        message: 'No comments you left were found in Your Activity yet.',
      };
    }
    return null;
  }

  const items = rawItems
    .slice(0, MAX_COMMENTS)
    .map((it) => ({
      commentId: String(it.commentId || ''),
      mediaId: String(it.mediaId || '').split('_')[0],
      shortcode: String(it.shortcode || ''),
      text: normalizeCommentText(String(it.text || ''), username),
      likes: toNumber(it.likes),
      postAuthor: String(it.postAuthor || ''),
    }))
    .filter((it) => it.text.length > 0);

  if (items.length === 0) return null;

  // Resolve mediaId from shortcode when activity rows linked via /reel/ or /p/.
  const postMetaByKey = new Map<
    string,
    { id: string; code: string; author: string; commentCount: number; likeCount: number }
  >();
  const shortcodesToResolve = Array.from(
    new Set(items.filter((it) => !it.mediaId && it.shortcode).map((it) => it.shortcode))
  ).slice(0, MAX_POSTS);

  for (const sc of shortcodesToResolve) {
    try {
      const postRoot = await callGraphQLAsync(
        POST_ROOT_OPERATION,
        POST_ROOT_DOC_ID,
        {
          shortcode: sc,
          __relay_internal__pv__PolarisDSA16EntrypointEnabledrelayprovider: false,
          __relay_internal__pv__PolarisAdDebugToolEnabledrelayprovider: false,
          __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: true,
          __relay_internal__pv__PolarisProductTagIndicatorEnabledrelayprovider: true,
          __relay_internal__pv__PolarisThreadsStyleCommentsEnabledrelayprovider: false,
          __relay_internal__pv__PolarisMultiCaptionCarouselEnabledrelayprovider: true,
        },
        cookieHeader
      );
      const media = postRoot.json?.data?.xdt_api__v1__media__shortcode__web_info?.items?.[0];
      if (media) {
        const pk = String(media.pk || media.id || '').split('_')[0];
        postMetaByKey.set(sc, {
          id: pk,
          code: String(media.code || sc),
          author: String(media.user?.username || ''),
          commentCount: toNumber(media.comment_count),
          likeCount: toNumber(media.like_count),
        });
        for (const it of items) {
          if (it.shortcode === sc && pk) it.mediaId = pk;
          if (it.shortcode === sc && !it.postAuthor && media.user?.username) {
            it.postAuthor = String(media.user.username);
          }
        }
      }
    } catch {
      // keep activity entry even if post metadata lookup fails
    }
  }

  for (const it of items) {
    if (it.mediaId && !postMetaByKey.has(it.mediaId)) {
      postMetaByKey.set(it.mediaId, {
        id: it.mediaId,
        code: it.shortcode || '',
        author: it.postAuthor || '',
        commentCount: 0,
        likeCount: 0,
      });
    }
  }

  // Batch fetch comment sections on targeted posts/reels to look up exact comment_like_count.
  const uniqueMediaIds = Array.from(
    new Set(items.map((it) => it.mediaId).filter((id) => /^\d+$/.test(id)))
  ).slice(0, MAX_POSTS);

  if (uniqueMediaIds.length > 0) {
    const paths = uniqueMediaIds.map(
      (id) => `api/v1/media/${id}/comments/?can_support_threading=true&permalink_enabled=false`
    );
    const resList = await callApiBatchAsync(paths, cookieHeader);
    const matchedByMedia = new Map<string, any[]>();
    const nextPages: Array<{ mediaId: string; path: string }> = [];

    for (let i = 0; i < uniqueMediaIds.length; i++) {
      const mid = uniqueMediaIds[i];
      const json = resList[i]?.json;
      const rawComments: any[] = Array.isArray(json?.comments) ? json.comments : [];
      matchedByMedia.set(mid, rawComments);
      const hasOwnAlready = rawComments.some(
        (c) => String(c?.user?.username || '').toLowerCase() === username.toLowerCase()
      );
      const nextCursor = String(json?.next_min_id || '');
      if (!hasOwnAlready && nextCursor) {
        nextPages.push({
          mediaId: mid,
          path: `api/v1/media/${mid}/comments/?can_support_threading=true&permalink_enabled=false&min_id=${encodeURIComponent(nextCursor)}`,
        });
      }
    }

    if (nextPages.length > 0) {
      const p2 = await callApiBatchAsync(
        nextPages.map((p) => p.path),
        cookieHeader
      );
      for (let i = 0; i < nextPages.length; i++) {
        const extra: any[] = Array.isArray(p2[i]?.json?.comments) ? p2[i]!.json.comments : [];
        if (extra.length > 0) {
          const prev = matchedByMedia.get(nextPages[i].mediaId) || [];
          matchedByMedia.set(nextPages[i].mediaId, [...prev, ...extra]);
        }
      }
    }

    for (const it of items) {
      if (!it.mediaId) continue;
      const list = matchedByMedia.get(it.mediaId) || [];
      const needle = it.text.toLowerCase();
      const match =
        list.find((c) => it.commentId && String(c?.pk || '') === it.commentId) ||
        list.find(
          (c) =>
            String(c?.user?.username || '').toLowerCase() === username.toLowerCase() &&
            String(c?.text || '').replace(/\s+/g, ' ').trim().toLowerCase() === needle
        ) ||
        list.find(
          (c) =>
            String(c?.user?.username || '').toLowerCase() === username.toLowerCase() &&
            String(c?.text || '').toLowerCase().includes(needle.slice(0, 24))
        ) ||
        list.find((c) => String(c?.user?.username || '').toLowerCase() === username.toLowerCase());
      if (match) {
        const exactLikes = toNumber(match.comment_like_count);
        if (exactLikes > it.likes) it.likes = exactLikes;
        if (!it.text && match.text) it.text = String(match.text);
      }
    }
  }

  const deduped: Array<CommentSample & { own: boolean }> = [];
  const seen = new Set<string>();
  for (const it of items) {
    const key = `${it.mediaId || it.shortcode}|${it.text.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      author: username,
      text: it.text.slice(0, 160),
      likes: it.likes,
      own: true,
    });
  }

  const sortedOwn = [...deduped].sort((a, b) => b.likes - a.likes);
  const postsList = Array.from(postMetaByKey.values()).slice(0, MAX_POSTS);
  const likeCounts = sortedOwn.map((c) => c.likes);

  return {
    ok: true,
    record: {
      scannedAt: Date.now(),
      viewer: username,
      mode: 'activity',
      postsRead: Math.max(postsList.length, uniqueMediaIds.length, 1),
      commentSectionsRead: Math.max(uniqueMediaIds.length, postsList.length, 1),
      commentsRead: sortedOwn.length,
      ownComments: sortedOwn.length,
      ownCommentLikes: sortedOwn.reduce((sum, c) => sum + c.likes, 0),
      ownTopComment: sortedOwn[0]
        ? { author: sortedOwn[0].author, text: sortedOwn[0].text, likes: sortedOwn[0].likes }
        : null,
      topComments: sortedOwn.slice(0, 8).map(({ author, text, likes }) => ({ author, text, likes })),
      medianCommentLikes: median(likeCounts),
      posts: postsList,
    },
  };
}

export async function androidScanComments(
  cookieHeader: string,
  fallbackUsername?: string
): Promise<CommentScanResult> {
  if (!cookieHeader || !cookieHeader.includes('sessionid=')) {
    return { ok: false, loginRequired: true, message: 'Sign in to Instagram to read your comments.' };
  }

  const resolvedUsername = resolveViewerUsername(cookieHeader, fallbackUsername);
  const activityRes = await scanWrittenCommentsActivity(cookieHeader, resolvedUsername);
  if (activityRes) return activityRes;

  const viewer = await loadViewerPostsAsync(cookieHeader, fallbackUsername);
  if (!viewer) {
    return {
      ok: false,
      loginRequired: false,
      message: 'Could not find your Instagram username to load post comments.',
    };
  }

  const { username, posts } = viewer;
  if (posts.length === 0) {
    return {
      ok: false,
      loginRequired: viewer.authRejected,
      message: viewer.authRejected
        ? 'Your Instagram session expired. Sign in again to read comments.'
        : 'No public posts were found on your profile, so there are no post comment sections to open.',
    };
  }

  const withComments = posts.filter((post) => post.commentCount > 0).slice(0, MAX_POSTS);
  const targets = withComments.length ? withComments : posts.slice(0, 3);
  const paths = targets
    .filter((post) => post.id)
    .map(
      (post) =>
        `api/v1/media/${post.id}/comments/?can_support_threading=true&permalink_enabled=false`
    );
  const responses = paths.length > 0 ? await callApiBatchAsync(paths, cookieHeader) : [];

  const comments: Array<CommentSample & { own: boolean; postCode: string }> = [];
  const seenCommentKeys = new Set<string>();
  const pushComment = (comment: CommentSample & { own: boolean }, postCode: string) => {
    const key = `${postCode}|${comment.author}|${comment.text}`;
    if (seenCommentKeys.has(key)) return;
    seenCommentKeys.add(key);
    comments.push({ ...comment, postCode });
  };

  for (let i = 0; i < responses.length; i++) {
    const res = responses[i];
    const target = targets[i];
    if (!target || !res?.json) continue;
    for (const comment of collectComments(res.json, username)) {
      pushComment(comment, target.code || '');
      if (comments.length >= MAX_COMMENTS) break;
    }
    if (comments.length >= MAX_COMMENTS) break;
  }

  // Fallback to GraphQL PolarisPostRootQuery preview_comments or pre-loaded
  // preview_comments if REST comment list returned nothing.
  for (const target of targets) {
    if (comments.length >= MAX_COMMENTS) break;
    for (const pc of target.previewComments || []) {
      pushComment(pc, target.code || '');
    }
    if (target.code && target.commentCount > 0 && comments.length === 0) {
      const postRoot = await callGraphQLAsync(
        POST_ROOT_OPERATION,
        POST_ROOT_DOC_ID,
        {
          shortcode: target.code,
          __relay_internal__pv__PolarisDSA16EntrypointEnabledrelayprovider: false,
          __relay_internal__pv__PolarisAdDebugToolEnabledrelayprovider: false,
          __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: true,
          __relay_internal__pv__PolarisProductTagIndicatorEnabledrelayprovider: true,
          __relay_internal__pv__PolarisThreadsStyleCommentsEnabledrelayprovider: false,
          __relay_internal__pv__PolarisMultiCaptionCarouselEnabledrelayprovider: true,
        },
        cookieHeader
      );
      const item = postRoot.json?.data?.xdt_api__v1__media__shortcode__web_info?.items?.[0];
      if (item) {
        for (const pc of collectPreviewComments(item, username)) {
          pushComment(pc, target.code);
        }
      }
    }
  }

  if (comments.length === 0) {
    return {
      ok: false,
      loginRequired: false,
      message: 'No visible comments were found under your recent posts (or comments are turned off).',
    };
  }

  const own = comments.filter((comment) => comment.own).sort((a, b) => b.likes - a.likes);
  const topComments = [...comments].sort((a, b) => b.likes - a.likes).slice(0, 5);
  const allLikeCounts = comments.map((comment) => comment.likes);

  const record: CommentCheckRecord = {
    scannedAt: Date.now(),
    viewer: username,
    mode: 'posts',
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
