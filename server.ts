import express from 'express';
import dotenv from 'dotenv';
import fs from 'node:fs';
import os from 'node:os';
import path from 'path';
import https from 'https';
import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  classifyArchetype,
  computeNightScore,
  computeRatio,
  computeResponseReflex,
  computeStreakStats,
  formatNum,
  type TurnTimestamp,
} from './src/lib/telemetry';
import { extractReelShortcode } from './src/lib/mojibake';
import {
  buildGeminiPrompt,
  generateLocalAiRoast,
  type AiAnalysisStyle,
} from './src/lib/aiRoast';
import {
  encryptInstagramPassword,
  formatCookieHeader,
  mergeCookieJar,
  parseInstagramLoginMeta,
  sanitizeInstagramChallengePath,
  toInstagramChallengeApiPath,
} from './src/lib/igCrypto';
import {
  cdpSendCommand,
  classifyInstagramPageUrl,
  extractInstagramCookiesFromCdp,
  fetchCdpTargets,
  fetchCdpVersion,
  findInstalledChromiumBrowser,
  getFreeLoopbackPort,
  isLoopbackIp,
  removeProfileDirSafe,
} from './src/lib/browserAuth';
import type { FriendDossier, GhostMessage } from './src/types/reel';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '10mb' }));

const IG_WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const IG_ANDROID_UA =
  'Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; Google/google; Pixel 7; panther; gs201; en_US; 571888687)';
const IG_WEB_APP_ID = '936619743392459';

function buildIgWebHeaders(
  csrfToken: string,
  cookieHeader: string,
  referer: string,
  rolloutHash?: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    'User-Agent': IG_WEB_UA,
    Accept: '*/*',
    'X-IG-App-ID': IG_WEB_APP_ID,
    'X-ASBD-ID': '129477',
    'X-Requested-With': 'XMLHttpRequest',
    ...(csrfToken ? { 'X-CSRFToken': csrfToken } : {}),
    ...(rolloutHash ? { 'X-Instagram-AJAX': rolloutHash } : {}),
    Origin: 'https://www.instagram.com',
    Referer: referer,
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
    ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    ...extra,
  };
}

const ALLOWED_MEDIA_HOST_SUFFIXES = ['cdninstagram.com', 'fbcdn.net', 'instagram.com'];

function isAllowedMediaHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ALLOWED_MEDIA_HOST_SUFFIXES.some(
    (suffix) => lower === suffix || lower.endsWith(`.${suffix}`)
  );
}

