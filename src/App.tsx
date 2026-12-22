import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Database,
  Eye,
  Gamepad2,
  HelpCircle,
  Image as ImageIcon,
  LayoutGrid,
  LogIn,
  RefreshCw,
  Rss,
  Trophy,
  Upload,
  Users,
} from 'lucide-react';
import type {
  AccountVault,
  AiDossierAnalysis,
  FilterType,
  FollowCheckProgress,
  FollowUser,
  FriendDossier,
  HighlightRangeSelection,
  SortField,
} from './types/reel';
import { filterAndSortFriends } from './lib/filter';
import { parseInstagramExportFiles } from './lib/instagramParser';
import { extractFollowListsFromUnzipped, extractInstagramJsonFromUnzipped, unzipArchive } from './lib/zipParser';
import { aggregateGlobalStats, computeNightScore, computeRatio } from './lib/telemetry';
import { buildHighlightTimeline, computeHighlightsForRange, getHighlightRangeBounds } from './lib/highlights';
import {
  androidScanWatchHistory,
  extractWatchHistoryFromUnzipped,
  isWatchHistoryScanAvailable,
} from './lib/watchHistory';
import {
  deleteAccountVault,
  getActiveAccountKey,
  getSessionCookieForAccount,
  listSavedVaults,
  loadAccountVault,
  purgeAllVaults,
  saveAccountVault,
  saveSessionCookieForAccount,
} from './lib/vaultDb';
import { WelcomeView } from './components/WelcomeView';
import { LeaderboardView } from './components/LeaderboardView';
import { DossierView } from './components/DossierView';
import { GhostRadarView } from './components/GhostRadarView';
import { StoryExporterView } from './components/StoryExporterView';
import { SpectatorModal } from './components/SpectatorModal';
import { WrappedStoryModal } from './components/WrappedStoryModal';
import { AccountsModal } from './components/AccountsModal';
import { OnboardingTutorial } from './components/OnboardingTutorial';
import { FeedCheckView } from './components/FeedCheckView';
import { FollowCheckView } from './components/FollowCheckView';
import { PlayView } from './components/PlayView';
import { Avatar } from './components/Avatar';
import { Logo } from './components/Logo';
import { DiscordLink } from './components/DiscordLink';
import { UpdateNotice } from './components/UpdateNotice';
import { SiteFooter } from './components/SiteFooter';
import {
  checkForUpdateDetailed,
  parseNativeUpdatePayload,
  type UpdateInfo,
} from './lib/update';
import { APP_NAME, APP_VERSION_NAME } from './version';
import { androidScanFeed, isFeedScanAvailable } from './lib/feedScan';
import { androidScanComments, isCommentCheckAvailable } from './lib/commentScan';
import { scoreFeed } from './lib/feedScoring';
import type { InstagramAuthSuccessPayload } from './components/InstagramLoginForm';
import { friendNeedsDeepScan } from './lib/directInboxParser';
import {
  androidScanFriendDeep,
  androidFetchFollowLists,
  type FollowListsFetchResult,
  type FollowListsResumeState,
  androidScanSession,
  androidScanThread,
  getAndroidSavedCookies,
  isAndroidApp,
  isBackgroundUsageAvailable,
  isBackgroundUsageAllowed,
  requestBackgroundUsage,
} from './lib/androidBridge';

type AppTab = 'leaderboard' | 'play' | 'dossier' | 'ghost' | 'feed' | 'story' | 'follow';

const ONBOARDING_STORAGE_KEY = 'rw_onboarding_done_v1';
/** Conversations pulled per inbox slice during the initial / full sweep. */
const LOAD_MORE_BATCH = 15;
/** Safety ceiling on inbox slices (60 * 15 = 900 threads) so a scan never stops artificially early. */
const MAX_SCAN_PASSES = 60;
/** Automatic scans are skipped if one already ran inside this window. */
const AUTO_SCAN_COOLDOWN_MS = 20 * 60 * 1000;

function friendReactionTotal(friend: FriendDossier): number {
  return (friend.reactions || []).reduce((sum, r) => sum + (Number(r?.count) || 0), 0);
}

/**
 * Joins a freshly loaded batch into the saved leaderboard without double
 * counting a conversation. The richer scan wins, and AI write-ups survive.
 */
function mergeFriendLists(base: FriendDossier[], incoming: FriendDossier[]): FriendDossier[] {
  const byThread = new Map<string, FriendDossier>();
  for (const friend of base) {
    byThread.set(friend.threadId || friend.id, friend);
  }
  for (const friend of incoming) {
    const key = friend.threadId || friend.id;
    const existing = byThread.get(key);
    if (!existing) {
      byThread.set(key, friend);
      continue;
    }
    const incomingReactions = friendReactionTotal(friend);
    const existingReactions = friendReactionTotal(existing);
    const isRicher =
      friend.messagesScanned > existing.messagesScanned ||
      friend.totalReels > existing.totalReels ||
      (friend.messagesScanned === existing.messagesScanned &&
        (incomingReactions > existingReactions ||
          Boolean(friend.hasOlder) !== Boolean(existing.hasOlder) ||
          (!existing.oldestCursor && Boolean(friend.oldestCursor)) ||
          (Boolean(friend.scanComplete) && !existing.scanComplete) ||
          (friend.historyCursorVer === 2 && existing.historyCursorVer !== 2)));
    if (isRicher) {
      // Never lose a known cursor or hasOlder=true flag if a shallow scan accidentally omitted it.
      const keepOlderOnIncomplete = Boolean(
        existing.hasOlder && !friend.hasOlder && !friend.scanComplete && friend.historyCursorVer !== 2
      );
      byThread.set(key, {
        ...friend,
        slideThreadId: friend.slideThreadId || existing.slideThreadId,
        oldestCursor: friend.oldestCursor || (keepOlderOnIncomplete ? existing.oldestCursor : null),
        hasOlder: friend.hasOlder || keepOlderOnIncomplete,
        scanComplete: Boolean(friend.scanComplete && !keepOlderOnIncomplete),
        reactions: incomingReactions >= existingReactions ? friend.reactions : existing.reactions,
        aiAnalysis: existing.aiAnalysis ?? null,
      });
    } else if (friend.historyCursorVer === 2 || existing.hasOlder || incomingReactions > existingReactions) {
      byThread.set(key, {
        ...existing,
        slideThreadId: friend.slideThreadId || existing.slideThreadId,
        oldestCursor: existing.oldestCursor || friend.oldestCursor,
        hasOlder: Boolean(existing.hasOlder || friend.hasOlder),
        scanComplete: Boolean(existing.scanComplete && !existing.hasOlder && !friend.hasOlder),
        historyCursorVer: friend.historyCursorVer || existing.historyCursorVer,
        reactions: incomingReactions > existingReactions ? friend.reactions : existing.reactions,
        highlightDays: incomingReactions > existingReactions
          ? (friend.highlightDays || existing.highlightDays)
          : (existing.highlightDays || friend.highlightDays),
      });
    }
  }
  const merged = Array.from(byThread.values()).sort(
    (a, b) => b.totalReels - a.totalReels || b.messagesScanned - a.messagesScanned
  );
  merged.forEach((friend, index) => {
    friend.rank = index + 1;
  });
  return merged;
}

