import type { FeedPost } from '../types/reel';

export interface FeedInsight {
  label: string;
  detail: string;
  tone: 'good' | 'warn' | 'neutral';
}

export interface FeedTheme {
  label: string;
  count: number;
}

export interface FeedPostRef {
  author: string;
  caption: string;
  likesText: string;
  likes: number;
}

export interface FeedScore {
  overall: number;
  grade: string;
  /** How many different creators show up in the sample (0-100). */
  variety: number;
  /** Freedom from one account taking over the feed (0-100). */
  balance: number;
  /** Typical like count on the posts that were read (0-100). */
  engagement: number;
  /** Mix of video and still posts (0-100, 100 = perfectly mixed). */
  formatMix: number;
  uniqueAuthors: number;
  topAuthor: string | null;
  /** Share of the sample belonging to the most frequent creator (0-1). */
  topAuthorShare: number;
  medianLikes: number | null;
  videoShare: number;
  /** How much of the sample was marked as sponsored (0-1). */
  sponsoredShare: number;
  /** Caption keyword buckets, most common first. */
  themes: FeedTheme[];
  bestPost: FeedPostRef | null;
  worstPost: FeedPostRef | null;
  confidence: 'low' | 'medium' | 'high';
  sampleSize: number;
  insights: FeedInsight[];
  recommendations: string[];
}

const clamp = (n: number, min = 0, max = 100) => Math.min(max, Math.max(min, n));