function parseSessionCookieInput(rawInput: string): {
  sessionid: string;
  dsUserId: string;
  csrftoken: string;
  cookieHeader: string;
} {
  const trimmed = String(rawInput || '').trim();
  const extraCookies = new Map<string, string>();
  let sessionid = '';
  let dsUserId = '';
  let csrftoken = '';

  if (trimmed.includes('sessionid=')) {
    for (const part of trimmed.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (!k || !v || /[\r\n]/.test(k) || /[\r\n]/.test(v)) continue;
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
        extraCookies.set(k, v);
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
    if (/^\d+$/.test(firstPart)) {
      dsUserId = firstPart;
    }
  }

  const parts = [`sessionid=${encodeURIComponent(sessionid)}`];
  if (dsUserId) parts.push(`ds_user_id=${dsUserId}`);
  if (csrftoken) parts.push(`csrftoken=${csrftoken}`);
  for (const [k, v] of extraCookies.entries()) {
    parts.push(`${k}=${v}`);
  }

  return {
    sessionid,
    dsUserId,
    csrftoken,
    cookieHeader: parts.join('; '),
  };
}

function parseCookieHeaderToMap(cookieStr: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieStr) return map;
  for (const part of cookieStr.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    map[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return map;
}

function rawHttpsRequest(
  urlStr: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  body?: string,
  redirectCount: number = 0
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    if (redirectCount > 4) {
      return reject(new Error('Too many redirects from Instagram'));
    }
    const u = new URL(urlStr);
    const reqHeaders: Record<string, string | number> = {
      'Accept-Language': 'en-US,en;q=0.9',
      Connection: 'close',
      ...headers,
    };
    if (body !== undefined && method === 'POST') {
      reqHeaders['Content-Length'] = Buffer.byteLength(body, 'utf8');
    }

    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => {
          const status = res.statusCode || 500;
          const location = res.headers.location;

          // Follow 3xx redirects automatically up to limit
          if (status >= 300 && status < 400 && location) {
            const nextUrl = new URL(location, urlStr).toString();
            let nextCookieHeader = headers.Cookie || '';
            const newCookies = res.headers['set-cookie'];
            if (newCookies) {
              const prevJar = parseCookieHeaderToMap(nextCookieHeader);
              const merged = mergeCookieJar(prevJar, newCookies);
              nextCookieHeader = formatCookieHeader(merged);
            }
            const nextHeaders: Record<string, string> = {
              ...headers,
              Referer: urlStr,
              ...(nextCookieHeader ? { Cookie: nextCookieHeader } : {}),
            };
            const isSameDomain = new URL(nextUrl).hostname.endsWith('instagram.com');
            const shouldPreservePost =
              method === 'POST' &&
              body !== undefined &&
              (status === 307 || status === 308 || isSameDomain);
            const nextMethod = shouldPreservePost ? 'POST' : 'GET';
            const nextBody = shouldPreservePost ? body : undefined;

            rawHttpsRequest(nextUrl, nextMethod, nextHeaders, nextBody, redirectCount + 1)
              .then(resolve)
              .catch(reject);
            return;
          }

          resolve({
            status,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.setTimeout(15000, () => req.destroy(new Error('Instagram request timed out')));
    req.on('error', reject);
    if (body !== undefined && method === 'POST') {
      req.write(body, 'utf8');
    }
    req.end();
  });
}

interface PendingLoginSession {
  kind: '2fa' | 'challenge';
  username: string;
  cookieJar: Record<string, string>;
  csrfToken: string;
  rolloutHash?: string;
  twoFactorIdentifier?: string;
  verificationMethod?: string;
  trustedNotificationNonce?: string;
  deviceId?: string;
  challengePath?: string;
  createdAt: number;
}

const pendingLogins = new Map<string, PendingLoginSession>();

function prunePendingLogins(): void {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [token, entry] of pendingLogins.entries()) {
    if (entry.createdAt < cutoff) {
      pendingLogins.delete(token);
    }
  }
  while (pendingLogins.size > 200) {
    const oldest = pendingLogins.keys().next().value;
    if (!oldest) break;
    pendingLogins.delete(oldest);
  }
}

function createLoginToken(session: Omit<PendingLoginSession, 'createdAt'>): string {
  prunePendingLogins();
  const token = crypto.randomBytes(24).toString('hex');
  pendingLogins.set(token, { ...session, createdAt: Date.now() });
  return token;
}

async function fetchInstagramLoginBootstrap(): Promise<{
  cookieJar: Record<string, string>;
  csrfToken: string;
  keyId: number;
  publicKeyHex: string;
  version: string;
  rolloutHash?: string;
}> {
  let cookieJar: Record<string, string> = {};
  const res = await rawHttpsRequest('https://www.instagram.com/accounts/login/', 'GET', {
    'User-Agent': IG_WEB_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    Referer: 'https://www.instagram.com/',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Dest': 'document',
  });

  cookieJar = mergeCookieJar(cookieJar, res.headers['set-cookie']);
  const meta = parseInstagramLoginMeta(res.headers, res.body);

  if (meta?.datr && !cookieJar.datr) cookieJar.datr = meta.datr;
  if (meta?.mid && !cookieJar.mid) cookieJar.mid = meta.mid;
  if (meta?.csrfToken && !cookieJar.csrftoken) cookieJar.csrftoken = meta.csrfToken;

  if (!meta) {
    throw new Error('Could not retrieve Instagram login encryption keys. Try connecting with a sessionid cookie instead.');
  }

  const csrfToken = cookieJar.csrftoken || meta.csrfToken || '';
  if (!csrfToken) {
    throw new Error('Could not initialize an Instagram CSRF session. Try again or use a sessionid cookie.');
  }
  cookieJar.csrftoken = csrfToken;

  return {
    cookieJar,
    csrfToken,
    keyId: meta.keyId,
    publicKeyHex: meta.publicKeyHex,
    version: meta.version,
    rolloutHash: meta.rolloutHash,
  };
}

function extractDirectItemData(item: any) {
  const xmaRaw = Array.isArray(item.xma_media_share)
    ? item.xma_media_share[0]
    : item.xma_media_share;
  const clipMedia =
    item.clip?.clip || item.clip || item.media_share || item.felix_share?.video || xmaRaw || null;
  const itemType = String(item.item_type || '');
  const isReel =
    itemType === 'clip' ||
    itemType === 'media_share' ||
    itemType === 'felix_share' ||
    itemType === 'xma_reel_share' ||
    itemType === 'xma_media_share' ||
    itemType === 'xma_clip' ||
    Boolean(clipMedia);

  if (!isReel) {
    return { isReel: false as const };
  }

  const userObj = clipMedia?.user || clipMedia?.owner || {};
  const ownerHandle = String(userObj.username || xmaRaw?.header_title_text || '').replace(/^@/, '');
  const captionText = String(
    clipMedia?.caption?.text ||
      xmaRaw?.caption_body_text ||
      xmaRaw?.subtitle_text ||
      item.text ||
      ''
  ).trim();
  const shortcode = String(
    clipMedia?.code ||
      clipMedia?.shortcode ||
      extractReelShortcode(String(xmaRaw?.target_url || '')) ||
      ''
  );
  const reelUrl = shortcode
    ? `https://www.instagram.com/reel/${shortcode}/`
    : String(xmaRaw?.target_url || '');
  const rawVideoUrl = String(
    clipMedia?.video_versions?.[0]?.url ||
      item.visual_media?.media?.video_versions?.[0]?.url ||
      ''
  );
  const videoUrl = rawVideoUrl ? `/api/ig/media-proxy?url=${encodeURIComponent(rawVideoUrl)}` : undefined;
  const likeCount = Number(clipMedia?.like_count ?? xmaRaw?.preview_media?.like_count ?? 0);
  const commentCount = Number(clipMedia?.comment_count ?? xmaRaw?.preview_media?.comment_count ?? 0);

  return {
    isReel: true as const,
    ownerHandle,
    captionText,
    shortcode,
    reelUrl,
    videoUrl,
    likeCount: Number.isFinite(likeCount) && likeCount > 0 ? likeCount : 0,
    commentCount: Number.isFinite(commentCount) && commentCount > 0 ? commentCount : 0,
  };
}

function parseTimestampMs(rawTs: unknown): number {
  const n = Number(rawTs || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1e14) return Math.floor(n / 1000);
  if (n > 1e11) return Math.floor(n);
  return Math.floor(n * 1000);
}

async function fetchDirectApiJson(
  apiPathAndQuery: string,
  parsedAuth: ReturnType<typeof parseSessionCookieInput>,
  rolloutHash?: string,
  userAgent?: string
): Promise<{ status: number; json: any | null }> {
  const attempts: Array<{ url: string; headers: Record<string, string> }> = [
    {
      url: `https://www.instagram.com/api/v1/${apiPathAndQuery}`,
      headers: buildIgWebHeaders(
        parsedAuth.csrftoken,
        parsedAuth.cookieHeader,
        'https://www.instagram.com/direct/inbox/',
        rolloutHash,
        userAgent ? { 'User-Agent': userAgent } : {}
      ),
    },
    {
      url: `https://i.instagram.com/api/v1/${apiPathAndQuery}`,
      headers: {
        'User-Agent': IG_ANDROID_UA,
        Accept: '*/*',
        'X-IG-App-ID': IG_WEB_APP_ID,
        'Sec-Fetch-Site': 'none',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        ...(parsedAuth.csrftoken ? { 'X-CSRFToken': parsedAuth.csrftoken } : {}),
        Cookie: parsedAuth.cookieHeader,
      },
    },
  ];

  let lastStatus = 500;
  let lastJson: any | null = null;

  for (const attempt of attempts) {
    const res = await rawHttpsRequest(attempt.url, 'GET', attempt.headers);
    lastStatus = res.status;
    let parsed: any = null;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      parsed = null;
    }
    lastJson = parsed;

    const isUaMismatch =
      parsed && String(parsed.message || '').toLowerCase().includes('useragent mismatch');
    const shouldRetryNextHost =
      res.status === 404 || parsed === null || isUaMismatch;

    if (!shouldRetryNextHost) {
      return { status: res.status, json: parsed };
    }
  }

  return { status: lastStatus, json: lastJson };
}

interface ScanInboxOptions {
  userAgent?: string;
  customFetcher?: (apiPathAndQuery: string) => Promise<{ status: number; json: any | null }>;
  onInboxVerified?: () => void;
}

async function scanInstagramInbox(
  parsedAuth: ReturnType<typeof parseSessionCookieInput>,
  maxPages: number,
  rolloutHash?: string,
  options: ScanInboxOptions = {}
): Promise<
  | { ok: true; username: string; friends: FriendDossier[] }
  | { ok: false; statusCode: number; message: string }
> {
  const fetchJson =
    options.customFetcher ||
    ((p: string) => fetchDirectApiJson(p, parsedAuth, rolloutHash, options.userAgent));

  const { status: inboxStatus, json: inboxJson } = await fetchJson(
    'direct_v2/inbox/?persistentBadging=true&folder=&limit=20&thread_message_limit=25'
  );

  if (!inboxJson) {
    return {
      ok: false,
      statusCode: inboxStatus >= 400 ? inboxStatus : 401,
      message:
        inboxStatus === 404
          ? 'Instagram returned 404 on direct_v2/inbox — your sessionid may be invalid/expired or blocked from this server IP.'
          : 'Instagram rejected the session (expired, challenged, or returned non-JSON HTML).',
    };
  }

  if (inboxStatus >= 400 || !inboxJson?.inbox) {
    const detail =
      inboxJson?.message ||
      inboxJson?.content?.status ||
      (inboxJson?.challenge ? 'challenge_required' : '') ||
      `HTTP ${inboxStatus}`;
    return {
      ok: false,
      statusCode: inboxStatus >= 400 ? inboxStatus : 401,
      message: `Instagram denied inbox access (${detail}). Refresh your session or approve any security prompt in the Instagram app.`,
    };
  }

  options.onInboxVerified?.();

  const viewerPk = String(inboxJson.viewer?.pk || parsedAuth.dsUserId || '');
  const viewerUsername = String(inboxJson.viewer?.username || 'instagram_user');
  const threads: any[] = Array.isArray(inboxJson.inbox?.threads) ? inboxJson.inbox.threads : [];

    const friends: FriendDossier[] = [];
    const threadLimit = Math.min(threads.length, 15);

    for (let idx = 0; idx < threadLimit; idx++) {
      const t = threads[idx];
      const threadId = String(t.thread_id || '');
      const users: any[] = Array.isArray(t.users) ? t.users : [];
      const isGroup = users.length > 1 || Boolean(t.is_group);
      const primaryUser = users[0] || {};
      const friendName = String(
        t.thread_title || primaryUser.full_name || primaryUser.username || `Thread ${idx + 1}`
      );
      const friendHandle = isGroup
        ? `${users.length + 1} members`
        : `@${primaryUser.username || friendName.toLowerCase().replace(/[^a-z0-9_]/g, '')}`;
      const avatar = primaryUser.profile_pic_url
        ? `/api/ig/media-proxy?url=${encodeURIComponent(primaryUser.profile_pic_url)}`
        : '';

      const seenItemIds = new Set<string>();
      const allItems: any[] = [];
      for (const item of t.items || []) {
        const iid = String(item.item_id || '');
        if (iid && seenItemIds.has(iid)) continue;
        if (iid) seenItemIds.add(iid);
        allItems.push(item);
      }

      let cursor = t.oldest_cursor || null;
      let hasOlder = Boolean(t.has_older && cursor);
      let page = 0;

      while (hasOlder && cursor && page < maxPages) {
        page++;
        try {
          const tRes = await fetchJson(
            `direct_v2/threads/${encodeURIComponent(threadId)}/?cursor=${encodeURIComponent(cursor)}&limit=40`
          );
          if (tRes.status !== 200 || !tRes.json) break;
          const pageThread = tRes.json?.thread;
          const pageItems: any[] = pageThread?.items || [];
          for (const item of pageItems) {
            const iid = String(item.item_id || '');
            if (iid && seenItemIds.has(iid)) continue;
            if (iid) seenItemIds.add(iid);
            allItems.push(item);
          }
          cursor = pageThread?.oldest_cursor || null;
          hasOlder = Boolean(pageThread?.has_older && cursor && pageItems.length > 0);
        } catch {
          break;
        }
      }

      let friendCount = 0;
      let youCount = 0;
      let totalLikes = 0;
      let totalComments = 0;
      const hourly = new Array<number>(24).fill(0);
      const daySet = new Set<number>();
      const reactionMap: Record<string, number> = {};
      const creatorMap: Record<string, number> = {};
      const hashtagMap: Record<string, number> = {};
      const turns: TurnTimestamp[] = [];
      const ghostMessages: GhostMessage[] = [];

      const sortedItems = [...allItems].sort(
        (a, b) => parseTimestampMs(b.timestamp) - parseTimestampMs(a.timestamp)
      );

      for (let i = 0; i < sortedItems.length; i++) {
        const item = sortedItems[i];
        const senderId = String(item.user_id || '');
        const isMe = Boolean(viewerPk && senderId === viewerPk);
        const tsMs = parseTimestampMs(item.timestamp);
        const dt = tsMs > 0 ? new Date(tsMs) : new Date();
        const timeStr = dt.toTimeString().slice(0, 5);

        if (tsMs > 0) turns.push({ isMe, timestampMs: tsMs });

        const emojis = item.reactions?.emojis || [];
        for (const e of emojis) {
          if (e.emoji) reactionMap[e.emoji] = (reactionMap[e.emoji] || 0) + 1;
        }
        const likes = item.reactions?.likes || [];
        if (likes.length > 0) {
          reactionMap['❤️'] = (reactionMap['❤️'] || 0) + likes.length;
        }

        const extracted = extractDirectItemData(item);
        if (extracted.isReel) {
          if (isMe) youCount++;
          else friendCount++;

          totalLikes += extracted.likeCount;
          totalComments += extracted.commentCount;

          if (tsMs > 0) {
            hourly[dt.getHours()]++;
            daySet.add(Math.floor(tsMs / 86400000));
          }

          if (extracted.ownerHandle) {
            creatorMap[extracted.ownerHandle] = (creatorMap[extracted.ownerHandle] || 0) + 1;
          }

          const tags = extracted.captionText.match(/#[a-zA-Z0-9_\u00c0-\u024e]+/g) || [];
          for (const tag of tags) {
            const low = tag.toLowerCase();
            hashtagMap[low] = (hashtagMap[low] || 0) + 1;
          }

          if (ghostMessages.length < 150) {
            ghostMessages.push({
              id: String(item.item_id || `live_${idx}_${i}`),
              time: timeStr,
              timestampMs: tsMs,
              sender: isMe ? 'You' : friendName,
              isMe,
              isReel: true,
              textOrUrl: extracted.reelUrl || extracted.captionText || 'Shared Reel',
              shortcode: extracted.shortcode || undefined,
              reelUrl: extracted.reelUrl || undefined,
              videoUrl: extracted.videoUrl,
              creator: extracted.ownerHandle ? `@${extracted.ownerHandle}` : undefined,
              caption: extracted.captionText || undefined,
            });
          }
        } else if (item.item_type === 'text' && item.text && ghostMessages.length < 150) {
          ghostMessages.push({
            id: String(item.item_id || `live_${idx}_${i}`),
            time: timeStr,
            timestampMs: tsMs,
            sender: isMe ? 'You' : friendName,
            isMe,
            isReel: false,
            textOrUrl: String(item.text),
          });
        }
      }

      const totalReels = friendCount + youCount;
      const { friendRatio, youRatio } = computeRatio(friendCount, totalReels);
      const streakStats = computeStreakStats(daySet);
      const nightScore = computeNightScore(hourly, totalReels);
      const reflex = computeResponseReflex(turns);
      const { statusTag, primaryRole } = classifyArchetype(
        friendName,
        friendRatio,
        nightScore,
        streakStats.displayStreak,
        isGroup
      );

      const topCreators = Object.entries(creatorMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([handle, count], cIdx) => ({
          rank: cIdx + 1,
          handle: `@${handle}`,
          count,
          tag: `${count} shared reel${count === 1 ? '' : 's'}`,
        }));

      const topHashtags = Object.entries(hashtagMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([tag, count]) => ({
          tag,
          count,
          pct: `${Math.min(100, Math.max(1, Math.round((count / Math.max(1, totalReels)) * 100)))}%`,
        }));

      const topReactions = Object.entries(reactionMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([emoji, count]) => ({ emoji, count }));

      const seenTs = Number(t.last_seen_at?.[String(primaryUser.pk || '')]?.timestamp || 0);
      const latestTs = Number(sortedItems[0]?.timestamp || 0);
      let seenStatus = 'Seen (Active)';
      let unseenCount = 0;
      if (seenTs && latestTs && seenTs < latestTs && String(sortedItems[0]?.user_id || '') === viewerPk) {
        seenStatus = 'Delivered (Unseen)';
        unseenCount = 1;
      }

      friends.push({
        id: `live_${threadId || idx}`,
        threadId,
        rank: 0,
        name: friendName,
        handle: friendHandle,
        avatar,
        isGroup,
        participants: users.map((u: any) => String(u.full_name || u.username || '')).filter(Boolean),
        totalReels,
        messagesScanned: sortedItems.length,
        friendCount,
        youCount,
        friendRatio,
        youRatio,
        streak: streakStats.displayStreak,
        activeStreak: streakStats.activeStreak,
        bestStreak: streakStats.bestStreak,
        streakLabel: streakStats.streakLabel,
        nightScore,
        nightTitle: nightScore >= 40 ? 'Late-Night Reel Curators' : 'Daytime Reel Exchange',
        nightDesc: `${nightScore}% of shared reels were exchanged between 11 PM and 4 AM across ${formatNum(sortedItems.length)} messages.`,
        primaryRole,
        statusTag,
        statusSubtitle: `${friendName.split(' ')[0]} sent ${formatNum(friendCount)} · You sent ${formatNum(youCount)}`,
        topGenre: topCreators[0]
          ? `Top creator ${topCreators[0].handle}`
          : `${formatNum(sortedItems.length)} messages scanned`,
        responseReflex: reflex ? reflex.label : null,
        responseMedianSeconds: reflex ? reflex.medianSeconds : null,
        seenStatus,
        unseenCount,
        hourlyHistogram: hourly,
        reactions: topReactions,
        hashtags: topHashtags,
        audioTracks: [],
        creators: topCreators,
        ghostMessages,
        totalReelLikes: totalLikes > 0 ? totalLikes : null,
        totalReelComments: totalComments > 0 ? totalComments : null,
        oldestCursor: cursor,
        hasOlder,
        scanComplete: !hasOlder,
      });
    }

    friends.sort((a, b) => b.totalReels - a.totalReels || b.messagesScanned - a.messagesScanned);
    friends.forEach((f, idx) => {
      f.rank = idx + 1;
    });

    return {
      ok: true,
      username: viewerUsername,
      friends,
    };
}

type BrowserLoginPhase =
  | 'launching'
  | 'waiting'
  | '2fa'
  | 'challenge'
  | 'scanning'
  | 'complete'
  | 'cancelled'
  | 'error';

interface BrowserLoginSession {
  id: string;
  browserName: string;
  profileDir: string;
  port: number;
  proc: ChildProcess;
  browserWsUrl?: string;
  browserUserAgent?: string;
  phase: BrowserLoginPhase;
  message: string;
  result?: {
    username: string;
    friends: FriendDossier[];
    sessionCookie: string;
  };
  stopped: boolean;
  createdAt: number;
}

const browserLoginSessions = new Map<string, BrowserLoginSession>();

function scheduleBrowserSessionEviction(sessionId: string): void {
  const timer = setTimeout(() => {
    browserLoginSessions.delete(sessionId);
  }, 60_000);
  timer.unref?.();
}

async function closeBrowserLoginSession(
  session: BrowserLoginSession,
  phase?: BrowserLoginPhase,
  message?: string
): Promise<void> {
  session.stopped = true;
  if (phase) session.phase = phase;
  if (message) session.message = message;

  if (session.browserWsUrl) {
    try {
      await cdpSendCommand(session.browserWsUrl, 'Browser.close', {}, 1500);
    } catch {
      // ignore if window already closed
    }
  }

  try {
    if (!session.proc.killed && session.proc.exitCode === null) {
      session.proc.kill();
    }
  } catch {
    // ignore process termination errors
  }

  await removeProfileDirSafe(session.profileDir);
  scheduleBrowserSessionEviction(session.id);
}

async function fetchDirectApiViaCdpPage(
  pageWsUrl: string,
  apiPathAndQuery: string,
  csrfToken: string
): Promise<{ status: number; json: any | null }> {
  try {
    const expr = `(async (pathAndQuery, csrf) => {
      try {
        const headers = {
          'x-ig-app-id': ${JSON.stringify(IG_WEB_APP_ID)},
          'x-requested-with': 'XMLHttpRequest',
        };
        if (csrf) headers['x-csrftoken'] = csrf;
        const res = await fetch('/api/v1/' + pathAndQuery, {
          method: 'GET',
          credentials: 'include',
          headers,
        });
        const text = await res.text();
        return JSON.stringify({ status: res.status, text });
      } catch (e) {
        return JSON.stringify({ status: 0, text: '' });
      }
    })(${JSON.stringify(apiPathAndQuery)}, ${JSON.stringify(csrfToken)})`;

    const evalRes = await cdpSendCommand(
      pageWsUrl,
      'Runtime.evaluate',
      { expression: expr, awaitPromise: true, returnByValue: true },
      12000
    );
    const rawVal = evalRes?.result?.value;
    if (typeof rawVal !== 'string') return { status: 0, json: null };
    const outer = JSON.parse(rawVal);
    let parsedJson: any = null;
    try {
      parsedJson = outer.text ? JSON.parse(outer.text) : null;
    } catch {
      parsedJson = null;
    }
    return { status: Number(outer.status || 0), json: parsedJson };
  } catch {
    return { status: 0, json: null };
  }
}

async function runBrowserLoginWatcher(session: BrowserLoginSession): Promise<void> {
  // Wait up to 8s for browser CDP HTTP endpoint to become ready
  let versionInfo: Awaited<ReturnType<typeof fetchCdpVersion>> = null;
  for (let attempt = 0; attempt < 40 && !session.stopped; attempt++) {
    versionInfo = await fetchCdpVersion(session.port);
    if (versionInfo?.webSocketDebuggerUrl) break;
    await new Promise((r) => setTimeout(r, 200));
  }

  if (session.stopped) return;

  if (!versionInfo?.webSocketDebuggerUrl) {
    await closeBrowserLoginSession(
      session,
      'error',
      `Could not attach to the ${session.browserName} window. Try closing extra windows or use Cookie login.`
    );
    return;
  }

  session.browserWsUrl = versionInfo.webSocketDebuggerUrl;
  const rawUa = String(versionInfo['User-Agent'] || '');
  if (rawUa && !rawUa.includes('HeadlessChrome')) {
    session.browserUserAgent = rawUa;
  }

  session.phase = 'waiting';
  session.message = `Sign in on the official Instagram page inside ${session.browserName}.`;

  let scanFailureCount = 0;

  while (!session.stopped) {
    if (Date.now() - session.createdAt > 5 * 60 * 1000) {
      await closeBrowserLoginSession(
        session,
        'error',
        'Official Instagram login timed out after 5 minutes. Please try again.'
      );
      return;
    }

    const targets = await fetchCdpTargets(session.port);
    const pageTargets = targets.filter((t) => t.type === 'page' && t.url);
    const classified = pageTargets.map((t) => ({ target: t, stage: classifyInstagramPageUrl(t.url) }));

    if (classified.some((item) => item.stage === 'challenge')) {
      session.phase = 'challenge';
      session.message = `Finish Instagram's security check inside the ${session.browserName} window.`;
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }

    if (classified.some((item) => item.stage === '2fa')) {
      session.phase = '2fa';
      session.message = `Enter your 2FA code directly inside the ${session.browserName} window.`;
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }

    const authItem = classified.find((item) => item.stage === 'authenticated');
    if (!authItem) {
      session.phase = 'waiting';
      session.message = `Waiting for you to sign in inside ${session.browserName}...`;
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }

    let cookiesRes: any = null;
    try {
      cookiesRes = await cdpSendCommand(session.browserWsUrl, 'Storage.getCookies');
    } catch {
      cookiesRes = null;
    }

    const extracted = extractInstagramCookiesFromCdp(cookiesRes?.cookies || []);
    if (!extracted) {
      session.phase = 'waiting';
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }

    const parsedAuth = parseSessionCookieInput(extracted.cookieHeader);
    const pageWsUrl = authItem.target.webSocketDebuggerUrl;
    let targetHost = '';
    try {
      targetHost = new URL(authItem.target.url).hostname.toLowerCase();
    } catch {
      targetHost = '';
    }

    const combinedFetcher = async (apiPathAndQuery: string) => {
      const nodeRes = await fetchDirectApiJson(
        apiPathAndQuery,
        parsedAuth,
        undefined,
        session.browserUserAgent
      );
      if (nodeRes.json && nodeRes.status < 400) {
        return nodeRes;
      }
      if (pageWsUrl && targetHost === 'www.instagram.com') {
        const browserRes = await fetchDirectApiViaCdpPage(pageWsUrl, apiPathAndQuery, extracted.csrftoken);
        if (browserRes.json || browserRes.status > 0) {
          return browserRes;
        }
      }
      return nodeRes;
    };

    const scan = await scanInstagramInbox(parsedAuth, 3, undefined, {
      userAgent: session.browserUserAgent,
      customFetcher: combinedFetcher,
      onInboxVerified: () => {
        session.phase = 'scanning';
        session.message = 'Signed in! Scanning your Instagram DM reels...';
      },
    });

    if (session.stopped) return;

    if (!scan.ok) {
      const lowerMsg = scan.message.toLowerCase();
      const isPendingChallenge =
        lowerMsg.includes('challenge') ||
        lowerMsg.includes('checkpoint') ||
        lowerMsg.includes('login_required');
      if (isPendingChallenge && scanFailureCount < 15) {
        scanFailureCount++;
        session.phase = 'challenge';
        session.message = `Complete verification in ${session.browserName} so Instagram unlocks Direct messages...`;
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }

      scanFailureCount++;
      if (scanFailureCount < 3 && scan.statusCode !== 429) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }

      await closeBrowserLoginSession(session, 'error', scan.message);
      return;
    }

    if (scan.friends.length === 0) {
      await closeBrowserLoginSession(
        session,
        'error',
        `Signed in as @${scan.username}, but your Instagram inbox has zero DM threads to analyze.`
      );
      return;
    }

    session.result = {
      username: scan.username,
      friends: scan.friends,
      sessionCookie: extracted.cookieHeader,
    };
    await closeBrowserLoginSession(session, 'complete', `Signed in as @${scan.username}!`);
    return;
  }
}

app.post('/api/ig/browser-login/start', async (req, res) => {
  try {
    if (!isLoopbackIp(req.socket.remoteAddress)) {
      return res.status(400).json({
        status: 'fail',
        code: 'REMOTE_UNSUPPORTED',
        message: 'Opening a local browser login window only works when running Reel Wrapped locally on your machine.',
      });
    }

    const browser = findInstalledChromiumBrowser();
    if (!browser) {
      return res.status(400).json({
        status: 'fail',
        code: 'NO_LOCAL_BROWSER',
        message: 'No Chrome, Edge, or Brave browser was found on this machine. Use sessionid cookie or password login instead.',
      });
    }

    // Close any prior active browser-login windows so we never leak orphan windows
    for (const existing of browserLoginSessions.values()) {
      if (!existing.stopped) {
        await closeBrowserLoginSession(existing, 'cancelled', 'Replaced by a new login window.');
      }
    }

    const port = await getFreeLoopbackPort();
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-wrapped-ig-'));
    const sessionId = crypto.randomBytes(16).toString('hex');

    const proc = spawn(
      browser.executablePath,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        '--new-window',
        '--window-size=480,780',
        'https://www.instagram.com/accounts/login/',
      ],
      { stdio: 'ignore' }
    );

    const session: BrowserLoginSession = {
      id: sessionId,
      browserName: browser.name,
      profileDir,
      port,
      proc,
      phase: 'launching',
      message: `Opening official Instagram login in ${browser.name}...`,
      stopped: false,
      createdAt: Date.now(),
    };

    browserLoginSessions.set(sessionId, session);

    proc.on('error', (err) => {
      if (!session.stopped) {
        void closeBrowserLoginSession(
          session,
          'error',
          `Failed to launch ${browser.name}: ${err?.message || 'unknown error'}`
        );
      }
    });

    proc.on('exit', () => {
      if (!session.stopped) {
        session.stopped = true;
        session.phase = 'cancelled';
        session.message = `${browser.name} window was closed before finishing Instagram login.`;
        scheduleBrowserSessionEviction(session.id);
      }
      void removeProfileDirSafe(session.profileDir);
    });

    void runBrowserLoginWatcher(session);

    return res.json({
      status: 'started',
      sessionId,
      browserName: browser.name,
      message: session.message,
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'fail',
      message: err?.message || 'Could not launch browser login window.',
    });
  }
});

