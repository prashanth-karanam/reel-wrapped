import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowUpRight,
  CalendarDays,
  Clock,
  Crown,
  Dices,
  ExternalLink,
  Flame,
  Gamepad2,
  Heart,
  RotateCw,
  Sparkles,
  Star,
  Trophy,
  Zap,
} from 'lucide-react';
import type { FriendDossier, GhostMessage } from '../types/reel';
import { buildAccountXp, type FriendXpInfo } from '../lib/xp';
import { Avatar } from './Avatar';
import bgAurora from '../assets/play/gr_aurora_01.svg';
import bgCyber from '../assets/play/gr_neon-cyberpunk_01.svg';
import bgSynth from '../assets/play/gr_synthwave_01.svg';
import bgGold from '../assets/play/gr_molten-gold_01.svg';
import bgGlacier from '../assets/play/gr_glacier-breath_02.svg';
import bgHolo from '../assets/play/gr_hologram_04.svg';
import decoSparkle04 from '../assets/play/deco_sparkle_tile-mixed-size_white_04_01.svg';
import decoSparkle02 from '../assets/play/deco_sparkle_tile-mixed-size_white_02_01.svg';
import decoBurst from '../assets/play/deco_sparkle_burst-8pt_white_02_01.svg';
import decoGlowOrb from '../assets/play/deco_glow_orb-wide_white_01.svg';
import decoSpeedLines from '../assets/play/deco_shine_speed-lines-diagonal_white_01_01.svg';
import xpGloss from '../assets/play/gr_xp-glossy_01.svg';
import fireLoop from '../assets/play/fx_fire_loop.json';
import phoenixDance from '../assets/play/fx_phoenix_dance.json';
import { Lottie } from 'lottie-react';

interface PlayViewProps {
  friends: FriendDossier[];
  username: string;
  avatar?: string;
}

type BannerThemeId = 'aurora' | 'cyber' | 'synthwave' | 'gold' | 'glacier' | 'holo' | 'phoenix';

interface BannerTheme {
  id: BannerThemeId;
  name: string;
  background: string;
  sparkles: string;
  accent: string;
  glowA: string;
  glowB: string;
}

const BANNER_THEMES: BannerTheme[] = [
  {
    id: 'aurora',
    name: 'Aurora',
    background: bgAurora,
    sparkles: decoSparkle04,
    accent: '#5eead4',
    glowA: '#00c9a7',
    glowB: '#6366f1',
  },
  {
    id: 'cyber',
    name: 'Cyber',
    background: bgCyber,
    sparkles: decoSparkle02,
    accent: '#22d3ee',
    glowA: '#f472b6',
    glowB: '#22d3ee',
  },
  {
    id: 'synthwave',
    name: 'Synthwave',
    background: bgSynth,
    sparkles: decoSparkle04,
    accent: '#fb7185',
    glowA: '#f97316',
    glowB: '#d946ef',
  },
  {
    id: 'gold',
    name: 'Molten Gold',
    background: bgGold,
    sparkles: decoBurst,
    accent: '#fbbf24',
    glowA: '#f59e0b',
    glowB: '#b45309',
  },
  {
    id: 'glacier',
    name: 'Glacier',
    background: bgGlacier,
    sparkles: decoSparkle02,
    accent: '#7dd3fc',
    glowA: '#38bdf8',
    glowB: '#818cf8',
  },
  {
    id: 'holo',
    name: 'Holo',
    background: bgHolo,
    sparkles: decoBurst,
    accent: '#e879f9',
    glowA: '#22d3ee',
    glowB: '#e879f9',
  },
  {
    id: 'phoenix',
    name: 'Phoenix',
    background: bgGold,
    sparkles: decoBurst,
    accent: '#f97316',
    glowA: '#f97316',
    glowB: '#fbbf24',
  },
];

const BANNER_THEME_KEY = 'rw_banner_theme_v1';

