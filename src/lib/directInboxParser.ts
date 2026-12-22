import {
  classifyArchetype,
  computeNightScore,
  computeRatio,
  computeResponseReflex,
  computeStreakStats,
  formatNum,
  type TurnTimestamp,
} from './telemetry';
import { decodeIgMojibake, extractReelShortcode } from './mojibake';
import { normalizeEmoji } from './htmlExportParser';
import type { FriendDossier, GhostMessage, HighlightDayBucket, ReelReactionHighlight, ReelReplyHighlight } from '../types/reel';
import { createEmptyDayBucket } from './highlights';

/** Replies or reactions later than this are not treated as a reaction to a Reel. */
const MAX_REACTION_WINDOW_SECONDS = 7 * 24 * 60 * 60;

function extractItemReactions(item: any): Array<{ emoji: string; tsMs: number }> {
  const out: Array<{ emoji: string; tsMs: number }> = [];
  const raw = item?.reactions;
  if (!raw) return out;
  const emojiEntries: any[] = Array.isArray(raw)
    ? raw
    : Array.isArray(raw.emojis)
    ? raw.emojis
    : [];
  for (const e of emojiEntries) {
    const rawEmoji = e?.emoji ?? e?.reaction ?? e?.reaction_unicode ?? e?.emoji_char ?? '';
    const emoji = normalizeEmoji(decodeIgMojibake(String(rawEmoji || '').trim()));
    if (!emoji) continue;
    const tsMs = parseTimestampMs(e?.timestamp ?? e?.reaction_timestamp ?? e?.timestamp_ms ?? 0);
    out.push({ emoji, tsMs });
  }
  const likes: any[] = !Array.isArray(raw) && Array.isArray(raw.likes) ? raw.likes : [];
  for (const like of likes) {
    const tsMs = parseTimestampMs(like?.timestamp ?? like?.reaction_timestamp ?? like?.timestamp_ms ?? 0);
    out.push({ emoji: '\u2764\uFE0F', tsMs });
  }
  return out;
}

function toLocalDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

function bumpCounter(counter: Record<string, number>, key: string): void {
  counter[key] = (counter[key] || 0) + 1;
}

export function parseTimestampMs(rawTs: unknown): number {
  const n = Number(rawTs || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1e14) return Math.floor(n / 1000);
  if (n > 1e11) return Math.floor(n);
  return Math.floor(n * 1000);
}