app.get('/api/ig/browser-login/status', (req, res) => {
  const sessionId = String(req.query.sessionId || '').trim();
  const session = browserLoginSessions.get(sessionId);
  if (!session) {
    return res.status(404).json({
      status: 'error',
      message: 'Browser login session expired or not found.',
    });
  }

  if (session.phase === 'complete' && session.result) {
    return res.json({
      status: 'ok',
      phase: session.phase,
      message: session.message,
      username: session.result.username,
      friends: session.result.friends,
      sessionCookie: session.result.sessionCookie,
    });
  }

  if (session.phase === 'cancelled') {
    return res.json({
      status: 'cancelled',
      phase: session.phase,
      message: session.message,
    });
  }

  if (session.phase === 'error') {
    return res.json({
      status: 'error',
      phase: session.phase,
      message: session.message,
    });
  }

  return res.json({
    status: 'pending',
    phase: session.phase,
    browserName: session.browserName,
    message: session.message,
  });
});

app.post('/api/ig/browser-login/cancel', async (req, res) => {
  const sessionId = String(req.body?.sessionId || '').trim();
  const session = browserLoginSessions.get(sessionId);
  if (session && !session.stopped) {
    await closeBrowserLoginSession(session, 'cancelled', 'Login cancelled.');
  }
  return res.json({ status: 'ok' });
});

