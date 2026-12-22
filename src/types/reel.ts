export type FilterType = 'all' | 'peers' | 'groups' | 'streak' | 'night' | 'balanced';

export type SortField = 'totalReels' | 'streak' | 'nightScore';

export type StoryTheme = 'sunset' | 'midnight' | 'cyber' | 'gold' | 'receipt' | 'facts';

export interface EmojiStat {
  emoji: string;
  count: number;
}

export interface ReelReactionHighlight {
  seconds: number;
  /** 60 for HTML exports (minute labels), 1 for JSON exports (millisecond stamps). */
  granularitySeconds?: number;
  emoji: string;
  actor: string;
  friendName: string;
  reelUrl?: string;
}

export interface ReelReplyHighlight {
  seconds: number;
  granularitySeconds?: number;
  actor: string;
  friendName: string;
}

export interface TimedReelReactionHighlight extends ReelReactionHighlight {
  /** Local event time, used for time-range filtering. */
  tsMs: number;
}

export interface TimedReelReplyHighlight extends ReelReplyHighlight {
  tsMs: number;
}

/** Per-day highlight counters so any time range can be recomputed quickly. */
export interface HighlightDayBucket {
  reels: number;
  sent: number;
  reactions: number;
  emojis: Record<string, number>;
  watched: number;
  /** Reels shared per hour (24 entries). */
  hours: number[];
  /** Reels you sent per hour (24 entries). */
  sendHours: number[];
  fastestReaction: TimedReelReactionHighlight | null;
  fastestReply: TimedReelReplyHighlight | null;
}

export interface HighlightTimeline {
  days: Record<string, HighlightDayBucket>;
  /** True when day buckets carry full per-emoji reaction counts. */
  hasReactionDays: boolean;
  /** True when day buckets carry fastest reaction/reply events. */
  hasFastestDays: boolean;
}

export type HighlightRangePreset = 'all' | 'week' | 'month' | 'custom';

export interface HighlightRangeSelection {
  preset: HighlightRangePreset;
  /** YYYY-MM-DD, used when preset is 'custom'. */
  from?: string;
  to?: string;
}

/** Reels watched, read from the export's videos_watched file or Watch history. */
export interface WatchHistoryRecord {
  totalWatched: number;
  reelsWatched: number;
  /** Local date key -> reels watched on that day. */
  days: Record<string, number>;
  firstDate?: string;
  lastDate?: string;
  updatedAt: number;
  source: 'export_zip' | 'live_scan';
  items?: Array<{
    code?: string;
    author?: string;
    title?: string;
    link?: string;
    time?: string;
    timestampMs?: number;
  }>;
}

/** Whole-export highlights computed once from every chat in the ZIP. */
export interface ExportHighlights {
  /** Emoji reaction totals across all chats, highest first (capped list). */
  emojiStats: EmojiStat[];
  totalReactions: number;
  fastestReelReaction: ReelReactionHighlight | null;
  fastestReelReply: ReelReplyHighlight | null;
  busiestReelHour: { hour: number; count: number } | null;
  busiestReelDate: { date: string; count: number } | null;
  topSendHour: { hour: number; count: number } | null;
  topSendDate: { date: string; count: number } | null;
  totalReels: number;
  reelsSent: number;
  /** Reels shared with you (total minus sent). */
  reelsReceived?: number;
  /** Reels watched from watch history / videos watched, when available. */
  reelsWatched?: number;
  /** Liked reels count, when available. */
  reelsLiked?: number;
  /** Messages scanned, for all-time totals. */
  totalMessages?: number;
}

export interface HashtagStat {
  tag: string;
  count: number;
  pct: string;
}

export interface CreatorStat {
  rank: number;
  handle: string;
  count: number;
  tag: string;
  avatar?: string;
}

export interface AiDossierAnalysis {
  text: string;
  style: 'roast' | 'diagnosis' | 'wholesome';
  source: 'gemini' | 'local';
  timestamp: number;
}

export interface AudioStat {
  title: string;
  artist: string;
  count: number;
}

export interface GhostMessage {
  id: string;
  time: string;
  timestampMs: number;
  sender: string;
  isMe: boolean;
  isReel: boolean;
  textOrUrl: string;
  shortcode?: string;
  reelUrl?: string;
  videoUrl?: string;
  creator?: string;
  caption?: string;
}