export function extractDirectItemData(item: any) {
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
      clipMedia?.video_url ||
      xmaRaw?.video_url ||
      xmaRaw?.playable_url ||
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

export function friendNeedsDeepScan(friend: FriendDossier): boolean {
  if (!friend.threadId) return false;
  if (friend.hasOlder) return true;
  // Legacy scans before cursor v2 could stop early without verifying true end of history.
  return friend.historyCursorVer !== 2 && !friend.scanComplete && friend.messagesScanned >= 15;
}

export async function buildFriendsFromDirectInbox(
  inboxJson: any,
  dsUserIdFallback: string,
  maxPages: number,
  fetchJson: (apiPathAndQuery: string) => Promise<{ status: number; json: any | null }>,
  onProgress?: (count: number, name: string) => void
): Promise<{ username: string; friends: FriendDossier[] }> {
  const viewerPk = String(inboxJson.viewer?.pk || dsUserIdFallback || '');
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
    const youHourly = new Array<number>(24).fill(0);
    const reelDates: Record<string, number> = {};
    const youDates: Record<string, number> = {};
    const daySet = new Set<number>();
    const reactionMap: Record<string, number> = {};
    const creatorMap: Record<string, number> = {};
    const hashtagMap: Record<string, number> = {};
    const turns: TurnTimestamp[] = [];
    const ghostMessages: GhostMessage[] = [];
    const highlightDays: Record<string, HighlightDayBucket> = {};
    const dayBucket = (dateKey: string): HighlightDayBucket => {
      if (!highlightDays[dateKey]) highlightDays[dateKey] = createEmptyDayBucket();
      return highlightDays[dateKey];
    };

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

      const itemReactions = extractItemReactions(item);
      for (const r of itemReactions) {
        reactionMap[r.emoji] = (reactionMap[r.emoji] || 0) + 1;
        const rTs = r.tsMs || tsMs;
        if (rTs > 0) {
          const rb = dayBucket(toLocalDateKey(rTs));
          rb.emojis[r.emoji] = (rb.emojis[r.emoji] || 0) + 1;
          rb.reactions += 1;
        }
      }

      const extracted = extractDirectItemData(item);
      if (extracted.isReel) {
        if (isMe) youCount++;
        else friendCount++;

        totalLikes += extracted.likeCount;
        totalComments += extracted.commentCount;

        if (tsMs > 0) {
          const hour = dt.getHours();
          hourly[hour]++;
          daySet.add(Math.floor(tsMs / 86400000));
          const dateKey = toLocalDateKey(tsMs);
          const reelDay = dayBucket(dateKey);
          reelDay.reels += 1;
          reelDay.hours[hour] += 1;
          bumpCounter(reelDates, dateKey);
          if (isMe) {
            reelDay.sent += 1;
            reelDay.sendHours[hour] += 1;
            youHourly[hour]++;
            bumpCounter(youDates, dateKey);
          }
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

    // Oldest-to-newest pass for fastest reply and fastest reaction to a Reel.
    const chrono = [...sortedItems]
      .map((item) => ({
        item,
        tsMs: parseTimestampMs(item.timestamp),
        isMe: Boolean(viewerPk && String(item.user_id || '') === viewerPk),
        isReel: extractDirectItemData(item).isReel,
      }))
      .filter((entry) => entry.tsMs > 0)
      .sort((a, b) => a.tsMs - b.tsMs);
    let fastestThreadReply: ReelReplyHighlight | null = null;
    let fastestThreadReplyToMine: ReelReplyHighlight | null = null;
    let fastestThreadReaction: ReelReactionHighlight | null = null;
    for (let i = 0; i < chrono.length; i++) {
      const cur = chrono[i];
      if (cur.isReel) {
        // Fastest reply: the next message from a different person after a Reel.
        for (let j = i + 1; j < chrono.length; j++) {
          const next = chrono[j];
          if (next.isMe === cur.isMe) continue;
          const seconds = (next.tsMs - cur.tsMs) / 1000;
          if (seconds >= 0 && seconds <= MAX_REACTION_WINDOW_SECONDS) {
            const candidate: ReelReplyHighlight = {
              seconds,
              granularitySeconds: 1,
              actor: next.isMe ? 'You' : friendName,
              friendName,
            };
            if (!fastestThreadReply || seconds < fastestThreadReply.seconds) {
              fastestThreadReply = candidate;
            }
            if (cur.isMe && (!fastestThreadReplyToMine || seconds < fastestThreadReplyToMine.seconds)) {
              fastestThreadReplyToMine = candidate;
            }
            const replyDay = dayBucket(toLocalDateKey(cur.tsMs));
            if (!replyDay.fastestReply || seconds < replyDay.fastestReply.seconds) {
              replyDay.fastestReply = { ...candidate, tsMs: next.tsMs };
            }
          }
          break;
        }
        // Fastest reaction on one of your Reels, when the reaction carries a time.
        if (cur.isMe) {
          const reactions = extractItemReactions(cur.item).map((r) => ({
            emoji: r.emoji,
            ts: r.tsMs,
          }));
          for (const r of reactions) {
            if (!r.ts) continue;
            const seconds = (r.ts - cur.tsMs) / 1000;
            if (seconds >= 0 && seconds <= MAX_REACTION_WINDOW_SECONDS) {
              const reactionCandidate: ReelReactionHighlight = {
                seconds,
                granularitySeconds: 1,
                emoji: r.emoji || '\u2764\uFE0F',
                actor: friendName,
                friendName,
              };
              if (!fastestThreadReaction || seconds < fastestThreadReaction.seconds) {
                fastestThreadReaction = reactionCandidate;
              }
              const reactionDay = dayBucket(toLocalDateKey(r.ts));
              if (!reactionDay.fastestReaction || seconds < reactionDay.fastestReaction.seconds) {
                reactionDay.fastestReaction = { ...reactionCandidate, tsMs: r.ts };
              }
            }
          }
        }
      }
    }
    const fastestReply = fastestThreadReplyToMine ?? fastestThreadReply;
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
      fastestReelReplySeconds: fastestReply ? fastestReply.seconds : null,
      fastestReelReactionSeconds: fastestThreadReaction ? fastestThreadReaction.seconds : null,
      highlightDays,
      youHourlyHistogram: youHourly,
      reelDateCounts: reelDates,
      youDateCounts: youDates,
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
    onProgress?.(friends.length, friendName);
  }

  friends.sort((a, b) => b.totalReels - a.totalReels || b.messagesScanned - a.messagesScanned);
  friends.forEach((f, idx) => {
    f.rank = idx + 1;
  });

  return { username: viewerUsername, friends };
}