app.post('/api/ig/scan-session', async (req, res) => {
  try {
    const rawCookie = String(req.body?.sessionCookie || '').trim();
    const maxPages = Math.min(10, Math.max(1, Number(req.body?.pages || 3)));
    if (!rawCookie) {
      return res.status(400).json({ status: 'fail', message: 'A valid Instagram sessionid cookie is required.' });
    }

    const parsedAuth = parseSessionCookieInput(rawCookie);
    if (!parsedAuth.sessionid) {
      return res.status(400).json({ status: 'fail', message: 'Could not find sessionid in the provided cookie.' });
    }

    const result = await scanInstagramInbox(parsedAuth, maxPages);
    if (!result.ok) {
      return res.status(result.statusCode).json({ status: 'fail', message: result.message });
    }

    return res.json({
      status: 'ok',
      username: result.username,
      friends: result.friends,
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'fail',
      message: err?.message || 'Failed to scan Instagram session.',
    });
  }
});

app.post('/api/ig/login', async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (!username || !password) {
      return res.status(400).json({
        status: 'fail',
        message: 'Both Instagram username (or email) and password are required.',
      });
    }

    const boot = await fetchInstagramLoginBootstrap();
    const encPassword = encryptInstagramPassword(
      password,
      boot.publicKeyHex,
      boot.keyId,
      boot.version
    );

    const formBody = new URLSearchParams({
      enc_password: encPassword,
      username,
      queryParams: '{}',
      optIntoOneTap: 'false',
      trustedDeviceRecords: '{}',
    }).toString();

    const loginRes = await rawHttpsRequest(
      'https://www.instagram.com/api/v1/web/accounts/login/ajax/',
      'POST',
      buildIgWebHeaders(
        boot.csrfToken,
        formatCookieHeader(boot.cookieJar),
        'https://www.instagram.com/accounts/login/',
        boot.rolloutHash,
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      ),
      formBody
    );

    const updatedJar = mergeCookieJar(boot.cookieJar, loginRes.headers['set-cookie']);
    const nextCsrf = updatedJar.csrftoken || boot.csrfToken;
    updatedJar.csrftoken = nextCsrf;

    let loginJson: any = {};
    try {
      loginJson = JSON.parse(loginRes.body);
    } catch {
      return res.status(502).json({
        status: 'fail',
        message: 'Instagram blocked or returned a non-JSON response during login. Try signing in via sessionid cookie.',
      });
    }

    if (loginJson?.authenticated && updatedJar.sessionid) {
      const sessionCookie = formatCookieHeader(updatedJar);
      const parsedAuth = parseSessionCookieInput(sessionCookie);
      const scan = await scanInstagramInbox(parsedAuth, 3, boot.rolloutHash);
      if (!scan.ok) {
        return res.status(scan.statusCode).json({ status: 'fail', message: scan.message });
      }
      return res.json({
        status: 'ok',
        username: scan.username || username,
        friends: scan.friends,
        sessionCookie,
      });
    }

    if (loginJson?.two_factor_required && loginJson?.two_factor_info?.two_factor_identifier) {
      const info = loginJson.two_factor_info;
      const totpOn = Boolean(info.totp_two_factor_on);
      const smsOn = Boolean(info.sms_two_factor_on);
      const whatsappOn = Boolean(info.whatsapp_two_factor_on);
      const trustedNotificationOn = Boolean(
        info.show_trusted_device_option || info.trusted_notification_polling_nonce
      );
      const obfuscatedPhone = String(info.obfuscated_phone_number || '');
      const smsNotAllowedReason = String(info.sms_not_allowed_reason || '');

      console.log(`[Instagram Login] 2FA required for @${username}:`, {
        totpOn,
        smsOn,
        whatsappOn,
        trustedNotificationOn,
        obfuscatedPhone,
        smsNotAllowedReason,
      });

      let preferredMethod = '1';
      if (totpOn) preferredMethod = '3';
      else if (whatsappOn && !smsOn) preferredMethod = '6';

      const methodParts: string[] = [];
      if (totpOn) methodParts.push('Authenticator app (no SMS sent automatically)');
      if (trustedNotificationOn) methodParts.push('Check notification on a trusted device');
      if (whatsappOn) methodParts.push('WhatsApp code');
      if (smsOn) methodParts.push(`SMS${obfuscatedPhone ? ` (${obfuscatedPhone})` : ''}`);

      const loginToken = createLoginToken({
        kind: '2fa',
        username: String(info.username || username),
        cookieJar: updatedJar,
        csrfToken: nextCsrf,
        rolloutHash: boot.rolloutHash,
        twoFactorIdentifier: String(info.two_factor_identifier),
        verificationMethod: preferredMethod,
        trustedNotificationNonce: info.trusted_notification_polling_nonce
          ? String(info.trusted_notification_polling_nonce)
          : undefined,
        deviceId: `android-${crypto.randomBytes(8).toString('hex')}`,
      });

      return res.status(200).json({
        status: 'two_factor_required',
        loginToken,
        username: String(info.username || username),
        methodLabel: methodParts.join(' · ') || 'Verification code',
        totpOn,
        smsOn,
        whatsappOn,
        trustedNotificationOn,
        obfuscatedPhone,
        smsNotAllowedReason,
      });
    }

    if (loginJson?.checkpoint_url || loginJson?.challenge?.api_path || loginJson?.message === 'checkpoint_required') {
      const rawChallengeTarget = String(loginJson.challenge?.api_path || loginJson.checkpoint_url || '');
      const safePath = sanitizeInstagramChallengePath(rawChallengeTarget);
      const apiPath = toInstagramChallengeApiPath(safePath || '/api/v1/challenge/');

      let currentJar = { ...updatedJar };
      let currentCsrf = nextCsrf;
      let challengeStep = 'verify_code';
      let challengeMessage = 'Instagram requested a security checkpoint confirmation.';
      let isLoginReview = false;
      let hasEmailOption = true;
      let hasSmsOption = true;

      try {
        const chRes = await rawHttpsRequest(
          `https://www.instagram.com${apiPath}`,
          'GET',
          buildIgWebHeaders(
            currentCsrf,
            formatCookieHeader(currentJar),
            'https://www.instagram.com/accounts/login/',
            boot.rolloutHash
          )
        );
        currentJar = mergeCookieJar(currentJar, chRes.headers['set-cookie']);
        if (currentJar.csrftoken) currentCsrf = currentJar.csrftoken;

        let chJson: any = null;
        try {
          chJson = JSON.parse(chRes.body);
        } catch {
          const csrfMatch = chRes.body.match(/"csrf_token"\s*:\s*"([^"]+)"/);
          if (csrfMatch) {
            currentCsrf = csrfMatch[1];
            currentJar.csrftoken = currentCsrf;
          }
        }

        if (chJson?.step_name) {
          challengeStep = String(chJson.step_name);
        }
        if (challengeStep === 'delta_login_review') {
          isLoginReview = true;
          challengeMessage =
            'Instagram wants you to confirm this suspicious login ("This Was Me") either here or in your Instagram app.';
        } else if (chJson?.step_data?.phone_number && chJson?.step_data?.email) {
          challengeMessage = `Choose Email (${chJson.step_data.email}) or SMS (${chJson.step_data.phone_number}) to send a security code.`;
        } else if (chJson?.step_data?.phone_number) {
          hasEmailOption = false;
          challengeMessage = `Send or enter the security code for ${chJson.step_data.phone_number}.`;
        } else if (chJson?.step_data?.email) {
          hasSmsOption = false;
          challengeMessage = `Send or enter the security code for ${chJson.step_data.email}.`;
        } else if (chJson?.step_data?.choice) {
          challengeMessage = 'Choose Email or SMS below to send your security checkpoint code.';
        }
      } catch {
        // keep default checkpoint prompt
      }

      const loginToken = createLoginToken({
        kind: 'challenge',
        username,
        cookieJar: currentJar,
        csrfToken: currentCsrf,
        rolloutHash: boot.rolloutHash,
        challengePath: apiPath,
      });

      return res.status(200).json({
        status: 'challenge_required',
        loginToken,
        stepName: challengeStep,
        message: challengeMessage,
        isLoginReview,
        hasEmailOption,
        hasSmsOption,
      });
    }

    if (loginRes.status === 429) {
      return res.status(429).json({
        status: 'fail',
        message: 'Instagram rate-limited login attempts from this IP. Wait a few minutes or connect with a sessionid cookie.',
      });
    }

    if (loginJson?.user === false) {
      return res.status(401).json({
        status: 'fail',
        message: 'No Instagram account found with that username or email.',
      });
    }

    if (loginJson?.user === true && loginJson?.authenticated === false) {
      return res.status(401).json({
        status: 'fail',
        message: 'Incorrect Instagram password. Please check your credentials and try again.',
      });
    }

    return res.status(401).json({
      status: 'fail',
      message: loginJson?.message || 'Instagram did not grant a session. Try again or use a sessionid cookie.',
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'fail',
      message: err?.message || 'Instagram login failed.',
    });
  }
});

