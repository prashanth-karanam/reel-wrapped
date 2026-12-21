import type {
  ExportHighlights,
  FriendDossier,
  GhostMessage,
  HighlightDayBucket,
  ReelReactionHighlight,
  ReelReplyHighlight,
} from '../types/reel';
import { createEmptyDayBucket } from './highlights';
import { decodeIgMojibake, extractReelShortcode } from './mojibake';
import { normalizeEmoji } from './htmlExportParser';
import {
  buildHighlightsFallback,
  classifyArchetype,
  computeNightScore,
  computeRatio,
  computeResponseReflex,
  computeStreakStats,
  type TurnTimestamp,
} from './telemetry';

export interface RawInstagramExportFile {
  fileName: string;
  data: unknown;
}

interface RawIgMessage {
  sender_name?: string;
  timestamp_ms?: number;
  content?: string;
  share?: {
    link?: string;
    share_text?: string;
    original_content_owner?: string;
  };
  videos?: Array<{ uri?: string }>;
  reactions?: Array<{ reaction?: string; actor?: string }>;
  /** Set by the HTML chat parser; those timestamps only have minute precision. */
  fromHtml?: boolean;
}

interface RawIgThread {
  participants?: Array<{ name?: string }>;
  messages?: RawIgMessage[];
  title?: string;
  thread_path?: string;
}

export interface ParseExportResult {
  friends: FriendDossier[];
  detectedViewerName: string;
  filesProcessed: number;
  threadsMerged: number;
  /** Whole-export highlights: fastest reel reaction, busiest hour/day, emoji totals. */
  highlights: ExportHighlights;
}

const REACTED_TO_YOU_RE = /^Reacted\s+([\s\S]+?)\s+to your message\b/i;
const LIKED_MESSAGE_RE = /^Liked a message\b/i;
/** Replies or reactions later than this are not treated as a reaction to a Reel. */
const MAX_REACTION_WINDOW_SECONDS = 7 * 24 * 60 * 60;

function toLocalDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

function bumpCounter(counter: Record<string, number>, key: string): void {
  counter[key] = (counter[key] || 0) + 1;
}

function topCounter(counter: Record<string, number>): { key: string; count: number } | null {
  let bestKey = '';
  let bestCount = 0;
  for (const [key, count] of Object.entries(counter)) {
    if (count > bestCount || (count === bestCount && bestKey !== '' && key < bestKey)) {
      bestKey = key;
      bestCount = count;
    }
  }
  return bestCount > 0 ? { key: bestKey, count: bestCount } : null;
}

function topHourCounter(hours: number[]): { hour: number; count: number } | null {
  let bestHour = -1;
  let bestCount = 0;
  for (let h = 0; h < hours.length; h++) {
    if (hours[h] > bestCount) {
      bestCount = hours[h];
      bestHour = h;
    }
  }
  return bestHour >= 0 ? { hour: bestHour, count: bestCount } : null;
}

interface ChronoMessage {
  isMe: boolean;
  sender: string;
  tsMs: number;
  isReel: boolean;
  reactionEvent: boolean;
  emoji?: string;
  reelUrl?: string;
}

function isInstagramThreadObject(obj: unknown): obj is RawIgThread {
  return Boolean(obj && typeof obj === 'object' && Array.isArray((obj as RawIgThread).messages));
}

function isReelMessage(msg: RawIgMessage): boolean {
  const link = msg.share?.link || '';
  return (
    link.includes('/reel/') ||
    link.includes('/reels/') ||
    link.includes('instagram.com/p/') ||
    Boolean(Array.isArray(msg.videos) && msg.videos.length > 0)
  );
}

/**
 * Parses one or more Instagram data export JSON files (`message_1.json`, `message_2.json`, etc.)
 * OR an exported Reel Wrapped vault JSON array.
 *
 * Fixes key bugs from the original implementation:
 * 1. Merges multi-file threads (`message_1.json`, `message_2.json`) by normalized participant signature.
 * 2. Deduplicates overlapping messages across files.
 * 3. Infers the account owner across threads (or uses explicit `viewerName`) instead of assuming `participants[1]`.
 * 4. Computes real response reflex and omits likes/comments when absent rather than fabricating `* 42`.
 */