function readSavedTheme(): BannerThemeId {
  try {
    const saved = localStorage.getItem(BANNER_THEME_KEY);
    if (saved && BANNER_THEMES.some((t) => t.id === saved)) return saved as BannerThemeId;
  } catch {
    // private mode
  }
  return 'aurora';
}

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function formatShortDate(tsMs: number): string {
  if (!(tsMs > 0)) return '';
  return new Date(tsMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function codeFromUrl(url: string): string {
  const match = String(url || '').match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
  return match ? match[1] : '';
}

interface ReelEntry {
  key: string;
  friendId: string;
  friendName: string;
  creator: string;
  caption: string;
  code: string;
  url: string;
  time: string;
  timestampMs: number;
  /** How many different chats shared this reel. */
  shareCount: number;
}

function reelKeyOf(friend: FriendDossier, message: GhostMessage): string {
  return (
    message.shortcode ||
    codeFromUrl(message.reelUrl || '') ||
    codeFromUrl(message.textOrUrl || '') ||
    message.reelUrl ||
    `${friend.id}:${message.id}`
  );
}

function buildReelPool(friends: FriendDossier[]): ReelEntry[] {
  const counts = new Map<string, number>();
  for (const friend of friends || []) {
    for (const message of friend.ghostMessages || []) {
      if (!message.isReel) continue;
      const key = reelKeyOf(friend, message);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const seen = new Set<string>();
  const pool: ReelEntry[] = [];
  for (const friend of friends || []) {
    for (const message of friend.ghostMessages || []) {
      if (!message.isReel) continue;
      const key = reelKeyOf(friend, message);
      if (seen.has(key)) continue;
      seen.add(key);
      const code =
        message.shortcode ||
        codeFromUrl(message.reelUrl || '') ||
        codeFromUrl(message.textOrUrl || '') ||
        '';
      const url =
        message.reelUrl || (code ? `https://www.instagram.com/reel/${code}/` : '');
      pool.push({
        key,
        friendId: friend.id,
        friendName: friend.name,
        creator: (message.creator || '').replace(/^@/, ''),
        caption: (message.caption || '').replace(/\s+/g, ' ').trim(),
        code,
        url,
        time: message.time || '',
        timestampMs: Number(message.timestampMs) || 0,
        shareCount: counts.get(key) || 1,
      });
    }
  }
  return pool;
}

function pickRandomReels(pool: ReelEntry[], count: number): ReelEntry[] {
  if (pool.length === 0) return [];
  const copy = [...pool];
  const picked: ReelEntry[] = [];
  while (picked.length < count) {
    if (copy.length === 0) copy.push(...pool);
    const index = Math.floor(Math.random() * copy.length);
    picked.push(copy.splice(index, 1)[0]);
  }
  return picked;
}

function buildEmojiPool(friends: FriendDossier[]): Array<{ emoji: string; count: number }> {
  const counts = new Map<string, number>();
  for (const friend of friends || []) {
    for (const reaction of friend.reactions || []) {
      if (!reaction?.emoji) continue;
      const count = Number(reaction.count) || 0;
      if (count <= 0) continue;
      counts.set(reaction.emoji, (counts.get(reaction.emoji) || 0) + count);
    }
  }
  return Array.from(counts.entries())
    .map(([emoji, count]) => ({ emoji, count }))
    .sort((a, b) => b.count - a.count);
}

function xpLevelBadge(level: number): string {
  if (level >= 15) return 'from-fuchsia-500 via-rose-500 to-amber-400';
  if (level >= 10) return 'from-amber-400 via-rose-500 to-fuchsia-500';
  if (level >= 6) return 'from-rose-500 via-fuchsia-500 to-indigo-500';
  if (level >= 3) return 'from-cyan-500 via-sky-500 to-indigo-500';
  return 'from-slate-600 via-slate-700 to-slate-800';
}

function XpBar({ info, light = false }: { info: { progress: number; xpIntoLevel: number; xpForNext: number }; light?: boolean }) {
  const width = Math.max(info.progress > 0 ? 4 : 0, Math.round(info.progress * 100));
  return (
    <div className={light ? 'pb-xp-track' : 'pb-xp-track pb-xp-track-light'}>
      <div
        className="pb-xp-fill"
        style={{
          width: `${width}%`,
          backgroundImage: `url("${xpGloss}")`,
        }}
      />
    </div>
  );
}

function Banner({ account, username, avatar }: { account: ReturnType<typeof buildAccountXp>; username: string; avatar?: string }) {
  const [themeId, setThemeId] = useState<BannerThemeId>(readSavedTheme);
  const theme = BANNER_THEMES.find((t) => t.id === themeId) || BANNER_THEMES[0];

  const chooseTheme = (id: BannerThemeId) => {
    setThemeId(id);
    try {
      localStorage.setItem(BANNER_THEME_KEY, id);
    } catch {
      // private mode
    }
  };

  return (
    <section className="space-y-3">
      <div
        className="pb-banner"
        style={
          {
            backgroundImage: `linear-gradient(180deg, rgba(2, 6, 23, 0.58), rgba(2, 6, 23, 0.9)), url("${theme.background}")`,
            '--pb-accent': theme.accent,
            '--pb-glow-a': theme.glowA,
            '--pb-glow-b': theme.glowB,
          } as CSSProperties
        }
      >
        <div
          className="pb-sparkles"
          style={{ backgroundImage: `url("${theme.sparkles}")` }}
          aria-hidden="true"
        />
        <div className="pb-orb pb-orb-1" aria-hidden="true" />
        <div className="pb-orb pb-orb-2" aria-hidden="true" />
        <div className="pb-sheen" aria-hidden="true" />

        <div
          className="pb-lottie"
          aria-hidden="true"
          style={{ mixBlendMode: 'screen', opacity: theme.id === 'phoenix' ? 0.85 : 0.55 }}
        >
          <Lottie
            src={theme.id === 'phoenix' ? phoenixDance : fireLoop}
            loop
            autoplay
            style={{ width: '100%', height: '100%' }}
          />
        </div>

        <div className="relative z-10 p-5 sm:p-7">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4 min-w-0">
              <div className="relative shrink-0">
                <div className="absolute -inset-1 rounded-full opacity-70 blur-md" style={{ background: theme.accent }} aria-hidden="true" />
                <div className="relative rounded-full p-0.5" style={{ background: `linear-gradient(135deg, ${theme.accent}, rgba(255,255,255,0.85))` }}>
                  <Avatar
                    src={avatar}
                    name={username.replace(/^@/, '') || 'You'}
                    size="lg"
                  />
                </div>
                <img
                  src={decoBurst}
                  alt=""
                  aria-hidden="true"
                  className="absolute -right-1 -bottom-1 w-5 h-5 opacity-90"
                />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-black/35 border border-white/20 px-2.5 py-1 text-[11px] font-mono font-bold text-white/90 backdrop-blur-sm">
                    <Star className="w-3 h-3" style={{ color: theme.accent }} />
                    LEVEL {account.level}
                  </span>
                  <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-white/85">
                    {account.title}
                  </span>
                </div>
                <h2 className="mt-1.5 text-xl sm:text-2xl font-display font-extrabold text-white truncate drop-shadow-sm">
                  {username.replace(/^@/, '') || 'Your profile'}
                </h2>
                <p className="text-xs text-white/80 mt-0.5">
                  {account.xp.toLocaleString()} total XP · {account.friends.length} chat{account.friends.length === 1 ? '' : 's'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 sm:gap-3 shrink-0">
              <div className="rounded-2xl bg-black/30 border border-white/15 px-3 py-2.5 backdrop-blur-sm text-center">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-white/60">Reels</div>
                <div className="text-base font-display font-extrabold text-white tabular-nums">{account.totalReels.toLocaleString()}</div>
              </div>
              <div className="rounded-2xl bg-black/30 border border-white/15 px-3 py-2.5 backdrop-blur-sm text-center">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-white/60">Best streak</div>
                <div className="text-base font-display font-extrabold text-white tabular-nums">{account.bestStreak}d</div>
              </div>
              <div className="rounded-2xl bg-black/30 border border-white/15 px-3 py-2.5 backdrop-blur-sm text-center">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-white/60">Title</div>
                <div className="text-base font-display font-extrabold text-white truncate">Lv {account.level}</div>
              </div>
            </div>
          </div>

          <div className="mt-5 max-w-xl">
            <div className="flex items-center justify-between text-[11px] font-mono text-white/80 mb-1.5">
              <span>{account.xpIntoLevel.toLocaleString()} / {account.xpForNext.toLocaleString()} XP to next level</span>
              <span>{Math.round(account.progress * 100)}%</span>
            </div>
            <XpBar info={account} light />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold text-slate-500 mr-1">Banner theme</span>
        {BANNER_THEMES.map((item) => {
          const active = item.id === theme.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => chooseTheme(item.id)}
              className={`px-3 py-1.5 rounded-full border text-[11px] font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 ${
                active
                  ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                  : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              <span
                className="w-3 h-3 rounded-full border border-white/60 shrink-0"
                style={{ background: `linear-gradient(135deg, ${item.glowA}, ${item.accent}, ${item.glowB})` }}
              />
              {item.name}
            </button>
          );
        })}
        <span className="text-[10px] text-slate-400 ml-auto">CC0 art + free Lottie (Lottie Simple)</span>
      </div>
    </section>
  );
}

function TodayInfo({
  friends,
  account,
  pool,
}: {
  friends: FriendDossier[];
  account: ReturnType<typeof buildAccountXp>;
  pool: ReelEntry[];
}) {
  const now = new Date();
  const dayKey = localDayKey(now);
  const seed = hashString(dayKey + '|' + friends.length);
  const xpFriends = account.friends;
  const luckyFriend: FriendXpInfo | null =
    xpFriends.length > 0 ? xpFriends[seed % xpFriends.length] : null;

  const emojis = useMemo(() => buildEmojiPool(friends), [friends]);
  const topEmojis = emojis.slice(0, 12);
  const luckyEmoji = topEmojis.length > 0 ? topEmojis[seed % topEmojis.length] : null;

  const sameDayReels = useMemo(
    () =>
      pool.filter((reel) => {
        if (!(reel.timestampMs > 0)) return false;
        const date = new Date(reel.timestampMs);
        return date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
      }),
    [pool, now.getMonth(), now.getDate()]
  );
  const throwback =
    sameDayReels.length > 0
      ? sameDayReels[seed % sameDayReels.length]
      : pool.length > 0
      ? pool[seed % pool.length]
      : null;

  const dateLabel = now.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });

  return (
    <section className="bg-white border border-slate-200 rounded-3xl p-5 sm:p-6 space-y-4" aria-label="Today's info">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-rose-500 to-orange-400 text-white flex items-center justify-center shadow-sm">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-display font-extrabold text-slate-900 text-base">Today&apos;s Info</h3>
            <p className="text-[11px] text-slate-500">Your daily reel snapshot · {dateLabel}</p>
          </div>
        </div>
        <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-400">
          <CalendarDays className="w-3.5 h-3.5" />
          {dayKey}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <Heart className="w-3.5 h-3.5 text-rose-500" />
            Lucky friend
          </div>
          {luckyFriend ? (
            <>
              <div className="mt-3 flex items-center gap-2.5 min-w-0">
                <Avatar src={luckyFriend.avatar} name={luckyFriend.name} size="md" />
                <div className="min-w-0">
                  <div className="text-sm font-display font-bold text-slate-900 truncate">{luckyFriend.name}</div>
                  <div className="text-[11px] text-slate-500 truncate">
                    Lv {luckyFriend.level} · {luckyFriend.title}
                  </div>
                </div>
              </div>
              <div className="mt-3 text-[11px] text-slate-500">
                {luckyFriend.totalReels.toLocaleString()} reels shared
              </div>
            </>
          ) : (
            <p className="mt-3 text-xs text-slate-400">Import a chat to unlock.</p>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <Zap className="w-3.5 h-3.5 text-amber-500" />
            Lucky emoji
          </div>
          <div className="mt-3 flex items-end gap-3">
            <span className="text-4xl leading-none">{luckyEmoji?.emoji || '❤️'}</span>
            <div className="text-[11px] text-slate-500 leading-snug">
              {luckyEmoji ? (
                <>
                  <span className="font-mono font-semibold text-slate-700">{luckyEmoji.count.toLocaleString()}</span> reactions in your chats
                </>
              ) : (
                'No reactions found yet.'
              )}
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <Clock className="w-3.5 h-3.5 text-sky-500" />
            On this day
          </div>
          <div className="mt-3 text-3xl font-display font-extrabold text-slate-900 tabular-nums">
            {sameDayReels.length.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            reel{sameDayReels.length === 1 ? '' : 's'} shared on this date across your chats
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <RotateCw className="w-3.5 h-3.5 text-fuchsia-500" />
            {sameDayReels.length > 0 ? 'Throwback reel' : 'Random memory'}
          </div>
          {throwback ? (
            <>
              <div className="mt-3 text-sm font-semibold text-slate-900 truncate">
                {throwback.creator ? `@${throwback.creator}` : throwback.code || 'Shared reel'}
              </div>
              <p className="mt-0.5 text-[11px] text-slate-600 line-clamp-2 min-h-[2.2em]">
                {throwback.caption || `Shared by ${throwback.friendName}`}
              </p>
              <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-slate-400 font-mono">
                <span className="truncate">
                  {throwback.friendName}
                  {throwback.timestampMs > 0 ? ` · ${formatShortDate(throwback.timestampMs)}` : ''}
                </span>
                {throwback.url && (
                  <a
                    href={throwback.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-rose-600 hover:text-rose-700 font-semibold shrink-0"
                  >
                    Open
                    <ArrowUpRight className="w-3 h-3" />
                  </a>
                )}
              </div>
            </>
          ) : (
            <p className="mt-3 text-xs text-slate-400">No shared reels yet.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function ReelSlot({ pool }: { pool: ReelEntry[] }) {
  const [picks, setPicks] = useState<ReelEntry[]>([]);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<ReelEntry | null>(null);
  const [jackpot, setJackpot] = useState(false);
  const [spins, setSpins] = useState(0);
  const intervalRef = useRef<number | null>(null);
  const timeoutRef = useRef<number | null>(null);

  const clearTimers = () => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  };

  useEffect(() => {
    if (picks.length === 0 && !spinning && pool.length > 0) {
      setPicks(pickRandomReels(pool, 3));
    }
    // Only seed the first view; spins set their own picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pool.length]);

  useEffect(() => clearTimers, []);

  const spin = () => {
    if (spinning || pool.length === 0) return;
    setSpinning(true);
    setResult(null);
    setJackpot(false);
    clearTimers();
    intervalRef.current = window.setInterval(() => {
      setPicks(pickRandomReels(pool, 3));
    }, 85);
    timeoutRef.current = window.setTimeout(() => {
      clearTimers();
      const finalPicks = pickRandomReels(pool, 3);
      setPicks(finalPicks);
      setSpinning(false);
      setSpins((n) => n + 1);
      const winner = finalPicks[1] || finalPicks[0] || null;
      setResult(winner);
      setJackpot(Boolean(winner && winner.shareCount >= 2));
    }, 1250);
  };

  return (
    <section
      className="relative overflow-hidden rounded-3xl border border-slate-800 bg-slate-950 text-white p-5 sm:p-6 flex flex-col"
      aria-label="Reel slot machine"
    >
      <div
        className="absolute inset-0 opacity-30 pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(180deg, rgba(2,6,23,0.2), rgba(2,6,23,0.92)), url("${decoSpeedLines}")`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
        }}
        aria-hidden="true"
      />
      <div
        className="absolute -top-20 -right-20 w-64 h-64 rounded-full blur-3xl opacity-25 pointer-events-none"
        style={{ backgroundImage: `url("${decoGlowOrb}")`, backgroundSize: 'cover' }}
        aria-hidden="true"
      />

      <div className="relative z-10 flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-rose-500 via-fuchsia-500 to-amber-400 text-white flex items-center justify-center shadow-lg shadow-rose-500/20">
            <Dices className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-display font-extrabold text-base">Reel Slot</h3>
            <p className="text-[11px] text-slate-400">
              Pull a random reel from your chats. Shared in 2+ chats = JACKPOT.
            </p>
          </div>
        </div>
        <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[10px] font-mono text-slate-300">
          <Gamepad2 className="w-3 h-3" />
          {spins} spin{spins === 1 ? '' : 's'}
        </span>
      </div>

      <div className="relative z-10 grid grid-cols-3 gap-2 sm:gap-3 mt-5">
        {[0, 1, 2].map((slotIndex) => {
          const pick = picks[slotIndex] || null;
          const isWinner = Boolean(result && pick && result.key === pick.key && slotIndex === 1 && !spinning);
          return (
            <div
              key={slotIndex}
              className={`pb-slot-card p-2.5 sm:p-3 flex flex-col justify-between ${
                spinning ? 'is-spinning' : ''
              } ${isWinner ? 'is-win' : ''}`}
            >
              {pick ? (
                <>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-mono text-slate-400 truncate">
                      {pick.creator ? `@${pick.creator}` : 'Reel'}
                    </span>
                    {pick.shareCount >= 2 && (
                      <span className="text-[9px] font-bold text-amber-300 shrink-0">×{pick.shareCount}</span>
                    )}
                  </div>
                  <div className="my-2 flex items-center justify-center">
                    <div className="w-10 h-14 rounded-lg bg-gradient-to-b from-slate-700 to-slate-900 border border-white/10 flex items-center justify-center">
                      <Flame className="w-4 h-4 text-rose-400" />
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-300 leading-snug line-clamp-2 min-h-[2.2em]">
                    {pick.caption || `Shared by ${pick.friendName}`}
                  </div>
                  <div className="mt-2 text-[9px] font-mono text-slate-500 truncate">
                    {pick.friendName}
                  </div>
                </>
              ) : (
                <div className="h-full min-h-[128px] flex items-center justify-center text-center text-[11px] text-slate-500">
                  {pool.length === 0 ? 'No reels yet' : 'Tap spin'}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {result && !spinning && (
        <div className="relative z-10 mt-4 flex flex-wrap items-center gap-2 animate-pop">
          {jackpot ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-400 text-slate-950 px-2.5 py-1 text-[11px] font-extrabold shadow-lg shadow-amber-400/25">
              <Crown className="w-3.5 h-3.5" />
              JACKPOT · SHARED BY {result.shareCount} CHATS
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-white/10 border border-white/10 px-2.5 py-1 text-[11px] font-semibold text-slate-200">
              <Sparkles className="w-3.5 h-3.5 text-rose-300" />
              {result.creator ? `@${result.creator}` : 'A shared reel'}
            </span>
          )}
          {result.url && (
            <a
              href={result.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-white/80 hover:text-white underline underline-offset-2"
            >
              Open reel
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      )}

      <div className="relative z-10 mt-auto pt-5 flex items-center gap-3">
        <button
          type="button"
          disabled={spinning || pool.length === 0}
          onClick={spin}
          className="px-5 py-3 rounded-2xl brand-gradient text-white text-sm font-display font-extrabold inline-flex items-center gap-2 shadow-lg shadow-rose-600/20 disabled:opacity-50 cursor-pointer active:scale-[0.97] transition-transform"
        >
          <Dices className={`w-4 h-4 ${spinning ? 'animate-spin' : ''}`} />
          {spinning ? 'Spinning…' : 'SPIN'}
        </button>
        <span className="text-[11px] text-slate-400">
          {pool.length.toLocaleString()} reel{pool.length === 1 ? '' : 's'} in the machine
        </span>
      </div>
    </section>
  );
}

function FriendLevels({ account }: { account: ReturnType<typeof buildAccountXp> }) {
  const list = account.friends.slice(0, 8);
  return (
    <section className="bg-white border border-slate-200 rounded-3xl p-5 sm:p-6 flex flex-col" aria-label="Friendship levels">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-amber-400 to-rose-500 text-white flex items-center justify-center shadow-sm">
            <Trophy className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-display font-extrabold text-slate-900 text-base">Friendship Levels</h3>
            <p className="text-[11px] text-slate-500">
              10 XP per reel · 1 per message · 2 per reaction · 15 per streak day
            </p>
          </div>
        </div>
      </div>

      {list.length === 0 ? (
        <p className="mt-6 text-sm text-slate-400">Import chats to start earning XP.</p>
      ) : (
        <div className="mt-4 space-y-2.5">
          {list.map((friend, index) => (
            <div key={friend.id} className="flex items-center gap-3 rounded-2xl border border-slate-100 bg-slate-50/70 px-3 py-2.5">
              <span className="w-5 text-center text-[11px] font-mono font-bold text-slate-400 shrink-0">
                {index + 1}
              </span>
              <Avatar src={friend.avatar} name={friend.name} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-display font-bold text-slate-900 truncate">{friend.name}</span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full bg-gradient-to-r ${xpLevelBadge(friend.level)} px-2 py-0.5 text-[10px] font-mono font-bold text-white shrink-0`}
                  >
                    Lv {friend.level}
                  </span>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500 truncate">{friend.title}</div>
                <div className="mt-1.5">
                  <XpBar info={friend} />
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] font-mono text-slate-400">
                  <span>{friend.xp.toLocaleString()} XP</span>
                  <span>{friend.xpIntoLevel.toLocaleString()}/{friend.xpForNext.toLocaleString()}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {account.friends.length > list.length && (
        <p className="mt-3 text-[11px] text-slate-400">
          Showing top {list.length} of {account.friends.length} chats.
        </p>
      )}
    </section>
  );
}

export function PlayView({ friends, username, avatar }: PlayViewProps) {
  const account = useMemo(() => buildAccountXp(friends), [friends]);
  const pool = useMemo(() => buildReelPool(friends), [friends]);

  if (!friends || friends.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-600">
        Import chats or activity data to unlock XP, Reel Slot and Today&apos;s Info.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Banner account={account} username={username} avatar={avatar} />
      <TodayInfo friends={friends} account={account} pool={pool} />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <ReelSlot pool={pool} />
        <FriendLevels account={account} />
      </div>
    </div>
  );
}