app.post('/api/ig/login/2fa/resend-sms', async (req, res) => {
  try {
    const loginToken = String(req.body?.loginToken || '').trim();
    const pending = pendingLogins.get(loginToken);
    if (!pending || pending.kind !== '2fa' || !pending.twoFactorIdentifier) {
      return res.status(400).json({
        status: 'fail',
        message: 'Two-factor session expired. Please sign in again or use a sessionid cookie.',
      });
    }

    const smsBody = new URLSearchParams({
      two_factor_identifier: pending.twoFactorIdentifier,
      username: pending.username,
      device_id: pending.deviceId || `android-${crypto.randomBytes(8).toString('hex')}`,
      ...(pending.csrfToken ? { csrf_token: pending.csrfToken } : {}),
    }).toString();

    const candidateUrls = [
      'https://www.instagram.com/api/v1/web/accounts/send_two_factor_login_sms/',
      'https://i.instagram.com/api/v1/accounts/send_two_factor_login_sms/',
      'https://www.instagram.com/api/v1/web/accounts/resend_two_factor_sms/',
      'https://www.instagram.com/accounts/login/ajax/two_factor/resend_sms/',
      'https://i.instagram.com/api/v1/two_factor/resend_sms/',
    ];

    let lastStatus = 400;
    let lastJson: any = null;
    let success = false;
    let phone = '';

    for (const url of candidateUrls) {
      const isMobile = url.includes('i.instagram.com');
      const reqHeaders = isMobile
        ? {
            'User-Agent': IG_ANDROID_UA,
            'X-IG-Capabilities': '36r/Fx8=',
            'X-IG-Connection-Type': 'WIFI',
            'X-CSRFToken': pending.csrfToken,
            Cookie: formatCookieHeader(pending.cookieJar),
            'Content-Type': 'application/x-www-form-urlencoded',
          }
        : buildIgWebHeaders(
            pending.csrfToken,
            formatCookieHeader(pending.cookieJar),
            'https://www.instagram.com/accounts/login/two_factor',
            pending.rolloutHash,
            { 'Content-Type': 'application/x-www-form-urlencoded' }
          );

      try {
        const smsRes = await rawHttpsRequest(url, 'POST', reqHeaders, smsBody);
        pending.cookieJar = mergeCookieJar(pending.cookieJar, smsRes.headers['set-cookie']);
        if (pending.cookieJar.csrftoken) pending.csrfToken = pending.cookieJar.csrftoken;
        lastStatus = smsRes.status;

        try {
          lastJson = JSON.parse(smsRes.body);
        } catch {
          lastJson = null;
        }

        console.log(`[Instagram 2FA SMS] Endpoint ${url} returned HTTP ${smsRes.status}:`, lastJson);

        if (smsRes.status === 200 && lastJson?.status !== 'fail') {
          success = true;
          if (lastJson?.two_factor_info?.two_factor_identifier) {
            pending.twoFactorIdentifier = String(lastJson.two_factor_info.two_factor_identifier);
          }
          pending.verificationMethod = '1';
          phone = String(lastJson?.two_factor_info?.obfuscated_phone_number || '');
          break;
        }
      } catch (err: any) {
        console.warn(`[Instagram 2FA SMS] Endpoint ${url} failed:`, err?.message);
      }
    }

    if (!success) {
      const isTotp = pending.verificationMethod === '3' || lastJson?.two_factor_info?.totp_two_factor_on;
      const rawMsg = String(lastJson?.message || '').toLowerCase();
      let reason = lastJson?.message || lastJson?.two_factor_info?.sms_not_allowed_reason;

      if (isTotp || rawMsg.includes('sms_not_allowed') || rawMsg.includes('authenticator')) {
        reason =
          'Instagram has Authenticator App (TOTP) enabled for this account and declined sending an SMS code. Open Google Authenticator, Duo, or your phone authenticator app to enter the 6-digit code.';
      } else if (rawMsg.includes('checkpoint_required')) {
        reason =
          'Instagram flagged this login as suspicious and declined SMS dispatch. Open the Instagram app on your phone, tap "This Was Me", or connect instantly using your sessionid cookie.';
      } else if (!reason) {
        reason =
          'Instagram declined sending an SMS verification code (carrier rate-limit or SMS disabled by Meta for this account). Try entering your 6-digit code from Google Authenticator, approve the notification in the Instagram app, or connect via sessionid cookie.';
      }

      return res.status(lastStatus >= 400 ? lastStatus : 400).json({
        status: 'fail',
        message: reason,
        isTotp: Boolean(isTotp),
      });
    }

    return res.json({
      status: 'sms_sent',
      message: phone
        ? `Instagram accepted the SMS request for ${phone}. Check your texts for the 6-digit code.`
        : 'Instagram accepted the SMS request. Check your phone for the 6-digit code.',
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'fail',
      message: err?.message || 'Failed to request Instagram SMS code.',
    });
  }
});