function hasSeenOnboarding(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export default function App() {
  const [vaults, setVaults] = useState<AccountVault[]>([]);
  const [activeVault, setActiveVault] = useState<AccountVault | null>(null);
  const [selectedFriendId, setSelectedFriendId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('leaderboard');

  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterType>('all');
  const [sortBy, setSortBy] = useState<SortField>('totalReels');
  const [highlightRange, setHighlightRange] = useState<HighlightRangeSelection>({ preset: 'all' });
  const [isScanningWatch, setIsScanningWatch] = useState(false);
  const [watchError, setWatchError] = useState<string | null>(null);
  const [backgroundAllowed, setBackgroundAllowed] = useState(true);

  const [isLoadingBoot, setIsLoadingBoot] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [scanningFriendId, setScanningFriendId] = useState<string | null>(null);

  const [isWrappedOpen, setIsWrappedOpen] = useState(false);
  const [isAccountsOpen, setIsAccountsOpen] = useState(false);
  const [isTutorialOpen, setIsTutorialOpen] = useState(false);
  const [isMoreTabsOpen, setIsMoreTabsOpen] = useState(false);
  const [isScanningReels, setIsScanningReels] = useState(false);
  const [scanStatusText, setScanStatusText] = useState<string | null>(null);
  const [isScanningFeed, setIsScanningFeed] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [isScanningComments, setIsScanningComments] = useState(false);
  const [isFetchingFollows, setIsFetchingFollows] = useState(false);
  const [followProgress, setFollowProgress] = useState<FollowCheckProgress | null>(null);
  const [followError, setFollowError] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [sessionIssue, setSessionIssue] = useState<string | null>(null);
  const [accountsStartInLogin, setAccountsStartInLogin] = useState(false);
  const [spectatorState, setSpectatorState] = useState<{ friend: FriendDossier; index: number } | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<string | null>(null);

  const globalFileInputRef = useRef<HTMLInputElement | null>(null);
  const scanRunRef = useRef(false);
  const scanAbortRef = useRef(false);
  const friendAbortRef = useRef(false);
  const autoScanRef = useRef('');
  const followAutoTriedRef = useRef('');

  const showToast = (msg: string) => {
    setToastMessage(msg);
  };

  const updateVersionRef = useRef(0);

  const applyDetectedUpdate = (info: UpdateInfo, forceOpen = false) => {
    const isNewerThanShown = info.versionCode > updateVersionRef.current;
    updateVersionRef.current = info.versionCode;
    setUpdateInfo(info);
    if (forceOpen || isNewerThanShown) {
      setUpdateDismissed(false);
    }
  };

  /** Checks the GitHub update manifest. Shows the popup when a newer build exists. */
  const runUpdateCheck = async (manual = false) => {
    if (manual) {
      setIsCheckingUpdate(true);
      setUpdateStatus(null);
    }
    try {
      const outcome = await checkForUpdateDetailed();
      if (outcome.update) {
        applyDetectedUpdate(outcome.update, manual);
      } else if (manual) {
        setUpdateStatus(
          outcome.error || `You are on the latest version (v${APP_VERSION_NAME}).`
        );
      }
    } finally {
      if (manual) setIsCheckingUpdate(false);
    }
  };

  // Update check: receive native startup manifest if ready, check at launch,
  // again every 60 seconds, and when the app returns to the front.
  useEffect(() => {
    const w = window as any;
    w.__rwCheckForUpdate = () => void runUpdateCheck(false);
    w.__onNativeUpdateManifest = (rawJson: string) => {
      const info = parseNativeUpdatePayload(rawJson);
      if (info) applyDetectedUpdate(info, false);
    };
    try {
      const pendingRaw = w.AndroidReelWrapped?.getPendingUpdateManifest?.();
      if (pendingRaw) {
        const info = parseNativeUpdatePayload(String(pendingRaw));
        if (info) applyDetectedUpdate(info, false);
      }
    } catch {
      // ignore bridge access error
    }
    const first = setTimeout(() => void runUpdateCheck(false), 350);
    const timer = setInterval(() => void runUpdateCheck(false), 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void runUpdateCheck(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      delete w.__rwCheckForUpdate;
      delete w.__onNativeUpdateManifest;
    };
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const id = setTimeout(() => setToastMessage(null), 3000);
    return () => clearTimeout(id);
  }, [toastMessage]);

  // Boot from real IndexedDB persistence (fixing original boot wipe bug)
  useEffect(() => {
    let cancelled = false;
    async function hydrate() {
      try {
        const all = await listSavedVaults();
        if (cancelled) return;
        setVaults(all);

        const activeKey = getActiveAccountKey();
        let chosen: AccountVault | null = null;
        if (activeKey) {
          chosen = (await loadAccountVault(activeKey)) || all.find((v) => v.accountKey === activeKey) || null;
        } else if (all.length > 0) {
          chosen = all[0];
        }

        if (!cancelled && chosen) {
          setActiveVault(chosen);
          setSelectedFriendId(chosen.friends[0]?.id || null);
        }
      } catch {
        // IndexedDB unavailable; start cleanly on WelcomeView
      } finally {
        if (!cancelled) setIsLoadingBoot(false);
      }
    }
    hydrate();
    return () => {
      cancelled = true;
    };
  }, []);

  // A brand-new sign-in gets the tour once; the header help button can replay it.
  useEffect(() => {
    if (!activeVault) return;
    if (hasSeenOnboarding()) return;
    setIsTutorialOpen(true);
  }, [activeVault?.accountKey]);

  const finishTutorial = () => {
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
    } catch {
      // private mode / quota: the tour simply shows again next launch
    }
    setIsTutorialOpen(false);
    setActiveTab('leaderboard');
  };

  const friends = activeVault?.friends || [];

  const selectedFriend = useMemo(() => {
    if (friends.length === 0) return null;
    return friends.find((f) => f.id === selectedFriendId) || friends[0];
  }, [friends, selectedFriendId]);

  const filteredFriends = useMemo(
    () => filterAndSortFriends(friends, searchQuery, activeFilter, sortBy),
    [friends, searchQuery, activeFilter, sortBy]
  );

  const globalStats = useMemo(() => aggregateGlobalStats(friends), [friends]);

  // Per-day buckets make every Top highlights count fast to recompute for
  // any range: past week, past month, a custom date range, or all time.
  const highlightTimeline = useMemo(
    () => buildHighlightTimeline(friends, activeVault?.watchHistory),
    [friends, activeVault?.watchHistory]
  );
  const highlightRangeBounds = useMemo(
    () => getHighlightRangeBounds(highlightTimeline),
    [highlightTimeline]
  );
  const highlights = useMemo(
    () =>
      computeHighlightsForRange(
        friends,
        highlightTimeline,
        activeVault?.watchHistory,
        highlightRange,
        0,
        Date.now()
      ),
    [friends, highlightTimeline, activeVault?.watchHistory, highlightRange]
  );

  const persistAndActivateVault = async (vault: AccountVault) => {
    await saveAccountVault(vault);
    const updatedList = await listSavedVaults();
    setVaults(updatedList);
    setActiveVault(vault);
    setSelectedFriendId(vault.friends[0]?.id || null);
    setActiveTab('leaderboard');
    setSearchQuery('');
    setActiveFilter('all');
  };

  const handleImportZipFile = async (fileList: FileList) => {
    setIsBusy(true);
    setErrorMessage(null);
    try {
      const picked = Array.from(fileList);
      // Android file pickers sometimes hide the .zip extension; accept a single file too.
      const zipFile =
        picked.find((file) => file.name.toLowerCase().endsWith('.zip')) ||
        (picked.length === 1 ? picked[0] : undefined);
      if (!zipFile) {
        setErrorMessage('Please choose the Instagram export .zip file.');
        return;
      }
      const unzipped = await unzipArchive(zipFile);
      const parsedInputs = await extractInstagramJsonFromUnzipped(unzipped);
      const watchHistory = extractWatchHistoryFromUnzipped(unzipped);
      const followLists = extractFollowListsFromUnzipped(unzipped);
      if (parsedInputs.length === 0) {
        setErrorMessage('No Instagram message files were found inside this ZIP. Make sure it is the export ZIP from Instagram (it contains your_instagram_activity/messages/inbox).');
        return;
      }
      const result = parseInstagramExportFiles(parsedInputs, {});
      if (result.friends.length === 0) {
        setErrorMessage('The ZIP was read, but no shared Reels were found in your conversations.');
        return;
      }

      const key = `import_${result.detectedViewerName.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'archive'}_${Date.now()}`;
      const vault: AccountVault = {
        accountKey: key,
        username: result.detectedViewerName,
        source: 'json_import',
        updatedAt: Date.now(),
        detectedViewerName: result.detectedViewerName,
        highlights: result.highlights,
        watchHistory: watchHistory || null,
        followers: followLists.followers.length > 0 ? followLists.followers : undefined,
        following: followLists.following.length > 0 ? followLists.following : undefined,
        friends: result.friends,
      };
      await persistAndActivateVault(vault);
      showToast(
        `Imported ${result.friends.length} thread${result.friends.length === 1 ? '' : 's'} from ${result.filesProcessed} file${result.filesProcessed === 1 ? '' : 's'}`
      );
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not read this ZIP. Make sure it is the full Instagram export ZIP.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSaveAiAnalysis = async (friendId: string, analysis: AiDossierAnalysis) => {
    if (!activeVault) return;
    const updatedFriends = activeVault.friends.map((f) =>
      f.id === friendId ? { ...f, aiAnalysis: analysis } : f
    );
    const updatedVault: AccountVault = {
      ...activeVault,
      updatedAt: Date.now(),
      friends: updatedFriends,
    };
    await saveAccountVault(updatedVault);
    setActiveVault(updatedVault);
    const updatedList = await listSavedVaults();
    setVaults(updatedList);
  };

  /**
   * Walks the whole inbox automatically, deep-reading every conversation so the
   * reel totals keep climbing without the user tapping anything. It resumes from
   * the saved offset, so pressing the manual button only nudges a stalled run.
   */
  const scanReelsDeep = async (accountKey: string, cookie: string) => {
    if (scanRunRef.current) return;
    scanRunRef.current = true;
    scanAbortRef.current = false;
    setIsScanningReels(true);
    setScanStatusText('Starting live deep scan...');
    let abortedByUser = false;
    let hadTransientError = false;
    try {
      const start = (await loadAccountVault(accountKey)) || null;
      if (!start) return;
      const savedOffset = Math.max(0, Math.floor(start.scanOffset ?? 0));
      const savedTotal = Math.max(0, Math.floor(start.totalThreads ?? 0));
      const needsMoreInboxThreads =
        Boolean(start.hasMoreThreads) && (savedTotal === 0 || savedOffset < savedTotal);
      const hasDeepTargets = start.friends.some(friendNeedsDeepScan);
      // When all inbox threads are indexed and older DM pages remain, do one quick
      // top-15 check for new DMs and immediately stream cursor pages of older history.
      const quickRefreshOnly = !needsMoreInboxThreads && hasDeepTargets;
      let offset = quickRefreshOnly
        ? 0
        : !start.hasMoreThreads
          ? 0
          : savedOffset;
      let addedReels = 0;
      let liveProcessed = 0;

      // Serialize partial UI/storage merges so every single finished chat or cursor
      // chunk updates the live leaderboard immediately without racing IndexedDB writes.
      let mergeChain = Promise.resolve();
      const applyPartialSwarm = (partialFriends: FriendDossier[], customStatus?: string) => {
        const latestFriend = partialFriends[partialFriends.length - 1];
        if (customStatus) {
          setScanStatusText(customStatus);
        } else if (latestFriend) {
          liveProcessed += 1;
          setScanStatusText(
            `Live scan: ${latestFriend.name} (${latestFriend.totalReels.toLocaleString()} reels · ${liveProcessed} updated)`
          );
        }
        setActiveVault((prev) => {
          if (!prev || prev.accountKey !== accountKey) return prev;
          const merged = mergeFriendLists(prev.friends, partialFriends);
          return { ...prev, friends: merged, updatedAt: Date.now() };
        });
        mergeChain = mergeChain
          .then(async () => {
            const current = (await loadAccountVault(accountKey)) || null;
            if (!current) return;
            const before = current.friends.reduce((sum, f) => sum + f.totalReels, 0);
            const merged = mergeFriendLists(current.friends, partialFriends);
            const after = merged.reduce((sum, f) => sum + f.totalReels, 0);
            addedReels += Math.max(0, after - before);
            const nextVault: AccountVault = {
              ...current,
              friends: merged,
              updatedAt: Date.now(),
            };
            await saveAccountVault(nextVault);
          })
          .catch(() => {});
      };

      // Phase 1: Sweep all remaining inbox slices until Instagram confirms the true end.
      if (quickRefreshOnly || needsMoreInboxThreads || !hasDeepTargets || offset === 0) {
        const passCap = quickRefreshOnly ? 1 : MAX_SCAN_PASSES;
        for (let pass = 0; pass < passCap; pass++) {
          if (scanAbortRef.current) {
            abortedByUser = true;
            break;
          }
          const latest = (await loadAccountVault(accountKey)) || null;
          if (!latest) return;
          if (pass > 0) {
            await new Promise((resolve) => setTimeout(resolve, 650 + Math.floor(Math.random() * 400)));
          }
          if (scanAbortRef.current) {
            abortedByUser = true;
            break;
          }

          const res = await androidScanSession(
            cookie,
            2,
            (count, name) => {
              setScanStatusText(
                quickRefreshOnly
                  ? `Checking newest DMs (${name})...`
                  : `Scanning inbox threads: ${name} (${count} in slice)...`
              );
            },
            applyPartialSwarm,
            {
              accountKey,
              threadOffset: offset,
              threadLimit: LOAD_MORE_BATCH,
              pageCount: quickRefreshOnly ? 60 : 300,
              skipViewerProfile: pass > 0 || Boolean(latest.viewerAvatar),
            }
          );

          await mergeChain;

          if (!res.ok) {
            setSessionIssue(res.message || 'Instagram stopped the scan.');
            return;
          }

          const freshLatest = (await loadAccountVault(accountKey)) || latest;
          const reelsBefore = freshLatest.friends.reduce((sum, f) => sum + f.totalReels, 0);
          const merged = mergeFriendLists(freshLatest.friends, res.friends);
          const reelsAfter = merged.reduce((sum, f) => sum + f.totalReels, 0);
          addedReels += Math.max(0, reelsAfter - reelsBefore);

          const updated: AccountVault = {
            ...freshLatest,
            friends: merged,
            updatedAt: Date.now(),
            scanOffset: quickRefreshOnly ? freshLatest.scanOffset : res.nextOffset,
            totalThreads: Math.max(freshLatest.totalThreads ?? 0, res.totalThreads),
            hasMoreThreads: quickRefreshOnly ? freshLatest.hasMoreThreads : res.hasMoreThreads,
            viewerAvatar: freshLatest.viewerAvatar || res.viewerAvatar || '',
            detectedViewerName: freshLatest.detectedViewerName || res.username,
            lastScanAt: Date.now(),
          };
          await saveAccountVault(updated);
          setActiveVault((prev) => (prev && prev.accountKey === accountKey ? updated : prev));
          setVaults(await listSavedVaults());

          if (quickRefreshOnly || res.nextOffset <= offset) break;
          offset = res.nextOffset;
          if (!res.hasMoreThreads) break;
        }
      }

      // Phase 2: Stream older/previous DMs cursor-by-cursor until EVERY conversation reaches
      // its true beginning (or user taps Pause / repeated transient failures occur).
      let deepTurns = 0;
      const failCounts = new Map<string, number>();
      while (!scanAbortRef.current && deepTurns < 2000) {
        const snapshot = (await loadAccountVault(accountKey)) || null;
        if (!snapshot) break;
        const nextTargets = snapshot.friends
          .filter((f) => friendNeedsDeepScan(f) && (failCounts.get(f.threadId || f.id) || 0) < 2)
          .sort((a, b) => b.totalReels - a.totalReels);
        if (nextTargets.length === 0) break;

        const target = nextTargets[0];
        const targetKey = target.threadId || target.id;
        deepTurns += 1;
        setScanStatusText(
          `Scanning older DMs with ${target.name} (${target.totalReels.toLocaleString()} reels · ${nextTargets.length} chats left)...`
        );
        if (deepTurns > 1) {
          await new Promise((resolve) => setTimeout(resolve, 200 + Math.floor(Math.random() * 150)));
        }
        if (scanAbortRef.current) {
          abortedByUser = true;
          break;
        }
        const deepRes = await androidScanFriendDeep(cookie, target, accountKey, {
          maxCursorSteps: 14,
          shouldStop: () => scanAbortRef.current,
          onProgress: (liveDossier, meta) => {
            applyPartialSwarm(
              [liveDossier],
              `Scanning ${liveDossier.name}: ${liveDossier.totalReels.toLocaleString()} reels (${meta.oldestDate || 'loading older'} · ${nextTargets.length} chats left)`
            );
          },
        });
        await mergeChain;
        if (scanAbortRef.current) {
          abortedByUser = true;
        }
        if (!deepRes.ok) {
          hadTransientError = true;
          failCounts.set(targetKey, (failCounts.get(targetKey) || 0) + 1);
          continue;
        }
        if (deepRes.interrupted) {
          hadTransientError = true;
          failCounts.set(targetKey, (failCounts.get(targetKey) || 0) + 1);
        } else {
          failCounts.set(targetKey, 0);
        }

        const current = (await loadAccountVault(accountKey)) || snapshot;
        const before = current.friends.reduce((sum, f) => sum + f.totalReels, 0);
        const merged = mergeFriendLists(current.friends, [deepRes.dossier]);
        const after = merged.reduce((sum, f) => sum + f.totalReels, 0);
        addedReels += Math.max(0, after - before);

        const updated: AccountVault = {
          ...current,
          friends: merged,
          updatedAt: Date.now(),
          lastScanAt: Date.now(),
        };
        await saveAccountVault(updated);
        setActiveVault((prev) => (prev && prev.accountKey === accountKey ? updated : prev));
      }
      await mergeChain;
      setVaults(await listSavedVaults());

      const finalVault = (await loadAccountVault(accountKey)) || null;
      const stillHasOlder = Boolean(
        finalVault?.hasMoreThreads || finalVault?.friends.some(friendNeedsDeepScan)
      );

      if (abortedByUser) {
        showToast(
          `Paused scan (${addedReels > 0 ? `+${addedReels} reels saved` : 'progress saved'}). Tap "Scan more reels" anytime to resume.`
        );
      } else if (stillHasOlder || hadTransientError) {
        showToast(
          addedReels > 0
            ? `Found ${addedReels} more reel${addedReels === 1 ? '' : 's'} — tap "Scan more reels" to resume remaining history.`
            : 'Paused safely (Instagram busy) — tap "Scan more reels" to resume older history.'
        );
      } else {
        showToast(
          addedReels > 0
            ? `Found ${addedReels} more reel${addedReels === 1 ? '' : 's'} — reached the end of every conversation.`
            : 'Reached the true end of every conversation in your inbox.'
        );
      }
    } catch (err: any) {
      setSessionIssue(err?.message || 'Could not reach Instagram to scan reels.');
    } finally {
      scanRunRef.current = false;
      scanAbortRef.current = false;
      setIsScanningReels(false);
      setScanStatusText(null);
    }
  };

  /**
   * Fetches followers/following from the signed-in session. Saves the first
   * pages as soon as they arrive so Follow Check has data right after login,
   * replacing stale vault lists with this scan's clean results.
   */
  const syncFollowLists = async (
    accountKey: string,
    cookie: string,
    opts: {
      viewerUsername?: string;
      mode?: 'auto' | 'interactive';
      resume?: FollowListsResumeState | null;
      onFirstData?: () => void;
    } = {}
  ): Promise<FollowListsFetchResult> => {
    let persistChain: Promise<void> = Promise.resolve();
    let firstDataSent = false;
    const apply = (
      followers: FollowUser[],
      following: FollowUser[],
      meta?: AccountVault['followCheckMeta'],
      isFinal = false
    ) => {
      persistChain = persistChain
        .then(async () => {
          if (followers.length === 0 && following.length === 0 && !meta) return;
          const latest = (await loadAccountVault(accountKey)) || null;
          if (!latest) return;
          const hasFreshFollowers = followers.length > 0;
          const hasFreshFollowing = following.length > 0;
          const nextFollowers = hasFreshFollowers ? followers : (latest.followers || []);
          const nextFollowing = hasFreshFollowing ? following : (latest.following || []);
          const prevMeta = latest.followCheckMeta || {};
          const nextMeta: NonNullable<AccountVault['followCheckMeta']> = {
            ...prevMeta,
            updatedAt: Date.now(),
          };
          if (meta) {
            if (typeof meta.expectedFollowers === 'number' && meta.expectedFollowers > 0) {
              nextMeta.expectedFollowers = meta.expectedFollowers;
            }
            if (typeof meta.expectedFollowing === 'number' && meta.expectedFollowing > 0) {
              nextMeta.expectedFollowing = meta.expectedFollowing;
            }
            if (typeof meta.followersNextMaxId === 'string') {
              nextMeta.followersNextMaxId = meta.followersNextMaxId;
            }
            if (typeof meta.followingNextMaxId === 'string') {
              nextMeta.followingNextMaxId = meta.followingNextMaxId;
            }
            if (hasFreshFollowers || (isFinal && typeof meta.followersComplete === 'boolean')) {
              nextMeta.followersComplete = hasFreshFollowers ? meta.followersComplete : false;
            }
            if (hasFreshFollowing || (isFinal && typeof meta.followingComplete === 'boolean')) {
              nextMeta.followingComplete = hasFreshFollowing ? meta.followingComplete : false;
            }
          }
          const updated: AccountVault = {
            ...latest,
            updatedAt: Date.now(),
            followers: nextFollowers,
            following: nextFollowing,
            followCheckMeta: nextMeta,
          };
          await saveAccountVault(updated);
          setActiveVault((prev) => (prev && prev.accountKey === accountKey ? updated : prev));
        })
        .catch(() => {});
    };

    const seedF = opts.resume?.followers?.length || 0;
    const seedG = opts.resume?.following?.length || 0;
    setFollowProgress({
      stage: opts.resume?.followersComplete ? 'following' : 'opening',
      detail: seedF > 0 || seedG > 0
        ? `Resuming from ${seedF.toLocaleString()} followers · ${seedG.toLocaleString()} following…`
        : opts.viewerUsername
        ? `Opening @${opts.viewerUsername.replace(/^@/, '')}'s Instagram profile…`
        : 'Opening your Instagram profile…',
      followersLoaded: seedF,
      followingLoaded: seedG,
      expectedFollowers: opts.resume?.expectedFollowers,
      expectedFollowing: opts.resume?.expectedFollowing,
      followersComplete: opts.resume?.followersComplete,
      followingComplete: opts.resume?.followingComplete,
      page: 0,
    });

    const res = await androidFetchFollowLists(
      cookie,
      '',
      (partial) => {
        const fCount = typeof partial.followersLoaded === 'number' ? partial.followersLoaded : partial.followers.length;
        const gCount = typeof partial.followingLoaded === 'number' ? partial.followingLoaded : partial.following.length;
        const rawPhase = partial.phase || '';
        const stage: FollowCheckProgress['stage'] =
          rawPhase === 'comparing'
            ? 'comparing'
            : rawPhase === 'following'
            ? 'following'
            : rawPhase === 'followers'
            ? 'followers'
            : 'opening';
        const fallbackDetail =
          stage === 'comparing'
            ? `Comparing ${fCount.toLocaleString()} followers vs ${gCount.toLocaleString()} following…`
            : stage === 'following'
            ? `Loading following (${gCount.toLocaleString()}${partial.expectedFollowing ? ` / ${partial.expectedFollowing.toLocaleString()}` : ''})…`
            : stage === 'followers'
            ? `Loading followers (${fCount.toLocaleString()}${partial.expectedFollowers ? ` / ${partial.expectedFollowers.toLocaleString()}` : ''})…`
            : 'Opening your Instagram profile…';
        setFollowProgress((prev) => ({
          stage,
          detail: partial.note || fallbackDetail,
          followersLoaded: fCount,
          followingLoaded: gCount,
          expectedFollowers: partial.expectedFollowers || prev?.expectedFollowers,
          expectedFollowing: partial.expectedFollowing || prev?.expectedFollowing,
          followersComplete: partial.followersComplete,
          followingComplete: partial.followingComplete,
          page: partial.page,
        }));
        if (partial.followers.length === 0 && partial.following.length === 0) return;
        apply(partial.followers, partial.following, {
          followersComplete: partial.followersComplete,
          followingComplete: partial.followingComplete,
          expectedFollowers: partial.expectedFollowers,
          expectedFollowing: partial.expectedFollowing,
          followersNextMaxId: partial.followersNextMaxId,
          followingNextMaxId: partial.followingNextMaxId,
        }, false);
        if (!firstDataSent && partial.followers.length > 0 && partial.following.length > 0) {
          firstDataSent = true;
          opts.onFirstData?.();
        }
      },
      opts.viewerUsername,
      opts.mode || 'auto',
      opts.resume
    );
    await persistChain;

    const gotAny = res.followers.length > 0 || res.following.length > 0;
    if (gotAny) {
      setFollowProgress((prev) => ({
        stage: 'comparing',
        detail: `Comparing ${res.followers.length.toLocaleString()} followers vs ${res.following.length.toLocaleString()} following…`,
        followersLoaded: res.followers.length,
        followingLoaded: res.following.length,
        expectedFollowers: res.expectedFollowers || prev?.expectedFollowers,
        expectedFollowing: res.expectedFollowing || prev?.expectedFollowing,
        followersComplete:
          res.followers.length > 0
            ? (typeof res.followersComplete === 'boolean' ? res.followersComplete : res.complete)
            : false,
        followingComplete:
          res.following.length > 0
            ? (typeof res.followingComplete === 'boolean' ? res.followingComplete : res.complete)
            : false,
      }));
      apply(res.followers, res.following, {
        followersComplete:
          res.followers.length > 0
            ? (typeof res.followersComplete === 'boolean' ? res.followersComplete : res.complete)
            : false,
        followingComplete:
          res.following.length > 0
            ? (typeof res.followingComplete === 'boolean' ? res.followingComplete : res.complete)
            : false,
        expectedFollowers: res.expectedFollowers,
        expectedFollowing: res.expectedFollowing,
        followersNextMaxId: res.followersNextMaxId,
        followingNextMaxId: res.followingNextMaxId,
      }, true);
      await persistChain;
    }
    setFollowProgress((prev) => ({
      stage: res.error && !gotAny ? 'error' : 'done',
      detail: res.error || `Compared ${res.followers.length.toLocaleString()} followers vs ${res.following.length.toLocaleString()} following.`,
      followersLoaded: res.followers.length,
      followingLoaded: res.following.length,
      expectedFollowers: res.expectedFollowers || prev?.expectedFollowers,
      expectedFollowing: res.expectedFollowing || prev?.expectedFollowing,
      followersComplete:
        res.followers.length > 0
          ? (typeof res.followersComplete === 'boolean' ? res.followersComplete : res.complete)
          : false,
      followingComplete:
        res.following.length > 0
          ? (typeof res.followingComplete === 'boolean' ? res.followingComplete : res.complete)
          : false,
    }));
    return res;
  };

  const handleInstagramLoginSuccess = async (payload: InstagramAuthSuccessPayload) => {
    setErrorMessage(null);
    const username = String(payload.username || 'instagram_user').replace(/^@/, '');
    const accountKey = `live_${username.toLowerCase().replace(/[^a-z0-9_]/g, '') || Date.now()}`;
    if (payload.sessionCookie) {
      saveSessionCookieForAccount(accountKey, payload.sessionCookie);
    }
    const isInitialAndroidPreview = isAndroidApp();
    const vault: AccountVault = {
      accountKey,
      username: `@${username}`,
      source: 'live_session',
      updatedAt: Date.now(),
      detectedViewerName: username,
      viewerAvatar: payload.viewerAvatar || '',
      // Initial Android login only loads a 20-message preview per thread, so deep scan
      // must start from offset 0 to read full history for the top chats too.
      scanOffset: isInitialAndroidPreview ? 0 : (payload.nextOffset ?? payload.friends.length),
      totalThreads: payload.totalThreads ?? payload.friends.length,
      hasMoreThreads: isInitialAndroidPreview ? true : (payload.hasMoreThreads ?? payload.friends.length > 0),
      friends: payload.friends,
    };
    await persistAndActivateVault(vault);
    showToast(
      `Signed in as @${username} (${payload.friends.length} ${payload.friends.length === 1 ? 'thread' : 'threads'} found)`
    );
    if (isAndroidApp() && payload.sessionCookie) {
      const cookie = payload.sessionCookie;
      autoScanRef.current = accountKey;
      followAutoTriedRef.current = accountKey;
      setFollowError(null);
      // Load followers/following FIRST via a real Instagram page before starting
      // the heavy DM GraphQL deep scan, so both streams never collide with 429s.
      void (async () => {
        let deepStarted = false;
        const maybeStartDeep = () => {
          if (deepStarted) return;
          deepStarted = true;
          void scanReelsDeep(accountKey, cookie);
        };
        const fallbackTimer = setTimeout(maybeStartDeep, 25000);
        try {
          setIsFetchingFollows(true);
          const res = await syncFollowLists(accountKey, cookie, {
            viewerUsername: username,
            mode: 'auto',
          });
          if (res.followers.length === 0 && res.following.length === 0) {
            if (res.error) setFollowError(res.error);
            followAutoTriedRef.current = '';
          } else if (res.error) {
            setFollowError(res.error);
          } else {
            setFollowError(null);
          }
        } catch (err: any) {
          setFollowError(err?.message || 'Could not load follow lists.');
          followAutoTriedRef.current = '';
        } finally {
          clearTimeout(fallbackTimer);
          setIsFetchingFollows(false);
          maybeStartDeep();
        }
      })();
    }
  };

  const resolveActiveCookie = (accountKey: string): string => {
    let cookie = getSessionCookieForAccount(accountKey);
    if (!cookie && isAndroidApp()) {
      cookie = getAndroidSavedCookies();
      if (cookie) saveSessionCookieForAccount(accountKey, cookie);
    }
    return cookie;
  };

  const handleScanMore = async (friend: FriendDossier) => {
    if (!activeVault || !friend.threadId || (!friend.oldestCursor && !friendNeedsDeepScan(friend))) {
      return;
    }
    if (scanRunRef.current) {
      showToast('Full inbox scan is running — tap Pause first to scan a single chat.');
      return;
    }
    const cookie = resolveActiveCookie(activeVault.accountKey);
    if (!cookie) {
      setSessionIssue(
        'Your Instagram session expired, so older messages cannot be loaded. Sign in again to keep scanning.'
      );
      return;
    }

    const accountKey = activeVault.accountKey;
    friendAbortRef.current = false;
    setScanningFriendId(friend.id);
    setScanStatusText(`Scanning older DMs with ${friend.name}...`);
    let persistChain = Promise.resolve();
    try {
      if (isAndroidApp()) {
        const deepRes = await androidScanFriendDeep(cookie, friend, accountKey, {
          maxCursorSteps: 5000,
          shouldStop: () => friendAbortRef.current,
          onProgress: (liveDossier, meta) => {
            setScanStatusText(
              `Scanning ${liveDossier.name}: ${liveDossier.totalReels.toLocaleString()} reels (${meta.oldestDate || 'loading older'})`
            );
            setActiveVault((prev) => {
              if (!prev || prev.accountKey !== accountKey) return prev;
              const merged = mergeFriendLists(prev.friends, [liveDossier]);
              return { ...prev, friends: merged, updatedAt: Date.now() };
            });
            persistChain = persistChain
              .then(async () => {
                const latest = (await loadAccountVault(accountKey)) || null;
                if (!latest) return;
                const merged = mergeFriendLists(latest.friends, [liveDossier]);
                await saveAccountVault({ ...latest, updatedAt: Date.now(), friends: merged });
              })
              .catch(() => {});
          },
        });
        await persistChain;
        if (!deepRes.ok) {
          showToast(deepRes.message || 'Could not load older messages.');
          return;
        }
        const latest = (await loadAccountVault(accountKey)) || activeVault;
        const merged = mergeFriendLists(latest.friends, [deepRes.dossier]);
        const updatedVault: AccountVault = {
          ...latest,
          updatedAt: Date.now(),
          friends: merged,
        };
        await saveAccountVault(updatedVault);
        setActiveVault((prev) =>
          prev && prev.accountKey === updatedVault.accountKey ? updatedVault : prev
        );
        setVaults(await listSavedVaults());
        const diff = Math.max(0, deepRes.dossier.totalReels - friend.totalReels);
        if (friendAbortRef.current) {
          showToast(`Paused ${friend.name}${diff > 0 ? ` (+${diff} reels saved)` : ''} — tap Scan More to continue.`);
        } else if (deepRes.interrupted || deepRes.dossier.hasOlder) {
          showToast(
            diff > 0
              ? `Found ${diff} more reel${diff === 1 ? '' : 's'} with ${friend.name} — tap Scan More to continue.`
              : `Paused safely for ${friend.name} — tap Scan More to continue.`
          );
        } else {
          showToast(
            diff > 0
              ? `Found ${diff} more reel${diff === 1 ? '' : 's'} — reached the beginning of ${friend.name}.`
              : `Reached the beginning of your chat with ${friend.name}.`
          );
        }
        return;
      }

      const res = await fetch('/api/ig/scan-thread', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionCookie: cookie,
          threadId: friend.threadId,
          cursor: friend.oldestCursor,
          pages: 5,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.status !== 'ok') {
        showToast(data.message || 'Could not load older messages.');
        return;
      }

      const viewerPk = String(data.viewerPk || '');
      const items: any[] = Array.isArray(data.items) ? data.items : [];
      const existingIds = new Set(friend.ghostMessages.map((m) => m.id));
      let addedYou = 0;
      let addedFriend = 0;
      const newHourly = [...friend.hourlyHistogram];
      const newGhost = [...friend.ghostMessages];

      for (const item of items) {
        if (item.id && existingIds.has(item.id)) continue;
        existingIds.add(item.id);
        const isMe = Boolean(viewerPk && item.userId === viewerPk);
        if (isMe) addedYou++;
        else addedFriend++;
        if (item.timestampMs > 0) {
          const dt = new Date(item.timestampMs);
          newHourly[dt.getHours()] = (newHourly[dt.getHours()] || 0) + 1;
        }
        if (newGhost.length < 250) {
          newGhost.push({
            id: item.id || `deep_${Date.now()}_${newGhost.length}`,
            time: item.timestampMs ? new Date(item.timestampMs).toTimeString().slice(0, 5) : '--:--',
            timestampMs: item.timestampMs || 0,
            sender: isMe ? 'You' : friend.name,
            isMe,
            isReel: true,
            textOrUrl: item.reelUrl || 'Shared Reel',
            shortcode: item.shortcode || undefined,
            reelUrl: item.reelUrl || undefined,
            videoUrl: item.videoUrl || undefined,
            creator: item.ownerHandle ? `@${item.ownerHandle}` : undefined,
            caption: item.captionText || undefined,
          });
        }
      }

      const updatedFriendCount = friend.friendCount + addedFriend;
      const updatedYouCount = friend.youCount + addedYou;
      const updatedTotal = updatedFriendCount + updatedYouCount;
      const { friendRatio, youRatio } = computeRatio(updatedFriendCount, updatedTotal);
      const nightScore = computeNightScore(newHourly, updatedTotal);

      const updatedFriends = activeVault.friends
        .map((f) =>
          f.id === friend.id
            ? {
                ...f,
                totalReels: updatedTotal,
                friendCount: updatedFriendCount,
                youCount: updatedYouCount,
                friendRatio,
                youRatio,
                nightScore,
                hourlyHistogram: newHourly,
                ghostMessages: newGhost,
                oldestCursor: data.nextCursor || null,
                hasOlder: Boolean(data.hasOlder),
                scanComplete: !data.hasOlder,
              }
            : f
        )
        .sort((a, b) => b.totalReels - a.totalReels);

      updatedFriends.forEach((f, idx) => {
        f.rank = idx + 1;
      });

      const updatedVault: AccountVault = {
        ...activeVault,
        updatedAt: Date.now(),
        friends: updatedFriends,
      };
      await saveAccountVault(updatedVault);
      setActiveVault(updatedVault);
      setVaults(await listSavedVaults());
      showToast(
        addedFriend + addedYou > 0
          ? `Found ${addedFriend + addedYou} more reels with ${friend.name}`
          : `Reached end of scanned slice for ${friend.name}`
      );
    } finally {
      friendAbortRef.current = false;
      setScanningFriendId(null);
      if (!scanRunRef.current) setScanStatusText(null);
    }
  };

  /** Pauses the active single-chat deep scan cleanly. */
  const handlePauseFriendScan = () => {
    friendAbortRef.current = true;
    showToast('Pausing chat scan after current page...');
  };

  /** Pauses the active inbox scan cleanly. */
  const handlePauseReelsScan = () => {
    scanAbortRef.current = true;
    showToast('Pausing scan after current page...');
  };

  /** Manual nudge for the automatic reel scan (and a re-login prompt if the
   * Instagram session is gone). */
  const handleScanMoreReels = () => {
    // Never start a scan from a stray tap while the tour is covering the app.
    if (!activeVault || isScanningReels || isTutorialOpen) return;
    const cookie = resolveActiveCookie(activeVault.accountKey);
    if (!cookie) {
      setSessionIssue(
        'Your Instagram session is no longer in memory, so the reel scan cannot continue. Sign in again to keep loading your reels — the data already saved on this device is safe.'
      );
      return;
    }
    autoScanRef.current = activeVault.accountKey;
    void scanReelsDeep(activeVault.accountKey, cookie);
  };

  /** Reads Instagram's Watch history (reels watched) via the hidden Android page. */
  const handleScanWatchHistory = async () => {
    if (!activeVault || isScanningWatch) return;
    setWatchError(null);
    setIsScanningWatch(true);
    try {
      const res = await androidScanWatchHistory();
      if (!res.ok) {
        if (res.loginRequired) {
          setSessionIssue(`${res.message} Sign in again and the watch history check will work.`);
        } else {
          setWatchError(res.message);
        }
        return;
      }
      // Re-read the vault: the background reel scan may have saved newer data.
      const latest = (await loadAccountVault(activeVault.accountKey)) || activeVault;
      const updated: AccountVault = {
        ...latest,
        updatedAt: Date.now(),
        watchHistory: res.record,
      };
      await saveAccountVault(updated);
      setActiveVault((prev) => (prev && prev.accountKey === updated.accountKey ? updated : prev));
      setVaults(await listSavedVaults());
      showToast(`Watched ${res.record.reelsWatched.toLocaleString()} reels from watch history`);
    } catch (err: any) {
      setWatchError(err?.message || 'Could not read your watch history.');
    } finally {
      setIsScanningWatch(false);
    }
  };

  /** Asks Android to let the app finish long scans in the background. */
  const handleAllowBackgroundUse = () => {
    requestBackgroundUsage();
  };

  /** Opens the native feed reader, scores what it saw, and saves the result. */
  const handleScanFeed = async (targetCount: number) => {
    if (!activeVault || isScanningFeed || isTutorialOpen) return;
    const cookie = resolveActiveCookie(activeVault.accountKey);
    setFeedError(null);
    setIsScanningFeed(true);
    try {
      const res = await androidScanFeed(cookie, 60_000 + targetCount * 1_200, targetCount);
      if (!res.ok) {
        if (res.loginRequired) {
          setSessionIssue(`${res.message} Sign in again and the feed check will work.`);
        } else if (/cancelled/i.test(res.message)) {
          showToast(res.message);
        } else {
          setFeedError(res.message);
        }
        return;
      }

      const score = scoreFeed(res.posts);
      // Re-read the vault: the background reel scan may have saved newer data
      // while the feed window was open, and the copy captured at the start would
      // silently overwrite it.
      const latest = (await loadAccountVault(activeVault.accountKey)) || activeVault;
      const updated: AccountVault = {
        ...latest,
        updatedAt: Date.now(),
        feedScan: {
          posts: res.posts,
          scrolls: res.scrolls,
          requestedCount: targetCount,
          tookMs: res.tookMs || undefined,
          scannedAt: Date.now(),
          score,
        },
      };
      await saveAccountVault(updated);
      setActiveVault((prev) =>
        prev && prev.accountKey === updated.accountKey ? updated : prev
      );
      setVaults(await listSavedVaults());
      showToast(`Feed rated ${score.overall}/100 · ${score.grade}`);
    } catch (err: any) {
      setFeedError(err?.message || 'Could not score your feed.');
    } finally {
      setIsScanningFeed(false);
    }
  };

  /** Reads comment sections on the viewer's recent posts and saves the likes. */
  const handleScanComments = async () => {
    if (!activeVault || isScanningComments) return;
    const cookie = resolveActiveCookie(activeVault.accountKey);
    if (!cookie) {
      setCommentError('Your Instagram session is no longer in memory. Sign in again to read comments.');
      setSessionIssue(
        'Your Instagram session expired before the comment check could run. Sign in again and it will work — your saved data is untouched.'
      );
      return;
    }

    setCommentError(null);
    setIsScanningComments(true);
    try {
      const res = await androidScanComments(
        cookie,
        activeVault.detectedViewerName || activeVault.username
      );
      if (!res.ok) {
        setCommentError(res.message);
        return;
      }

      // Same guard as the feed scan: another scan may have saved while this ran.
      const latest = (await loadAccountVault(activeVault.accountKey)) || activeVault;
      const updated: AccountVault = {
        ...latest,
        updatedAt: Date.now(),
        commentCheck: res.record,
      };
      await saveAccountVault(updated);
      setActiveVault((prev) => (prev && prev.accountKey === updated.accountKey ? updated : prev));
      setVaults(await listSavedVaults());
      showToast(`Read ${res.record.commentsRead} comments`);
    } catch (err: any) {
      setCommentError(err?.message || 'Could not read comments.');
    } finally {
      setIsScanningComments(false);
    }
  };

  // Refresh the Android background-use status when the app comes back to the front.
  useEffect(() => {
    const refresh = () => {
      if (!isBackgroundUsageAvailable()) {
        setBackgroundAllowed(true);
        return;
      }
      setBackgroundAllowed(isBackgroundUsageAllowed());
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  // Keeps scanning on its own while a live session exists and data is missing.
  useEffect(() => {
    const vault = activeVault;
    if (!vault || vault.source !== 'live_session' || !isAndroidApp()) return;
    const needsScan = vault.hasMoreThreads === true || vault.friends.some(friendNeedsDeepScan);
    if (!needsScan) return;
    if (autoScanRef.current === vault.accountKey) return;
    // Reopening the app should not start another sweep straight away.
    if (Date.now() - (vault.lastScanAt || 0) < AUTO_SCAN_COOLDOWN_MS) return;
    const cookie = resolveActiveCookie(vault.accountKey);
    if (!cookie) return;
    autoScanRef.current = vault.accountKey;
    void scanReelsDeep(vault.accountKey, cookie);
  }, [activeVault?.accountKey, activeVault?.hasMoreThreads, activeVault?.lastScanAt]);

  const handleSwitchVault = async (accountKey: string) => {
    const target = vaults.find((v) => v.accountKey === accountKey);
    if (!target) return;
    await persistAndActivateVault(target);
    showToast(`Switched to ${target.username}`);
  };

  const handleDeleteVault = async (accountKey: string) => {
    await deleteAccountVault(accountKey);
    const remaining = await listSavedVaults();
    setVaults(remaining);
    if (activeVault?.accountKey === accountKey) {
      const next = remaining[0] || null;
      setActiveVault(next);
      setSelectedFriendId(next?.friends[0]?.id || null);
    }
    showToast('Removed vault');
  };

  const handlePurgeAll = async () => {
    await purgeAllVaults();
    setVaults([]);
    setActiveVault(null);
    setSelectedFriendId(null);
    setSearchQuery('');
    setActiveFilter('all');
    showToast('All local IndexedDB vaults cleared');
  };

  const handleExportActiveJson = () => {
    if (!activeVault) return;
    const blob = new Blob([JSON.stringify(activeVault.friends, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `reel-wrapped-${activeVault.username.toLowerCase().replace(/[^a-z0-9_]/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Exported local vault JSON');
  };

  const handleFetchFollows = async (mode: 'auto' | 'interactive' = 'auto', forceFresh = false) => {
    if (!activeVault || isFetchingFollows) return;
    if (!isAndroidApp()) {
      const msg = 'Follow check from your live Instagram session requires the Android app.';
      setFollowError(msg);
      showToast(msg);
      return;
    }
    if (scanRunRef.current) {
      scanAbortRef.current = true;
    }
    const liveCookie = getAndroidSavedCookies();
    const cookie = liveCookie || resolveActiveCookie(activeVault.accountKey);
    if (liveCookie) {
      saveSessionCookieForAccount(activeVault.accountKey, liveCookie);
    }
    if (!cookie) {
      const msg = 'Your Instagram session expired. Sign in again to check follows.';
      setFollowError(msg);
      setSessionIssue(msg);
      return;
    }
    const accountKey = activeVault.accountKey;
    const prevMeta = activeVault.followCheckMeta;
    const prevFollowers = activeVault.followers || [];
    const prevFollowing = activeVault.following || [];
    const canResume =
      !forceFresh &&
      (prevFollowers.length > 0 || prevFollowing.length > 0) &&
      Boolean(
        prevMeta?.followersComplete === false ||
          prevMeta?.followingComplete === false ||
          prevMeta?.followersNextMaxId ||
          prevMeta?.followingNextMaxId ||
          (prevMeta?.expectedFollowers && prevFollowers.length < Math.floor(prevMeta.expectedFollowers * 0.9)) ||
          (prevMeta?.expectedFollowing && prevFollowing.length < Math.floor(prevMeta.expectedFollowing * 0.9))
      );
    const resumeState: FollowListsResumeState | null = canResume
      ? {
          followers: prevFollowers,
          following: prevFollowing,
          followersComplete: prevMeta?.followersComplete,
          followingComplete: prevMeta?.followingComplete,
          expectedFollowers: prevMeta?.expectedFollowers,
          expectedFollowing: prevMeta?.expectedFollowing,
          followersNextMaxId: prevMeta?.followersNextMaxId,
          followingNextMaxId: prevMeta?.followingNextMaxId,
        }
      : null;
    setFollowError(null);
    setIsFetchingFollows(true);
    try {
      const res = await syncFollowLists(accountKey, cookie, {
        viewerUsername: activeVault.username,
        mode,
        resume: resumeState,
      });
      setVaults(await listSavedVaults());
      if (res.followers.length === 0 && res.following.length === 0) {
        const msg = res.error || 'Could not load both followers and following lists. Sign in again and retry.';
        setFollowError(msg);
        followAutoTriedRef.current = '';
        showToast(msg);
      } else if (res.followers.length === 0 || res.following.length === 0) {
        const msg = res.error || 'Loaded only one of the two lists. Tap Refresh to finish.';
        setFollowError(msg);
        showToast(msg);
      } else {
        setFollowError(res.error || null);
        showToast(`Follow check loaded: ${res.followers.length} followers, ${res.following.length} following`);
      }
    } catch (err: any) {
      const msg = err?.message || 'Could not load follow lists.';
      setFollowError(msg);
      followAutoTriedRef.current = '';
      showToast(msg);
    } finally {
      setIsFetchingFollows(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'follow') return;
    if (!activeVault || !isAndroidApp() || activeVault.source !== 'live_session') return;
    if (isFetchingFollows) return;
    const hasBoth =
      (activeVault.followers?.length || 0) > 0 && (activeVault.following?.length || 0) > 0;
    if (hasBoth) return;
    if (followAutoTriedRef.current === activeVault.accountKey) return;
    followAutoTriedRef.current = activeVault.accountKey;
    void handleFetchFollows();
  }, [activeTab, activeVault?.accountKey]);

  const navItems: Array<{ id: AppTab; label: string; icon: typeof Trophy }> = [
    { id: 'leaderboard', label: 'Leaderboard', icon: Trophy },
    { id: 'play', label: 'Play', icon: Gamepad2 },
    { id: 'dossier', label: 'Dossier', icon: BarChart3 },
    { id: 'ghost', label: 'Ghost Radar', icon: Eye },
    { id: 'feed', label: 'Feed Check', icon: Rss },
    { id: 'follow', label: 'Follow Check', icon: Users },
    { id: 'story', label: 'Story Card', icon: ImageIcon },
  ];

  const mobilePrimaryTabs: Array<{ id: AppTab; label: string; icon: typeof Trophy }> = [
    { id: 'leaderboard', label: 'Home', icon: Trophy },
    { id: 'follow', label: 'Follows', icon: Users },
    { id: 'play', label: 'Play', icon: Gamepad2 },
  ];

  const mobileMoreTabs: Array<{ id: AppTab; label: string; shortLabel: string; hint: string; icon: typeof Trophy }> = [
    { id: 'dossier', label: 'Dossier', shortLabel: 'Dossier', hint: 'Friend stats & AI roast', icon: BarChart3 },
    { id: 'ghost', label: 'Ghost Radar', shortLabel: 'Radar', hint: 'Watch & inspect reels', icon: Eye },
    { id: 'feed', label: 'Feed Check', shortLabel: 'Feed', hint: 'Feed & comment score', icon: Rss },
    { id: 'story', label: 'Story Card', shortLabel: 'Story', hint: '1080×1920 share card', icon: ImageIcon },
  ];

  const activeMoreTab = mobileMoreTabs.find((t) => t.id === activeTab) || null;
  const selectTab = (tab: AppTab) => {
    setActiveTab(tab);
    setIsMoreTabsOpen(false);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar (3-zone contract: Wordmark — Nav — 1 Primary Action) */}
      <header className="app-safe-top sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-6 py-3">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('leaderboard')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Logo className="w-8 h-8 shrink-0" />
            <span className="text-base font-display font-extrabold tracking-tight text-slate-900">
              {APP_NAME}
            </span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <DiscordLink />

            <button
              type="button"
              onClick={() => {
                // The tour spotlights leaderboard elements, so bring that tab back.
                setActiveTab('leaderboard');
                setIsTutorialOpen(true);
              }}
              aria-label={`How to use ${APP_NAME}`}
              className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-900 transition-all active:scale-95 cursor-pointer"
            >
              <HelpCircle className="w-4 h-4" />
            </button>

            <button
              type="button"
              data-tour="profile"
              onClick={() => setIsAccountsOpen(true)}
              aria-label={activeVault ? `Your profile and vaults (${activeVault.username})` : 'Manage vaults'}
              className="pl-1 pr-2 sm:pr-3 py-1 rounded-full border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
            >
              {activeVault ? (
                <Avatar
                  src={activeVault.viewerAvatar}
                  name={activeVault.username.replace(/^@/, '')}
                  size="sm"
                />
              ) : (
                <span className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center shrink-0">
                  <Database className="w-3.5 h-3.5" />
                </span>
              )}
              <span className="hidden sm:inline max-w-[9rem] truncate">
                {activeVault ? activeVault.username : 'Vaults'}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 pb-24 lg:pb-10">
        {isLoadingBoot ? (
          <div className="py-20 text-center text-sm text-slate-500">
            Loading local vault...
          </div>
        ) : !activeVault ? (
          <WelcomeView
            onImportZipFile={handleImportZipFile}
            onInstagramLoginSuccess={handleInstagramLoginSuccess}
            isBusy={isBusy}
            errorMessage={errorMessage}
          />
        ) : (
          <div className="flex flex-col lg:flex-row gap-8 items-start">
            {/* Desktop Left Sidebar (large screens & landscape tablets only) */}
            <aside className="hidden lg:block w-60 xl:w-64 shrink-0 sticky top-20 space-y-6">
              <div className="bg-white border border-slate-200 rounded-2xl p-3.5 space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-3 whitespace-nowrap transition-colors cursor-pointer ${
                        active
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
                <div className="space-y-0.5">
                  <div className="text-xs text-slate-500">Active Vault</div>
                  <div className="text-sm font-display font-bold text-slate-900 truncate">
                    {activeVault.username}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => globalFileInputRef.current?.click()}
                  className="w-full py-2 px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-[0.98] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 shrink-0" />
                  <span>Import JSON or ZIP</span>
                </button>
                <DiscordLink variant="pill" className="w-full" />
                <div className="pt-2.5 border-t border-slate-100 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-slate-400">Version</span>
                    <span className="text-[11px] font-mono text-slate-500">v{APP_VERSION_NAME}</span>
                  </div>
                  <button
                    type="button"
                    disabled={isCheckingUpdate}
                    onClick={() => void runUpdateCheck(true)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-[11px] font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-all active:scale-[0.98]"
                  >
                    <RefreshCw className={`w-3 h-3 shrink-0 ${isCheckingUpdate ? 'animate-spin' : ''}`} />
                    <span>{isCheckingUpdate ? 'Checking...' : 'Check for updates'}</span>
                  </button>
                </div>
                {updateStatus && <p className="text-[11px] text-slate-500 leading-snug">{updateStatus}</p>}
              </div>
            </aside>

            {/* Primary Content Viewport */}
            <div key={activeTab} className="anim-view flex-1 w-full min-w-0 space-y-3">
              {activeMoreTab && (
                <div className="lg:hidden flex flex-wrap items-center gap-1.5">
                  {mobileMoreTabs.map((item) => {
                    const Icon = item.icon;
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectTab(item.id)}
                        className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
                          active
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {activeTab === 'leaderboard' && (
                <LeaderboardView
                  allFriends={friends}
                  filteredFriends={filteredFriends}
                  globalStats={globalStats}
                  highlights={highlights}
                  highlightRange={highlightRange}
                  highlightRangeBounds={highlightRangeBounds}
                  onHighlightRangeChange={setHighlightRange}
                  canScanWatchHistory={
                    isAndroidApp() &&
                    activeVault.source === 'live_session' &&
                    isWatchHistoryScanAvailable()
                  }
                  isScanningWatch={isScanningWatch}
                  watchError={watchError}
                  onScanWatchHistory={handleScanWatchHistory}
                  showBackgroundPrompt={
                    isBackgroundUsageAvailable() && !backgroundAllowed && isScanningReels
                  }
                  onAllowBackgroundUse={handleAllowBackgroundUse}
                  searchQuery={searchQuery}
                  onSearchChange={setSearchQuery}
                  activeFilter={activeFilter}
                  onFilterChange={setActiveFilter}
                  sortBy={sortBy}
                  onSortChange={setSortBy}
                  onSelectFriend={(id) => {
                    setSelectedFriendId(id);
                    setActiveTab('dossier');
                  }}
                  onOpenWrappedStory={() => setIsWrappedOpen(true)}
                  onScanMore={activeVault.source === 'live_session' ? handleScanMore : undefined}
                  onPauseFriendScan={handlePauseFriendScan}
                  scanningFriendId={scanningFriendId}
                  conversationsLoaded={activeVault.scanOffset ?? friends.length}
                  totalConversations={activeVault.totalThreads}
                  hasMoreThreads={activeVault.hasMoreThreads}
                  isScanningReels={isScanningReels}
                  scanStatusText={scanStatusText}
                  onScanMoreReels={
                    isAndroidApp() && activeVault.source === 'live_session'
                      ? handleScanMoreReels
                      : undefined
                  }
                  onPauseReelsScan={handlePauseReelsScan}
                />
              )}

              {activeTab === 'play' && (
                <PlayView
                  friends={friends}
                  username={activeVault.username}
                  avatar={activeVault.viewerAvatar}
                />
              )}

              {activeTab === 'dossier' && (
                <DossierView
                  friends={friends}
                  selectedFriend={selectedFriend}
                  onSelectFriend={(id) => setSelectedFriendId(id)}
                  onOpenGhostRadar={() => setActiveTab('ghost')}
                  onOpenStoryCard={() => setActiveTab('story')}
                  onSaveAiAnalysis={handleSaveAiAnalysis}
                />
              )}

              {activeTab === 'ghost' && (
                <GhostRadarView
                  friends={friends}
                  selectedFriend={selectedFriend}
                  onSelectFriend={(id) => setSelectedFriendId(id)}
                  onOpenSpectator={(friend, index) => setSpectatorState({ friend, index })}
                />
              )}

              {activeTab === 'feed' && (
                <FeedCheckView
                  record={activeVault.feedScan || null}
                  isScanning={isScanningFeed}
                  error={feedError}
                  canScan={isFeedScanAvailable()}
                  onScan={handleScanFeed}
                  commentRecord={activeVault.commentCheck || null}
                  isScanningComments={isScanningComments}
                  commentError={commentError}
                  canScanComments={isCommentCheckAvailable()}
                  onScanComments={handleScanComments}
                />
              )}

              {activeTab === 'follow' && (
                <FollowCheckView
                  followers={activeVault.followers || []}
                  following={activeVault.following || []}
                  meta={activeVault.followCheckMeta}
                  progress={followProgress}
                  isRefreshing={isFetchingFollows}
                  error={followError}
                  onRefresh={() => void handleFetchFollows('auto', false)}
                  onRestart={() => void handleFetchFollows('auto', true)}
                  onOpenPage={() => void handleFetchFollows('interactive', false)}
                />
              )}

              {activeTab === 'story' && (
                <StoryExporterView
                  friends={friends}
                  selectedFriend={selectedFriend}
                  onSelectFriend={(id) => setSelectedFriendId(id)}
                />
              )}
            </div>
          </div>
        )}
        <SiteFooter />
      </main>

      {/* Mobile & Tablet Bottom Nav (4 clean labeled tabs + More sheet) */}
      {activeVault && isMoreTabsOpen && (
        <div
          className="lg:hidden fixed inset-0 z-30 bg-slate-950/30 backdrop-blur-[1px]"
          onClick={() => setIsMoreTabsOpen(false)}
        >
          <div
            role="menu"
            aria-label="More views"
            onClick={(e) => e.stopPropagation()}
            style={{ bottom: 'calc(4.5rem + env(safe-area-inset-bottom, 0px))' }}
            className="anim-pop fixed left-3 right-3 max-w-lg mx-auto bg-white border border-slate-200 rounded-2xl p-3 shadow-2xl grid grid-cols-2 gap-2"
          >
            {mobileMoreTabs.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  onClick={() => selectTab(item.id)}
                  className={`p-3 rounded-xl border text-left flex items-start gap-2.5 transition-colors cursor-pointer ${
                    active
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : 'border-slate-100 bg-slate-50/70 text-slate-800 hover:bg-slate-100'
                  }`}
                >
                  <span
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      active ? 'bg-rose-600 text-white' : 'bg-white text-slate-700 border border-slate-200'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-bold leading-tight">{item.label}</span>
                    <span className="block text-[10px] text-slate-500 mt-0.5 leading-snug">{item.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {activeVault && (
        <nav
          aria-label="Mobile navigation"
          data-tour="tabs"
          className="app-safe-bottom lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-xs border-t border-slate-200 px-2 py-1.5"
        >
          <div className="max-w-lg mx-auto grid grid-cols-4 gap-1">
            {mobilePrimaryTabs.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  className={`py-1.5 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                    active ? 'text-rose-600 bg-rose-50' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span className="leading-tight">{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setIsMoreTabsOpen((open) => !open)}
              aria-label="More views"
              aria-expanded={isMoreTabsOpen}
              aria-current={activeMoreTab ? 'page' : undefined}
              className={`py-1.5 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                activeMoreTab || isMoreTabsOpen ? 'text-rose-600 bg-rose-50' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
              <span className="leading-tight">{activeMoreTab ? activeMoreTab.shortLabel : 'More'}</span>
            </button>
          </div>
        </nav>
      )}

      {/* Hidden Shared Multi-File Input */}
      <input
        ref={globalFileInputRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream"
        aria-label="Import an Instagram export ZIP file"
        onChange={async (e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            await handleImportZipFile(files);
            e.target.value = '';
          }
        }}
        className="hidden"
      />

      {/* Modals */}
      <WrappedStoryModal
        isOpen={isWrappedOpen}
        friends={friends}
        globalStats={globalStats}
        onClose={() => setIsWrappedOpen(false)}
        onGoToExporter={() => setActiveTab('story')}
      />

      <SpectatorModal
        friend={spectatorState?.friend || null}
        initialIndex={spectatorState?.index || 0}
        onClose={() => setSpectatorState(null)}
      />

      <AccountsModal
        isOpen={isAccountsOpen}
        vaults={vaults}
        activeAccountKey={activeVault?.accountKey || ''}
        onSwitchVault={handleSwitchVault}
        onDeleteVault={handleDeleteVault}
        onPurgeAll={handlePurgeAll}
        onExportActiveJson={handleExportActiveJson}
        onTriggerImport={() => globalFileInputRef.current?.click()}
        onInstagramLoginSuccess={handleInstagramLoginSuccess}
        startInLogin={accountsStartInLogin}
        appVersion={APP_VERSION_NAME}
        isCheckingUpdate={isCheckingUpdate}
        updateStatus={updateStatus}
        onCheckUpdate={() => void runUpdateCheck(true)}
        onClose={() => {
          setIsAccountsOpen(false);
          setAccountsStartInLogin(false);
        }}
      />

      {sessionIssue && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="session-issue-title"
          className="fixed inset-0 z-[70] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-5 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <span className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </span>
              <div className="min-w-0">
                <h2 id="session-issue-title" className="text-base font-display font-bold text-slate-900">
                  Scan paused — please sign in again
                </h2>
                <p className="text-xs text-slate-600 leading-relaxed mt-1">{sessionIssue}</p>
              </div>
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              Everything already scanned stays saved on this device. Signing in again only refreshes the Instagram session so the scan can pick up where it left off.
            </p>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  setSessionIssue(null);
                  setAccountsStartInLogin(true);
                  setIsAccountsOpen(true);
                }}
                className="w-full py-2.5 px-4 rounded-xl brand-gradient text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer hover:opacity-95"
              >
                <LogIn className="w-4 h-4" />
                <span>Sign in again</span>
              </button>
              <button
                type="button"
                onClick={() => setSessionIssue(null)}
                className="w-full py-2.5 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      )}

      <UpdateNotice
        info={updateInfo}
        dismissed={updateDismissed}
        onDismiss={() => setUpdateDismissed(true)}
        onOpenBubble={() => setUpdateDismissed(false)}
      />

      <OnboardingTutorial isOpen={isTutorialOpen} onFinish={finishTutorial} />

      {/* Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          className="anim-toast fixed bottom-20 lg:bottom-6 right-4 sm:right-6 z-50 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-medium shadow-lg"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