export function parseInstagramExportFiles(
  files: RawInstagramExportFile[],
  options: { viewerName?: string; nowMs?: number } = {}
): ParseExportResult {
  const nowMs = options.nowMs ?? Date.now();
  const explicitViewer = decodeIgMojibake(options.viewerName || '').trim();

  // Check if any file is already a Reel Wrapped vault export array
  const prebuiltDossiers: FriendDossier[] = [];
  const rawThreads: Array<{
    key: string;
    title: string;
    participants: string[];
    messages: RawIgMessage[];
  }> = [];

  for (const file of files) {
    const payload = file.data;
    if (Array.isArray(payload)) {
      for (const item of payload) {
        if (item && typeof item === 'object' && typeof (item as FriendDossier).totalReels === 'number') {
          prebuiltDossiers.push(item as FriendDossier);
        }
      }
      continue;
    }

    if (!isInstagramThreadObject(payload)) continue;

    const participants = (payload.participants || [])
      .map((p) => decodeIgMojibake(p.name || '').trim())
      .filter(Boolean);
    const title = decodeIgMojibake(payload.title || '').trim();
    const sortedParticipantsKey =
      participants.length > 0
        ? [...participants].map((p) => p.toLowerCase()).sort().join('|')
        : (payload.thread_path || title || file.fileName).toLowerCase();

    rawThreads.push({
      key: sortedParticipantsKey,
      title,
      participants,
      messages: payload.messages || [],
    });
  }

  if (prebuiltDossiers.length > 0 && rawThreads.length === 0) {
    const normalized = prebuiltDossiers
      .map((d, idx) => ({
        ...d,
        rank: idx + 1,
        isGroup: Boolean(d.isGroup),
        participants: Array.isArray(d.participants) ? d.participants : [d.name],
        totalReelLikes: typeof d.totalReelLikes === 'number' ? d.totalReelLikes : null,
        totalReelComments: typeof d.totalReelComments === 'number' ? d.totalReelComments : null,
      }))
      .sort((a, b) => b.totalReels - a.totalReels);
    normalized.forEach((f, idx) => {
      f.rank = idx + 1;
    });
    return {
      friends: normalized,
      detectedViewerName: explicitViewer || 'Vault Import',
      filesProcessed: files.length,
      threadsMerged: normalized.length,
      highlights: buildHighlightsFallback(normalized),
    };
  }

  // Merge multi-file threads by normalized participant key
  const mergedMap = new Map<
    string,
    {
      title: string;
      participants: string[];
      messages: RawIgMessage[];
      seenKeys: Set<string>;
    }
  >();

  for (const thread of rawThreads) {
    let bucket = mergedMap.get(thread.key);
    if (!bucket) {
      bucket = {
        title: thread.title,
        participants: thread.participants,
        messages: [],
        seenKeys: new Set<string>(),
      };
      mergedMap.set(thread.key, bucket);
    } else if (!bucket.title && thread.title) {
      bucket.title = thread.title;
    }

    for (const msg of thread.messages) {
      const sender = decodeIgMojibake(msg.sender_name || '').trim();
      const ts = Number(msg.timestamp_ms || 0);
      const link = msg.share?.link || msg.videos?.[0]?.uri || '';
      const content = decodeIgMojibake(msg.content || '').slice(0, 64);
      const dedupeKey = `${sender}::${ts}::${link || content}`;
      if (bucket.seenKeys.has(dedupeKey)) continue;
      bucket.seenKeys.add(dedupeKey);
      bucket.messages.push(msg);
    }
  }

  // Detect viewer name across merged threads
  let detectedViewerName = explicitViewer;
  if (!detectedViewerName) {
    const participantThreadFreq = new Map<string, { original: string; count: number }>();
    for (const bucket of mergedMap.values()) {
      const uniqueNames = new Set(bucket.participants.map((p) => p.trim()).filter(Boolean));
      for (const name of uniqueNames) {
        const low = name.toLowerCase();
        const prev = participantThreadFreq.get(low);
        participantThreadFreq.set(low, {
          original: prev?.original || name,
          count: (prev?.count || 0) + 1,
        });
      }
    }

    if (mergedMap.size > 1 && participantThreadFreq.size > 0) {
      const sorted = Array.from(participantThreadFreq.values()).sort((a, b) => b.count - a.count);
      if (sorted[0].count > 1) {
        detectedViewerName = sorted[0].original;
      }
    }

    if (!detectedViewerName) {
      // Single thread fallback: check for literal "You", else last participant
      const firstBucket = Array.from(mergedMap.values())[0];
      if (firstBucket) {
        const explicitYou = firstBucket.participants.find((p) => p.toLowerCase() === 'you');
        detectedViewerName =
          explicitYou ||
          firstBucket.participants[firstBucket.participants.length - 1] ||
          'You';
      } else {
        detectedViewerName = 'You';
      }
    }
  }

  const viewerLower = detectedViewerName.toLowerCase();
  const friends: FriendDossier[] = [];
  let threadIdx = 0;

  // Whole-export accumulators for the leaderboard highlights.
  const globalEmoji: Record<string, number> = {};
  const globalHourReels = new Array<number>(24).fill(0);
  const globalDateReels: Record<string, number> = {};
  const globalSendHour = new Array<number>(24).fill(0);
  const globalSendDateReels: Record<string, number> = {};
  let globalTotalReels = 0;
  let globalReelsSent = 0;
  let fastestReelReaction: ReelReactionHighlight | null = null;
  let fastestReelReply: ReelReplyHighlight | null = null;

  for (const bucket of mergedMap.values()) {
    threadIdx++;
    const nonViewerParticipants = bucket.participants.filter((p) => p.toLowerCase() !== viewerLower);
    const isGroup = bucket.participants.length > 2;
    const displayName =
      (isGroup && bucket.title) ||
      nonViewerParticipants[0] ||
      bucket.title ||
      `Thread ${threadIdx}`;

    let friendCount = 0;
    let youCount = 0;
    const hourly = new Array<number>(24).fill(0);
    const daySet = new Set<number>();
    const emojiMap: Record<string, number> = {};
    const creatorMap: Record<string, number> = {};
    const hashtagMap: Record<string, number> = {};
    const turns: TurnTimestamp[] = [];
    const ghostMessages: GhostMessage[] = [];
    const highlightDays: Record<string, HighlightDayBucket> = {};
    const dayBucket = (dateKey: string): HighlightDayBucket => {
      if (!highlightDays[dateKey]) highlightDays[dateKey] = createEmptyDayBucket();
      return highlightDays[dateKey];
    };
    const isHtmlThread = bucket.messages.some((m) => Boolean(m.fromHtml));

    const sortedMsgs = [...bucket.messages].sort(
      (a, b) => Number(b.timestamp_ms || 0) - Number(a.timestamp_ms || 0)
    );

    for (let i = 0; i < sortedMsgs.length; i++) {
      const msg = sortedMsgs[i];
      const sender = decodeIgMojibake(msg.sender_name || '').trim() || displayName;
      const isMe = sender.toLowerCase() === viewerLower;
      const tsMs = Number(msg.timestamp_ms || 0);
      const dt = tsMs > 0 ? new Date(tsMs) : new Date(nowMs);
      const timeStr = tsMs > 0 ? dt.toTimeString().slice(0, 5) : '--:--';

      if (tsMs > 0) {
        turns.push({ isMe, timestampMs: tsMs });
      }

      const fromHtml = Boolean(msg.fromHtml);
      const contentText = decodeIgMojibake(msg.content || '').trim();
      const reactMatch = contentText.match(REACTED_TO_YOU_RE);
      const isLikedMessage = fromHtml && LIKED_MESSAGE_RE.test(contentText);

      if (Array.isArray(msg.reactions)) {
        for (const r of msg.reactions) {
          const emoji = normalizeEmoji(decodeIgMojibake(r.reaction || ''));
          if (!emoji) continue;
          // HTML exports list a reaction twice: once on the message and once as
          // a later "Reacted X to your message" message. Count the event only.
          if (fromHtml && isMe) continue;
          emojiMap[emoji] = (emojiMap[emoji] || 0) + 1;
          if (tsMs > 0) {
            const rb = dayBucket(toLocalDateKey(tsMs));
            rb.emojis[emoji] = (rb.emojis[emoji] || 0) + 1;
            rb.reactions += 1;
          }
        }
      }
      if (reactMatch || isLikedMessage) {
        const emoji = reactMatch
          ? normalizeEmoji(decodeIgMojibake(reactMatch[1]))
          : '\u2764\uFE0F';
        if (emoji) {
          emojiMap[emoji] = (emojiMap[emoji] || 0) + 1;
          if (tsMs > 0) {
            const rb = dayBucket(toLocalDateKey(tsMs));
            rb.emojis[emoji] = (rb.emojis[emoji] || 0) + 1;
            rb.reactions += 1;
          }
        }
      }

      const reel = isReelMessage(msg);
      if (reel) {
        globalTotalReels += 1;
        if (isMe) {
          youCount++;
          globalReelsSent += 1;
        } else {
          friendCount++;
        }

        if (tsMs > 0) {
          const hour = dt.getHours();
          hourly[hour]++;
          daySet.add(Math.floor(tsMs / 86400000));
          const dateKey = toLocalDateKey(tsMs);
          const reelDay = dayBucket(dateKey);
          reelDay.reels += 1;
          reelDay.hours[hour] += 1;
          globalHourReels[hour] += 1;
          bumpCounter(globalDateReels, dateKey);
          if (isMe) {
            reelDay.sent += 1;
            reelDay.sendHours[hour] += 1;
            globalSendHour[hour] += 1;
            bumpCounter(globalSendDateReels, dateKey);
          }
        }

        const owner = decodeIgMojibake(msg.share?.original_content_owner || '').trim();
        if (owner) {
          creatorMap[owner] = (creatorMap[owner] || 0) + 1;
        }

        const shareText = decodeIgMojibake(msg.share?.share_text || msg.content || '');
        const tags = shareText.match(/#[a-zA-Z0-9_\u00c0-\u024e]+/g) || [];
        for (const t of tags) {
          const low = t.toLowerCase();
          hashtagMap[low] = (hashtagMap[low] || 0) + 1;
        }

        const link = msg.share?.link || msg.videos?.[0]?.uri || '';
        const shortcode = extractReelShortcode(link);

        if (ghostMessages.length < 200) {
          ghostMessages.push({
            id: `msg_${threadIdx}_${i}`,
            time: timeStr,
            timestampMs: tsMs,
            sender: isMe ? 'You' : sender,
            isMe,
            isReel: true,
            textOrUrl: link || shareText || 'Shared Reel',
            shortcode: shortcode || undefined,
            reelUrl: link || (shortcode ? `https://www.instagram.com/reel/${shortcode}/` : undefined),
            creator: owner ? `@${owner.replace(/^@/, '')}` : undefined,
            caption: shareText || undefined,
          });
        }
      } else if (msg.content && ghostMessages.length < 200) {
        const text = decodeIgMojibake(msg.content);
        if (text) {
          ghostMessages.push({
            id: `msg_${threadIdx}_${i}`,
            time: timeStr,
            timestampMs: tsMs,
            sender: isMe ? 'You' : sender,
            isMe,
            isReel: false,
            textOrUrl: text,
          });
        }
      }
    }

    // Emoji totals count every chat, even chats that never shared a Reel.
    for (const [emoji, count] of Object.entries(emojiMap)) {
      globalEmoji[emoji] = (globalEmoji[emoji] || 0) + count;
    }

    // Oldest-to-newest pass for fastest reaction/reply to a Reel.
    const chrono: ChronoMessage[] = [];
    for (const msg of bucket.messages) {
      const tsMs = Number(msg.timestamp_ms || 0);
      if (!(tsMs > 0)) continue;
      const sender = decodeIgMojibake(msg.sender_name || '').trim() || displayName;
      const isMe = sender.toLowerCase() === viewerLower;
      const text = decodeIgMojibake(msg.content || '').trim();
      const react = text.match(REACTED_TO_YOU_RE);
      const liked = Boolean(msg.fromHtml) && LIKED_MESSAGE_RE.test(text);
      const reactionEvent = Boolean(react || liked);
      const reel = !reactionEvent && isReelMessage(msg);
      chrono.push({
        isMe,
        sender,
        tsMs,
        isReel: reel,
        reactionEvent,
        emoji: react
          ? normalizeEmoji(decodeIgMojibake(react[1]))
          : liked
          ? '\u2764\uFE0F'
          : undefined,
        reelUrl: reel ? msg.share?.link || msg.videos?.[0]?.uri || undefined : undefined,
      });
    }
    chrono.sort((a, b) => a.tsMs - b.tsMs);

    let fastestThreadReaction: ReelReactionHighlight | null = null;
    // Replies to your own Reels win; replies to any Reel are the fallback.
    let fastestThreadReplyToMine: ReelReplyHighlight | null = null;
    let fastestThreadReplyAny: ReelReplyHighlight | null = null;
    const granularitySeconds = isHtmlThread ? 60 : 1;
    for (let i = 0; i < chrono.length; i++) {
      const cur = chrono[i];
      if (cur.reactionEvent) {
        // "Reacted X to your message" always points at the newest message of yours before it.
        for (let j = i - 1; j >= 0; j--) {
          const target = chrono[j];
          if (target.reactionEvent || !target.isMe) continue;
          if (target.isReel) {
            const seconds = (cur.tsMs - target.tsMs) / 1000;
            if (seconds >= 0 && seconds <= MAX_REACTION_WINDOW_SECONDS) {
              const reactionCandidate: ReelReactionHighlight = {
                seconds,
                granularitySeconds,
                emoji: cur.emoji || '\u2764\uFE0F',
                actor: cur.sender,
                friendName: displayName,
                reelUrl: target.reelUrl,
              };
              if (!fastestThreadReaction || seconds < fastestThreadReaction.seconds) {
                fastestThreadReaction = reactionCandidate;
              }
              const dayB = dayBucket(toLocalDateKey(cur.tsMs));
              if (!dayB.fastestReaction || seconds < dayB.fastestReaction.seconds) {
                dayB.fastestReaction = { ...reactionCandidate, tsMs: cur.tsMs };
              }
            }
          }
          break;
        }
        continue;
      }
      if (!cur.isReel) continue;
      // Fastest reply: the next message from a different person after a Reel.
      for (let j = i + 1; j < chrono.length; j++) {
        const next = chrono[j];
        if (next.reactionEvent || next.isMe === cur.isMe) continue;
        const seconds = (next.tsMs - cur.tsMs) / 1000;
        if (seconds >= 0 && seconds <= MAX_REACTION_WINDOW_SECONDS) {
          const candidate: ReelReplyHighlight = {
            seconds,
            granularitySeconds,
            actor: next.sender,
            friendName: displayName,
          };
          if (!fastestThreadReplyAny || seconds < fastestThreadReplyAny.seconds) {
            fastestThreadReplyAny = candidate;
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
    }
    const fastestThreadReply = fastestThreadReplyToMine ?? fastestThreadReplyAny;
    if (
      fastestThreadReaction &&
      (!fastestReelReaction || fastestThreadReaction.seconds < fastestReelReaction.seconds)
    ) {
      fastestReelReaction = fastestThreadReaction;
    }
    if (
      fastestThreadReply &&
      (!fastestReelReply || fastestThreadReply.seconds < fastestReelReply.seconds)
    ) {
      fastestReelReply = fastestThreadReply;
    }

    const totalReels = friendCount + youCount;
    if (totalReels === 0) continue;

    const { friendRatio, youRatio } = computeRatio(friendCount, totalReels);
    const streakStats = computeStreakStats(daySet, nowMs);
    const nightScore = computeNightScore(hourly, totalReels);
    const reflex = computeResponseReflex(turns);
    const { statusTag, primaryRole } = classifyArchetype(
      displayName,
      friendRatio,
      nightScore,
      streakStats.displayStreak,
      isGroup
    );

    const slug = displayName.toLowerCase().replace(/[^a-z0-9_]/g, '') || `thread_${threadIdx}`;
    const topCreators = Object.entries(creatorMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([handle, count], idx) => ({
        rank: idx + 1,
        handle: `@${handle.replace(/^@/, '')}`,
        count,
        tag: `${count} shared reel${count === 1 ? '' : 's'}`,
      }));

    const topHashtags = Object.entries(hashtagMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([tag, count]) => ({
        tag,
        count,
        pct: `${Math.min(100, Math.max(1, Math.round((count / totalReels) * 100)))}%`,
      }));

    const topReactions = Object.entries(emojiMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([emoji, count]) => ({ emoji, count }));

    friends.push({
      id: `${slug}_${threadIdx}`,
      rank: 0,
      name: displayName,
      handle: isGroup ? `${bucket.participants.length} members` : `@${slug}`,
      avatar: '',
      isGroup,
      participants: bucket.participants,
      totalReels,
      messagesScanned: sortedMsgs.length,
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
      nightDesc: `${nightScore}% of shared reels were exchanged between 11 PM and 4 AM across ${sortedMsgs.length.toLocaleString()} messages.`,
      primaryRole,
      statusTag,
      statusSubtitle: `${displayName.split(' ')[0]} sent ${friendCount.toLocaleString()} · You sent ${youCount.toLocaleString()}`,
      topGenre: topCreators[0]
        ? `Top creator ${topCreators[0].handle}`
        : topHashtags[0]
        ? `Top topic ${topHashtags[0].tag}`
        : `${sortedMsgs.length.toLocaleString()} messages parsed`,
      responseReflex: reflex ? reflex.label : null,
      responseMedianSeconds: reflex ? reflex.medianSeconds : null,
      fastestReelReplySeconds: fastestThreadReply ? fastestThreadReply.seconds : null,
      fastestReelReactionSeconds: fastestThreadReaction ? fastestThreadReaction.seconds : null,
      highlightDays,
      seenStatus: 'Archived JSON Export',
      unseenCount: 0,
      hourlyHistogram: hourly,
      reactions: topReactions,
      hashtags: topHashtags,
      audioTracks: [],
      creators: topCreators,
      ghostMessages,
      totalReelLikes: null,
      totalReelComments: null,
      hasOlder: false,
      scanComplete: true,
    });
  }

  friends.sort((a, b) => b.totalReels - a.totalReels || b.messagesScanned - a.messagesScanned);
  friends.forEach((f, idx) => {
    f.rank = idx + 1;
  });

  const emojiStats = Object.entries(globalEmoji)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 80)
    .map(([emoji, count]) => ({ emoji, count }));
  const totalReactions = Object.values(globalEmoji).reduce((sum, n) => sum + n, 0);
  const busiestDate = topCounter(globalDateReels);
  const sendDate = topCounter(globalSendDateReels);
  const highlights: ExportHighlights = {
    emojiStats,
    totalReactions,
    fastestReelReaction,
    fastestReelReply,
    busiestReelHour: topHourCounter(globalHourReels),
    busiestReelDate: busiestDate ? { date: busiestDate.key, count: busiestDate.count } : null,
    topSendHour: topHourCounter(globalSendHour),
    topSendDate: sendDate ? { date: sendDate.key, count: sendDate.count } : null,
    totalReels: globalTotalReels,
    reelsSent: globalReelsSent,
    reelsReceived: Math.max(0, globalTotalReels - globalReelsSent),
  };

  return {
    friends,
    detectedViewerName,
    filesProcessed: files.length,
    threadsMerged: mergedMap.size,
    highlights,
  };
}