app.post('/api/ig/login/2fa/poll', async (req, res) => {
  try {
    const loginToken = String(req.body?.loginToken || '').trim();
    const pending = pendingLogins.get(loginToken);
    if (!pending || pending.kind !== '2fa' || !pending.twoFactorIdentifier) {
      return res.status(400).json({
        status: 'fail',
        message: 'Two-factor session expired. Please sign in again.',
      });
    }

    const pollBody = new URLSearchParams({
      two_factor_identifier: pending.twoFactorIdentifier,
      username: pending.username,
      device_id: pending.deviceId || 'android-0000000000000000',
      ...(pending.trustedNotificationNonce
        ? { trusted_notification_polling_nonce: pending.trustedNotificationNonce }
        : {}),
    }).toString();

    const pollRes = await rawHttpsRequest(
      'https://i.instagram.com/api/v1/two_factor/check_trusted_notification_status/',
      'POST',
      {
        'User-Agent': IG_ANDROID_UA,
        'X-IG-App-ID': IG_WEB_APP_ID,
        'X-CSRFToken': pending.csrfToken,
        'Sec-Fetch-Site': 'none',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: formatCookieHeader(pending.cookieJar),
      },
      pollBody
    );

    let pollJson: any = {};
    try {
      pollJson = JSON.parse(pollRes.body);
    } catch {
      return res.status(502).json({
        status: 'fail',
        message: 'Unexpected response while checking trusted device approval.',
      });
    }

    const reviewStatus = Number(pollJson?.review_status);
    if (reviewStatus !== 1) {
      return res.json({
        status: 'pending',
        reviewStatus,
        message:
          reviewStatus === 0
            ? 'The login notification was declined on the trusted device.'
            : 'Still waiting for you to tap "Approve" in your Instagram app notification.',
      });
    }

    // Approved! Complete two-factor login with verification_method=4
    const completeBody = new URLSearchParams({
      username: pending.username,
      verificationCode: '',
      identifier: pending.twoFactorIdentifier,
      queryParams: '{"next":"/"}',
      trust_signal: 'true',
      verification_method: '4',
    }).toString();

    const completeRes = await rawHttpsRequest(
      'https://www.instagram.com/api/v1/web/accounts/login/ajax/two_factor/',
      'POST',
      buildIgWebHeaders(
        pending.csrfToken,
        formatCookieHeader(pending.cookieJar),
        'https://www.instagram.com/accounts/login/two_factor',
        pending.rolloutHash,
        { 'Content-Type': 'application/x-www-form-urlencoded' }
      ),
      completeBody
    );

    const updatedJar = mergeCookieJar(pending.cookieJar, completeRes.headers['set-cookie']);
    let completeJson: any = {};
    try {
      completeJson = JSON.parse(completeRes.body);
    } catch {
      // ignore
    }

    if (!completeJson?.authenticated || !updatedJar.sessionid) {
      return res.status(401).json({
        status: 'fail',
        message: completeJson?.message || 'Device approval succeeded, but session exchange failed.',
      });
    }

    pendingLogins.delete(loginToken);
    const sessionCookie = formatCookieHeader(updatedJar);
    const parsedAuth = parseSessionCookieInput(sessionCookie);
    const scan = await scanInstagramInbox(parsedAuth, 3, pending.rolloutHash);
    if (!scan.ok) {
      return res.status(scan.statusCode).json({ status: 'fail', message: scan.message });
    }

    return res.json({
      status: 'ok',
      username: scan.username || pending.username,
      friends: scan.friends,
      sessionCookie,
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'fail',
      message: err?.message || 'Failed to poll trusted device notification.',
    });
  }
});

