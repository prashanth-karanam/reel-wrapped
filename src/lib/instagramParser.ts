import type { FriendDossier, GhostMessage } from '../types/reel';
import { decodeIgMojibake, extractReelShortcode } from './mojibake';
import {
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

    const sortedMsgs = [...bucket.messages].sort(
      (a, b) => Number(b.timestamp_ms || 0) - Number(a.timestamp_ms || 0)
    );

    for (let i = 0; i < sortedMsgs.length; i++) {
      const msg = sortedMsgs[i];
      const sender = decodeIgMojibake(msg.sender_name || '').trim() || displayName;
      const isMe = sender.toLowerCase() === viewerLower;
      const tsMs = Number(msg.timestamp_ms || 0);
      const dt = tsMs > 0 ? new Date(tsMs) : new Date(nowMs);
      const timeStr = dt.toTimeString().slice(0, 5);

      if (tsMs > 0) {
        turns.push({ isMe, timestampMs: tsMs });
      }

      if (Array.isArray(msg.reactions)) {
        for (const r of msg.reactions) {
          const emoji = decodeIgMojibake(r.reaction || '').trim();
          if (emoji) {
            emojiMap[emoji] = (emojiMap[emoji] || 0) + 1;
          }
        }
      }

      const reel = isReelMessage(msg);
      if (reel) {
        if (isMe) youCount++;
        else friendCount++;

        if (tsMs > 0) {
          hourly[dt.getHours()]++;
          daySet.add(Math.floor(tsMs / 86400000));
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

  return {
    friends,
    detectedViewerName,
    filesProcessed: files.length,
    threadsMerged: mergedMap.size,
  };
}