export interface FriendDossier {
  id: string;
  threadId?: string;
  rank: number;
  name: string;
  handle: string;
  avatar: string;
  isGroup: boolean;
  participants: string[];
  totalReels: number;
  messagesScanned: number;
  friendCount: number;
  youCount: number;
  friendRatio: number;
  youRatio: number;
  streak: number;
  activeStreak: number;
  bestStreak: number;
  streakLabel: string;
  nightScore: number;
  nightTitle: string;
  nightDesc: string;
  primaryRole: string;
  statusTag: string;
  statusSubtitle: string;
  topGenre: string;
  responseReflex: string | null;
  responseMedianSeconds: number | null;
  /** Fastest reply message after a shared Reel in this chat, in seconds. */
  fastestReelReplySeconds?: number | null;
  /** Fastest emoji reaction on one of your Reels in this chat, in seconds. */
  fastestReelReactionSeconds?: number | null;
  /** Per-day highlight counters for time-range filtering. */
  highlightDays?: Record<string, HighlightDayBucket>;
  /** Per-hour count of reels you sent in this chat (24 entries). */
  youHourlyHistogram?: number[];
  /** Local date key -> reels shared in this chat on that day. */
  reelDateCounts?: Record<string, number>;
  /** Local date key -> reels you sent in this chat on that day. */
  youDateCounts?: Record<string, number>;
  seenStatus: string;
  unseenCount: number;
  hourlyHistogram: number[];
  reactions: EmojiStat[];
  hashtags: HashtagStat[];
  audioTracks: AudioStat[];
  creators: CreatorStat[];
  ghostMessages: GhostMessage[];
  totalReelLikes: number | null;
  totalReelComments: number | null;
  slideThreadId?: string;
  historyCursorVer?: number;
  oldestCursor?: string | null;
  hasOlder?: boolean;
  scanComplete?: boolean;
  aiAnalysis?: AiDossierAnalysis | null;
}

export interface CachedThreadArchive {
  threadKey: string;
  viewerPk: string;
  slideThreadId?: string;
  endCursor?: string | null;
  hasOlder: boolean;
  historyCursorVer: number;
  fbidToPk?: Record<string, string>;
  users?: Array<{ pk: string; username: string; full_name: string; profile_pic_url: string }>;
  items: any[];
  updatedAt: number;
}

export interface FeedPost {
  author: string;
  caption: string;
  likesText: string;
  hasVideo: boolean;
  /** Instagram shortcode from the post link, used to dedupe and deep-link. */
  code?: string;
  /** True when the post carried a Sponsored / Paid partnership label. */
  sponsored?: boolean;
}

export interface FeedScanRecord {
  posts: FeedPost[];
  scrolls: number;
  /** How many reels the user asked to check for this scan. */
  requestedCount?: number;
  scannedAt: number;
  /** Wall-clock time the native scanner took, when it reported one. */
  tookMs?: number;
  score: import('../lib/feedScoring').FeedScore;
}

export interface CommentSample {
  author: string;
  text: string;
  likes: number;
}

/**
 * Result of reading comment sections on the viewer's own recent posts. Instagram
 * exposes no all-time "likes on my comments" total, so this only covers the
 * posts the app was allowed to open.
 */
export interface CommentCheckRecord {
  scannedAt: number;
  viewer: string;
  mode?: 'activity' | 'posts';
  postsRead: number;
  commentSectionsRead: number;
  commentsRead: number;
  ownComments: number;
  ownCommentLikes: number;
  ownTopComment: CommentSample | null;
  topComments: CommentSample[];
  medianCommentLikes: number | null;
  posts: Array<{ code: string; author: string; commentCount: number; likeCount: number }>;
}

export interface AccountVault {
  accountKey: string;
  username: string;
  source: 'demo' | 'json_import' | 'live_session';
  updatedAt: number;
  detectedViewerName?: string;
  /** Signed-in user's own profile picture (proxied), shown in the header. */
  viewerAvatar?: string;
  /** How many inbox threads have been pulled into this vault so far. */
  scanOffset?: number;
  /** Total threads Instagram returned for this inbox, when known. */
  totalThreads?: number;
  /** True while Instagram still has conversations we have not loaded yet. */
  hasMoreThreads?: boolean;
  /** When an automatic reel scan last ran, used to space scans out. */
  lastScanAt?: number;
  /** Last feed check result (rating + the posts it read). */
  feedScan?: FeedScanRecord | null;
  /** Last comment-likes check on the viewer's own recent posts. */
  commentCheck?: CommentCheckRecord | null;
  /** Whole-export highlights from an imported export ZIP. */
  highlights?: ExportHighlights;
  /** Reels watched from watch history (live scan) or videos_watched (export). */
  watchHistory?: WatchHistoryRecord | null;
  friends: FriendDossier[];
  /** Followers list fetched from Instagram when logged in (for follow check). */
  followers?: FollowUser[];
  /** Following list fetched from Instagram when logged in (for follow check). */
  following?: FollowUser[];
  /** Completeness and expected counts for the cached follow check lists. */
  followCheckMeta?: {
    followersComplete?: boolean;
    followingComplete?: boolean;
    expectedFollowers?: number;
    expectedFollowing?: number;
    followersNextMaxId?: string;
    followingNextMaxId?: string;
    updatedAt?: number;
  } | null;
}

export interface FollowUser {
  username: string;
  fullName: string;
  avatar?: string;
  pk?: string;
}

export interface FollowCheckProgress {
  stage: 'opening' | 'followers' | 'following' | 'comparing' | 'done' | 'error';
  detail: string;
  followersLoaded: number;
  followingLoaded: number;
  expectedFollowers?: number;
  expectedFollowing?: number;
  followersComplete?: boolean;
  followingComplete?: boolean;
  page?: number;
}

export interface GlobalStats {
  totalReels: number;
  totalMessages: number;
  maxStreak: number;
  peakHour24: number;
  peakHourLabel: string;
  topHashtag: string | null;
  totalThreads: number;
}