app.post('/api/ig/login/2fa', async (req, res) => {
  try {
    const loginToken = String(req.body?.loginToken || '').trim();
    const verificationCode = String(req.body?.verificationCode || '').replace(/\s+/g, '');
    if (!loginToken || !/^\d{6,8}$/.test(verificationCode)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Enter a valid 6-to-8 digit verification code.',
      });
    }

    const pending = pendingLogins.get(loginToken);
    if (!pending || pending.kind !== '2fa' || !pending.twoFactorIdentifier) {
      return res.status(400).json({
        status: 'fail',
        message: 'Two-factor session expired. Please sign in again.',
      });
    }

    const submit2fa = async (methodCode: string) => {
      const formBody = new URLSearchParams({
        username: pending.username,
        verificationCode,
        identifier: pending.twoFactorIdentifier!,
        queryParams: '{"next":"/"}',
        trust_signal: 'true',
        verification_method: methodCode,
      }).toString();

      return rawHttpsRequest(
        'https://www.instagram.com/api/v1/web/accounts/login/ajax/two_factor/',
        'POST',
        buildIgWebHeaders(
          pending.csrfToken,
          formatCookieHeader(pending.cookieJar),
          'https://www.instagram.com/accounts/login/two_factor',
          pending.rolloutHash,
          { 'Content-Type': 'application/x-www-form-urlencoded' }
        ),
        formBody
      );
    };

    const primaryMethod = pending.verificationMethod || '3';
    const methodOrder = Array.from(new Set([primaryMethod, '3', '1', '2', '6']));

    let twoFaRes = await submit2fa(methodOrder[0]);
    let twoFaJson: any = {};
    try {
      twoFaJson = JSON.parse(twoFaRes.body);
    } catch {
      // leave empty
    }

    for (let i = 1; i < methodOrder.length && !twoFaJson?.authenticated && twoFaRes.status !== 429; i++) {
      // Only retry alternate verification_method if Instagram indicates invalid code/method (avoid burning backup attempts on rate limit)
      const altRes = await submit2fa(methodOrder[i]);
      try {
        const altJson = JSON.parse(altRes.body);
        if (altJson?.authenticated) {
          twoFaRes = altRes;
          twoFaJson = altJson;
          break;
        }
      } catch {
        // continue
      }
    }

    const updatedJar = mergeCookieJar(pending.cookieJar, twoFaRes.headers['set-cookie']);
    if (!twoFaJson?.authenticated || !updatedJar.sessionid) {
      return res.status(401).json({
        status: 'fail',
        message: twoFaJson?.message || 'Verification code was rejected by Instagram.',
      });
    }

    pendingLogins.delete(loginToken);
    const sessionCookie = formatCookieHeader(updatedJar);
    const parsedAuth = parseSessionCookieInput(sessionCookie);
    const scan = await scanInstagramInbox(parsedAuth, 3, pending.rolloutHash);
    if (!scan.ok) {
      return res.status(scan.statusCode).json({ status: 'fail', message: scan.message });
    }

    return res.json({
      status: 'ok',
      username: scan.username || pending.username,
      friends: scan.friends,
      sessionCookie,
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'fail',
      message: err?.message || 'Two-factor verification failed.',
    });
  }
});