/** "12.3K likes" style text -> 12300. Returns null when there is no number. */
export function parseLikes(raw: string): number | null {
  const text = String(raw || '').trim().replace(/,/g, '');
  const match = text.match(/^(\d+(?:\.\d+)?)\s*([KMB])?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const suffix = (match[2] || '').toUpperCase();
  const scale = suffix === 'K' ? 1_000 : suffix === 'M' ? 1_000_000 : suffix === 'B' ? 1_000_000_000 : 1;
  return Math.round(value * scale);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function gradeFor(score: number): string {
  if (score >= 90) return 'A+';
  if (score >= 80) return 'A';
  if (score >= 70) return 'B';
  if (score >= 60) return 'C';
  if (score >= 50) return 'D';
  return 'E';
}

/**
 * Caption keyword buckets. Deliberately small and literal — the feed scanner can
 * only read text, so guessing themes beyond these words would be made up.
 */
const THEME_RULES: Array<{ label: string; words: RegExp }> = [
  { label: 'Comedy & memes', words: /\b(lol|lmao|meme|funny|joke|prank|comedy|skit|relatable)\b/i },
  { label: 'Fitness & sport', words: /\b(gym|workout|fitness|lift|training|football|cricket|match|run|athlete)\b/i },
  { label: 'Food', words: /\b(food|recipe|cook|eat|coffee|restaurant|biryani|snack|dessert)\b/i },
  { label: 'Music & dance', words: /\b(song|music|beat|dance|rap|album|concert|lyrics)\b/i },
  { label: 'Fashion & beauty', words: /\b(outfit|fashion|style|makeup|skincare|hair|look)\b/i },
  { label: 'Tech & gaming', words: /\b(tech|ai|coding|code|game|gaming|iphone|android|laptop|app)\b/i },
  { label: 'Travel', words: /\b(travel|trip|beach|mountain|flight|vacation|city|street)\b/i },
  { label: 'News & politics', words: /\b(news|politics|election|policy|government|war|protest)\b/i },
  { label: 'Motivation', words: /\b(motivation|mindset|discipline|success|grind|hustle|grow)\b/i },
];

export function themesFor(posts: FeedPost[]): FeedTheme[] {
  const counts = new Map<string, number>();
  for (const post of posts) {
    const caption = String(post.caption || '');
    if (!caption) continue;
    const hit = THEME_RULES.find((rule) => rule.words.test(caption));
    if (hit) counts.set(hit.label, (counts.get(hit.label) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);
}

export function isSponsoredPost(post: FeedPost): boolean {
  if (post.sponsored) return true;
  return /\b(sponsored|paid partnership|ad\b)/i.test(post.caption || '');
}

function asRef(post: FeedPost, likes: number): FeedPostRef {
  return {
    author: post.author,
    caption: post.caption,
    likesText: post.likesText,
    likes,
  };
}

/**
 * Scores the posts the feed scanner collected. Every number is derived from the
 * sample itself, so it stays honest: unreadable like counts simply fall back to
 * format/variety instead of inventing engagement.
 */
export function scoreFeed(posts: FeedPost[]): FeedScore {
  const sample = posts.filter((p) => p && p.author);
  const sampleSize = sample.length;

  const counts = new Map<string, number>();
  for (const post of sample) counts.set(post.author, (counts.get(post.author) || 0) + 1);

  const uniqueAuthors = counts.size;
  const sortedAuthors = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const topAuthor = sortedAuthors[0]?.[0] ?? null;
  const topAuthorShare = sampleSize > 0 ? (sortedAuthors[0]?.[1] || 0) / sampleSize : 0;

  const likeValues = sample.map((p) => parseLikes(p.likesText)).filter((n): n is number => n !== null);
  const medianLikes = median(likeValues);

  const videoCount = sample.filter((p) => p.hasVideo).length;
  const videoShare = sampleSize > 0 ? videoCount / sampleSize : 0;

  const variety = sampleSize === 0 ? 0 : clamp((uniqueAuthors / sampleSize) * 115);
  const balance = sampleSize === 0 ? 0 : clamp((1 - topAuthorShare) * 100 + 15);
  const engagement =
    medianLikes === null ? 0 : clamp((Math.log10(1 + medianLikes) / 4.5) * 100);
  const formatMix = sampleSize === 0 ? 0 : clamp(100 - Math.abs(videoShare - 0.5) * 100);

  // When like counts are hidden, engagement is dropped from the weighting rather
  // than counted as zero — the UI promises it is left out of the total.
  const engagementWeight = medianLikes === null ? 0 : 0.3;
  const weightSum = 0.3 + 0.25 + engagementWeight + 0.15;
  const overall = Math.round(
    (variety * 0.3 + balance * 0.25 + engagement * engagementWeight + formatMix * 0.15) / weightSum
  );

  const sponsoredCount = sample.filter(isSponsoredPost).length;
  const sponsoredShare = sampleSize > 0 ? sponsoredCount / sampleSize : 0;
  const themes = themesFor(sample);

  const ranked = sample
    .map((post) => ({ post, likes: parseLikes(post.likesText) }))
    .filter((entry): entry is { post: FeedPost; likes: number } => entry.likes !== null)
    .sort((a, b) => b.likes - a.likes);
  const bestPost = ranked.length ? asRef(ranked[0].post, ranked[0].likes) : null;
  const worstPost = ranked.length ? asRef(ranked[ranked.length - 1].post, ranked[ranked.length - 1].likes) : null;

  const confidence: FeedScore['confidence'] =
    sampleSize >= 20 ? 'high' : sampleSize >= 8 ? 'medium' : 'low';

  const insights: FeedInsight[] = [];
  const recommendations: string[] = [];

  if (sampleSize === 0) {
    insights.push({
      label: 'Nothing captured',
      detail: 'No posts could be read from the feed. Usually that means Instagram asked for a sign-in.',
      tone: 'warn',
    });
    recommendations.push('Sign in to Instagram again, then run the feed check once more.');
    return {
      overall: 0,
      grade: '—',
      variety: 0,
      balance: 0,
      engagement: 0,
      formatMix: 0,
      uniqueAuthors: 0,
      topAuthor: null,
      topAuthorShare: 0,
      medianLikes: null,
      videoShare: 0,
      sponsoredShare: 0,
      themes: [],
      bestPost: null,
      worstPost: null,
      confidence: 'low',
      sampleSize: 0,
      insights,
      recommendations,
    };
  }

  if (supportedAuthors(uniqueAuthors, sampleSize)) {
    insights.push({
      label: 'Wide creator mix',
      detail: `${uniqueAuthors} different accounts in ${sampleSize} posts — your algorithm is exploring, not looping.`,
      tone: 'good',
    });
  } else if (uniqueAuthors <= Math.max(3, sampleSize * 0.25)) {
    insights.push({
      label: 'Narrow creator loop',
      detail: `Only ${uniqueAuthors} accounts appear in ${sampleSize} posts. Expect repeats.`,
      tone: 'warn',
    });
    recommendations.push('Follow a handful of new creators in niches you never tap — it resets the loop.');
  }

  if (topAuthorShare >= 0.35) {
    insights.push({
      label: 'One account dominates',
      detail: `${topAuthor || 'One creator'} fills ${Math.round(topAuthorShare * 100)}% of this sample.`,
      tone: 'warn',
    });
    recommendations.push('Mute or “not interested” that account for a few days and re-check.');
  }

  if (medianLikes === null) {
    insights.push({
      label: 'Like counts hidden',
      detail: 'Instagram did not expose like counts in this sample, so engagement is left out of the score.',
      tone: 'neutral',
    });
  } else if (medianLikes >= 5000) {
    insights.push({
      label: 'High-engagement feed',
      detail: `The median post has about ${Math.round(medianLikes).toLocaleString()} likes.`,
      tone: 'good',
    });
  } else if (medianLikes <= 200) {
    insights.push({
      label: 'Quiet feed',
      detail: `The median post has about ${Math.round(medianLikes).toLocaleString()} likes — small accounts, tight circles.`,
      tone: 'neutral',
    });
  }

  if (videoShare >= 0.75) {
    insights.push({
      label: 'Almost all video',
      detail: `${Math.round(videoShare * 100)}% of the sample was video.`,
      tone: 'neutral',
    });
  } else if (videoShare <= 0.15) {
    insights.push({
      label: 'Almost all stills',
      detail: `${Math.round((1 - videoShare) * 100)}% of the sample was photos.`,
      tone: 'neutral',
    });
  }

  if (sponsoredShare >= 0.2) {
    insights.push({
      label: 'Ad-heavy feed',
      detail: `${Math.round(sponsoredShare * 100)}% of the sample was labelled sponsored.`,
      tone: 'warn',
    });
    recommendations.push('Tap “not interested” on the ads you scroll past — Instagram feeds them straight back.');
  }

  if (themes.length > 0) {
    const top = themes[0];
    const share = Math.round((top.count / sampleSize) * 100);
    insights.push({
      label: `Mostly ${top.label.toLowerCase()}`,
      detail: `${top.count} of ${sampleSize} captions fit “${top.label}” (${share}%).`,
      tone: share >= 70 ? 'warn' : 'neutral',
    });
  }

  if (confidence === 'low') {
    insights.push({
      label: 'Small sample',
      detail: `Only ${sampleSize} posts were read. Scroll once more for a steadier score.`,
      tone: 'neutral',
    });
    recommendations.push('Run the scan again and let it scroll further for a more reliable rating.');
  }

  if (recommendations.length === 0) {
    recommendations.push('This feed looks healthy — run it again after a week to see if the mix shifts.');
  }

  return {
    overall,
    grade: gradeFor(overall),
    variety,
    balance,
    engagement,
    formatMix,
    uniqueAuthors,
    topAuthor,
    topAuthorShare,
    medianLikes,
    videoShare,
    sponsoredShare,
    themes,
    bestPost,
    worstPost,
    confidence,
    sampleSize,
    insights,
    recommendations,
  };
}

function supportedAuthors(uniqueAuthors: number, sampleSize: number): boolean {
  return uniqueAuthors >= Math.max(8, sampleSize * 0.6);
}
