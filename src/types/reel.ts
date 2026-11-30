export type FilterType = 'all' | 'peers' | 'groups' | 'streak' | 'night' | 'balanced';

export type SortField = 'totalReels' | 'streak' | 'nightScore';

export type StoryTheme = 'sunset' | 'midnight' | 'cyber' | 'gold' | 'receipt' | 'facts';

export interface EmojiStat {
  emoji: string;
  count: number;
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
  oldestCursor?: string | null;
  hasOlder?: boolean;
  scanComplete?: boolean;
  aiAnalysis?: AiDossierAnalysis | null;
}

export interface AccountVault {
  accountKey: string;
  username: string;
  source: 'demo' | 'json_import' | 'live_session';
  updatedAt: number;
  detectedViewerName?: string;
  friends: FriendDossier[];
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