app.post('/api/ig/login/challenge', async (req, res) => {
  try {
    const loginToken = String(req.body?.loginToken || '').trim();
    const securityCode = String(req.body?.securityCode || '').replace(/\s+/g, '');
    const choice = req.body?.choice !== undefined ? String(req.body.choice) : undefined;

    if (!loginToken) {
      return res.status(400).json({ status: 'fail', message: 'Missing checkpoint session token.' });
    }

    const pending = pendingLogins.get(loginToken);
    if (!pending || pending.kind !== 'challenge' || !pending.challengePath) {
      return res.status(400).json({ status: 'fail', message: 'Checkpoint session expired. Please sign in again.' });
    }

    if (!securityCode && choice === undefined) {
      return res.status(400).json({ status: 'fail', message: 'Enter the security code from your email or SMS.' });
    }

    const params = new URLSearchParams();
    if (securityCode) params.set('security_code', securityCode);
    if (choice !== undefined) params.set('choice', choice);
    if (pending.csrfToken) params.set('csrf_token', pending.csrfToken);

    const primaryPath = pending.challengePath;
    const alternatePath = primaryPath.startsWith('/api/v1')
      ? primaryPath.replace(/^\/api\/v1/, '')
      : `/api/v1${primaryPath}`;
    const candidatePaths = Array.from(new Set([primaryPath, alternatePath]));

    let chRes: any = null;
    let chJson: any = null;
    let success = false;

    for (const cPath of candidatePaths) {
      const targetUrl = `https://www.instagram.com${cPath}`;
      try {
        const attemptRes = await rawHttpsRequest(
          targetUrl,
          'POST',
          buildIgWebHeaders(
            pending.csrfToken,
            formatCookieHeader(pending.cookieJar),
            targetUrl,
            pending.rolloutHash,
            { 'Content-Type': 'application/x-www-form-urlencoded' }
          ),
          params.toString()
        );
        pending.cookieJar = mergeCookieJar(pending.cookieJar, attemptRes.headers['set-cookie']);
        if (pending.cookieJar.csrftoken) pending.csrfToken = pending.cookieJar.csrftoken;

        let parsed: any = null;
        try {
          parsed = JSON.parse(attemptRes.body);
        } catch {
          parsed = null;
        }

        chRes = attemptRes;
        chJson = parsed;

        if (attemptRes.status < 400 && (!parsed || parsed.status !== 'fail')) {
          success = true;
          break;
        }
      } catch {
        // try next candidate path
      }
    }

    const updatedJar = pending.cookieJar;

    if (updatedJar.sessionid || chJson?.logged_in_user) {
      pendingLogins.delete(loginToken);
      const sessionCookie = formatCookieHeader(updatedJar);
      const parsedAuth = parseSessionCookieInput(sessionCookie);
      const scan = await scanInstagramInbox(parsedAuth, 3, pending.rolloutHash);
      if (!scan.ok) {
        return res.status(scan.statusCode).json({ status: 'fail', message: scan.message });
      }
      return res.json({
        status: 'ok',
        username: scan.username || pending.username,
        friends: scan.friends,
        sessionCookie,
      });
    }

    if (choice !== undefined) {
      if (success) {
        const target =
          chJson?.step_data?.phone_number ||
          chJson?.step_data?.email ||
          (choice === '1' ? 'your email' : 'your phone');
        return res.json({
          status: 'challenge_code_sent',
          message: `Instagram accepted the request (${target}). Enter the 6-digit code once it arrives.`,
        });
      }

      const rawMsg = String(chJson?.message || '').toLowerCase();
      let failMessage = chJson?.message;
      if (!failMessage || rawMsg.includes('checkpoint_required')) {
        failMessage = `Instagram declined dispatching a code via ${choice === '1' ? 'Email' : 'SMS'}. Meta security policy blocks automated code delivery for unverified client IP addresses. Please open the Instagram app on your phone, tap "This Was Me", or connect instantly using your sessionid cookie.`;
      }

      return res.status(400).json({
        status: 'fail',
        message: failMessage,
      });
    }

    return res.status(401).json({
      status: 'fail',
      message:
        chJson?.message ||
        'Security code was not accepted by Instagram. Double-check the 6-digit code or connect using a sessionid cookie.',
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'fail',
      message: err?.message || 'Checkpoint verification failed.',
    });
  }
});

app.post('/api/ig/scan-thread', async (req, res) => {
  try {
    const rawCookie = String(req.body?.sessionCookie || '').trim();
    const threadId = String(req.body?.threadId || '').trim();
    const startCursor = String(req.body?.cursor || '').trim();
    const pages = Math.min(20, Math.max(1, Number(req.body?.pages || 5)));
    if (!rawCookie || !threadId || !startCursor) {
      return res.status(400).json({ status: 'fail', message: 'Missing sessionCookie, threadId, or cursor.' });
    }
    const parsedAuth = parseSessionCookieInput(rawCookie);
    if (!parsedAuth.sessionid) {
      return res.status(400).json({ status: 'fail', message: 'Invalid sessionid cookie.' });
    }

    let cursor: string | null = startCursor;
    let hasOlder = true;
    const collected: any[] = [];
    for (let p = 0; p < pages && hasOlder && cursor; p++) {
      const tRes = await fetchDirectApiJson(
        `direct_v2/threads/${encodeURIComponent(threadId)}/?cursor=${encodeURIComponent(cursor)}&limit=40`,
        parsedAuth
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

    return res.json({
      status: 'ok',
      viewerPk: parsedAuth.dsUserId,
      items: collected,
      nextCursor: cursor,
      hasOlder,
    });
  } catch (err: any) {
    return res.status(500).json({ status: 'fail', message: err?.message || 'Thread scan failed.' });
  }
});

app.get('/api/ig/media-proxy', (req, res) => {
  const targetUrl = String(req.query.url || '').trim();
  if (!targetUrl.startsWith('https://')) {
    return res.status(400).send('Invalid media URL');
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return res.status(400).send('Malformed URL');
  }

  if (!isAllowedMediaHost(parsed.hostname)) {
    return res.status(403).send('Host not allowlisted');
  }

  const headers: Record<string, string> = {
    'User-Agent': IG_WEB_UA,
    Referer: 'https://www.instagram.com/',
    Accept: 'image/avif,image/webp,image/apng,video/mp4,*/*;q=0.8',
  };
  if (req.headers.range) {
    headers.Range = String(req.headers.range);
  }

  const fetchWithRedirects = (urlToFetch: string, depth: number) => {
    if (depth > 3) {
      if (!res.headersSent) res.status(502).send('Too many redirects');
      return;
    }
    let nextParsed: URL;
    try {
      nextParsed = new URL(urlToFetch);
    } catch {
      if (!res.headersSent) res.status(400).send('Malformed redirect URL');
      return;
    }
    if (nextParsed.protocol !== 'https:' || !isAllowedMediaHost(nextParsed.hostname)) {
      if (!res.headersSent) res.status(403).send('Redirect target not allowlisted');
      return;
    }

    https
      .get(urlToFetch, { headers }, (upRes) => {
        const code = upRes.statusCode || 200;
        if (code >= 300 && code < 400 && upRes.headers.location) {
          upRes.resume();
          const redirected = new URL(upRes.headers.location, urlToFetch).toString();
          fetchWithRedirects(redirected, depth + 1);
          return;
        }
        res.status(code);
        if (upRes.headers['content-type']) res.setHeader('Content-Type', upRes.headers['content-type']);
        if (upRes.headers['content-length']) res.setHeader('Content-Length', upRes.headers['content-length']);
        if (upRes.headers['content-range']) res.setHeader('Content-Range', upRes.headers['content-range']);
        if (upRes.headers['accept-ranges']) res.setHeader('Accept-Ranges', upRes.headers['accept-ranges']);
        res.setHeader('Cache-Control', 'public, max-age=1800');
        upRes.pipe(res);
      })
      .on('error', () => {
        if (!res.headersSent) res.status(502).send('Media proxy stream failed');
      });
  };

  fetchWithRedirects(targetUrl, 0);
});

app.post('/api/ai/roast', async (req, res) => {
  try {
    const friend: FriendDossier = req.body?.friend;
    if (!friend || typeof friend.name !== 'string') {
      return res.status(400).json({ status: 'fail', message: 'A valid friend dossier is required.' });
    }
    const viewerName = String(req.body?.viewerName || 'You').trim();
    const rawStyle = String(req.body?.style || 'roast').toLowerCase();
    const style: AiAnalysisStyle = rawStyle === 'diagnosis' || rawStyle === 'wholesome' ? rawStyle : 'roast';

    const apiKey = process.env.GEMINI_API_KEY;
    const hasValidKey = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY' && apiKey.trim().length > 0);

    if (hasValidKey) {
      try {
        const ai = new GoogleGenAI({ apiKey: apiKey!.trim() });
        const prompt = buildGeminiPrompt(friend, viewerName, style);
        const modelName = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
        const aiResponse = (await Promise.race([
          ai.models.generateContent({
            model: modelName,
            contents: prompt,
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Gemini API timeout (8s)')), 8000)
          ),
        ])) as any;

        const text = aiResponse?.text?.trim();
        if (text) {
          return res.json({
            status: 'ok',
            analysis: text,
            source: 'gemini',
            model: modelName,
            style,
          });
        }
      } catch (err: any) {
        console.warn('Gemini API request failed, falling back to local analysis:', err?.message || err);
      }
    }

    const localText = generateLocalAiRoast(friend, viewerName, style);
    return res.json({
      status: 'ok',
      analysis: localText,
      source: 'local',
      style,
    });
  } catch (err: any) {
    return res.status(500).json({ status: 'fail', message: err?.message || 'Failed to generate AI analysis.' });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Reel Wrapped listening on http://localhost:${PORT}`);
  });
}

const cleanupAndExit = async () => {
  for (const session of browserLoginSessions.values()) {
    if (!session.stopped) {
      await closeBrowserLoginSession(session, 'cancelled', 'Server stopping.');
    }
  }
  process.exit(0);
};

process.on('SIGINT', () => {
  void cleanupAndExit();
});
process.on('SIGTERM', () => {
  void cleanupAndExit();
});

startServer();
