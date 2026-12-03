import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Database,
  Eye,
  Film,
  Image as ImageIcon,
  Trophy,
  Upload,
} from 'lucide-react';
import type { AccountVault, AiDossierAnalysis, FilterType, FriendDossier, SortField } from './types/reel';
import { DEMO_FRIENDS } from './lib/demoData';
import { filterAndSortFriends } from './lib/filter';
import { parseInstagramExportFiles } from './lib/instagramParser';
import { extractInstagramJsonFromZip } from './lib/zipParser';
import { aggregateGlobalStats, computeNightScore, computeRatio } from './lib/telemetry';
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
import type { InstagramAuthSuccessPayload } from './components/InstagramLoginForm';
import { androidScanSession, androidScanThread, isAndroidApp } from './lib/androidBridge';

type AppTab = 'leaderboard' | 'dossier' | 'ghost' | 'story';

export default function App() {
  const [vaults, setVaults] = useState<AccountVault[]>([]);
  const [activeVault, setActiveVault] = useState<AccountVault | null>(null);
  const [selectedFriendId, setSelectedFriendId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('leaderboard');

  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterType>('all');
  const [sortBy, setSortBy] = useState<SortField>('totalReels');

  const [isLoadingBoot, setIsLoadingBoot] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [scanningFriendId, setScanningFriendId] = useState<string | null>(null);

  const [isWrappedOpen, setIsWrappedOpen] = useState(false);
  const [isAccountsOpen, setIsAccountsOpen] = useState(false);
  const [spectatorState, setSpectatorState] = useState<{ friend: FriendDossier; index: number } | null>(null);

  const globalFileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
  };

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

  const handleLoadDemo = async () => {
    setErrorMessage(null);
    const demoVault: AccountVault = {
      accountKey: 'demo_syndicate',
      username: 'Demo Syndicate',
      source: 'demo',
      updatedAt: Date.now(),
      detectedViewerName: 'You',
      friends: DEMO_FRIENDS,
    };
    await persistAndActivateVault(demoVault);
    showToast('Loaded Demo Syndicate (6 threads saved locally)');
  };

  const handleImportJsonFiles = async (fileList: FileList, viewerName: string) => {
    setIsBusy(true);
    setErrorMessage(null);
    try {
      const parsedInputs: Array<{ fileName: string; data: unknown }> = [];
      for (const file of Array.from(fileList)) {
        if (file.name.toLowerCase().endsWith('.zip')) {
          const zipFiles = await extractInstagramJsonFromZip(file);
          parsedInputs.push(...zipFiles);
        } else {
          const text = await file.text();
          const data = JSON.parse(text);
          parsedInputs.push({ fileName: file.name, data });
        }
      }
      if (parsedInputs.length === 0) {
        setErrorMessage('No valid Instagram DM JSON or ZIP files were found in the selected file(s).');
        return;
      }
      const result = parseInstagramExportFiles(parsedInputs, { viewerName });
      if (result.friends.length === 0) {
        setErrorMessage('No Reel shares were found in the selected file(s).');
        return;
      }

      const key = `import_${result.detectedViewerName.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'archive'}_${Date.now()}`;
      const vault: AccountVault = {
        accountKey: key,
        username: result.detectedViewerName,
        source: 'json_import',
        updatedAt: Date.now(),
        detectedViewerName: result.detectedViewerName,
        friends: result.friends,
      };
      await persistAndActivateVault(vault);
      showToast(
        `Imported ${result.friends.length} thread${result.friends.length === 1 ? '' : 's'} from ${result.filesProcessed} file${result.filesProcessed === 1 ? '' : 's'}`
      );
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not parse the selected files.');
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

  const handleConnectSession = async (sessionCookie: string) => {
    setIsBusy(true);
    setErrorMessage(null);
    try {
      let username = 'instagram_user';
      let friendsList: FriendDossier[] = [];
      let normalizedCookie = sessionCookie;

      if (isAndroidApp()) {
        const result = await androidScanSession(sessionCookie, 3);
        if (!result.ok) {
          setErrorMessage(result.message);
          return;
        }
        username = result.username;
        friendsList = result.friends;
        normalizedCookie = result.sessionCookie;
      } else {
        const res = await fetch('/api/ig/scan-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionCookie, pages: 3 }),
        });
        const data = await res.json();
        if (!res.ok || data.status !== 'ok') {
          setErrorMessage(data.message || 'Instagram rejected the session cookie.');
          return;
        }
        friendsList = Array.isArray(data.friends) ? data.friends : [];
        username = String(data.username || 'instagram_user');
      }

      if (friendsList.length === 0) {
        setErrorMessage('Inbox connected, but zero DM threads were returned.');
        return;
      }
      const accountKey = `live_${username.toLowerCase().replace(/[^a-z0-9_]/g, '')}`;
      saveSessionCookieForAccount(accountKey, normalizedCookie);
      const vault: AccountVault = {
        accountKey,
        username: `@${username}`,
        source: 'live_session',
        updatedAt: Date.now(),
        detectedViewerName: username,
        friends: friendsList,
      };
      await persistAndActivateVault(vault);
      showToast(`Connected @${username} (${friendsList.length} threads scanned)`);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not reach the local server proxy.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleInstagramLoginSuccess = async (payload: InstagramAuthSuccessPayload) => {
    setErrorMessage(null);
    const username = String(payload.username || 'instagram_user').replace(/^@/, '');
    const accountKey = `live_${username.toLowerCase().replace(/[^a-z0-9_]/g, '') || Date.now()}`;
    if (payload.sessionCookie) {
      saveSessionCookieForAccount(accountKey, payload.sessionCookie);
    }
    const vault: AccountVault = {
      accountKey,
      username: `@${username}`,
      source: 'live_session',
      updatedAt: Date.now(),
      detectedViewerName: username,
      friends: payload.friends,
    };
    await persistAndActivateVault(vault);
    showToast(
      `Signed in as @${username} (${payload.friends.length} ${payload.friends.length === 1 ? 'thread' : 'threads'} scanned)`
    );
  };

  const handleScanMore = async (friend: FriendDossier) => {
    if (!activeVault || !friend.threadId || !friend.oldestCursor) return;
    const cookie = getSessionCookieForAccount(activeVault.accountKey);
    if (!cookie) {
      showToast('Live session cookie expired from memory. Reconnect session to scan older messages.');
      return;
    }

    setScanningFriendId(friend.id);
    try {
      let data: any;
      if (isAndroidApp()) {
        data = await androidScanThread(cookie, friend.threadId, friend.oldestCursor, 5);
        if (!data.ok) {
          showToast(data.message || 'Could not load older messages.');
          return;
        }
      } else {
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
        data = await res.json();
        if (!res.ok || data.status !== 'ok') {
          showToast(data.message || 'Could not load older messages.');
          return;
        }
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
      setScanningFriendId(null);
    }
  };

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

  const navItems: Array<{ id: AppTab; label: string; icon: typeof Trophy }> = [
    { id: 'leaderboard', label: 'Leaderboard', icon: Trophy },
    { id: 'dossier', label: 'Dossier', icon: BarChart3 },
    { id: 'ghost', label: 'Ghost Radar', icon: Eye },
    { id: 'story', label: 'Story Card', icon: ImageIcon },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar (3-zone contract: Wordmark — Nav — 1 Primary Action) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-6 py-3">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('leaderboard')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span className="w-8 h-8 rounded-xl brand-gradient text-white flex items-center justify-center shrink-0">
              <Film className="w-4 h-4" />
            </span>
            <span className="text-base font-display font-extrabold tracking-tight text-slate-900">
              Reel Wrapped
            </span>
          </button>

          {activeVault && (
            <nav aria-label="Primary views" className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                      active
                        ? 'text-slate-900 border-rose-600 font-semibold'
                        : 'border-transparent hover:text-slate-900'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
          )}

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsAccountsOpen(true)}
              aria-label={activeVault ? `Manage vaults (${activeVault.username})` : 'Manage vaults'}
              className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <Database className="w-3.5 h-3.5 text-slate-500" />
              <span>{activeVault ? activeVault.username : 'Vaults'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 pb-24 md:pb-10">
        {isLoadingBoot ? (
          <div className="py-20 text-center text-sm text-slate-500">
            Loading local vault...
          </div>
        ) : !activeVault ? (
          <WelcomeView
            onLoadDemo={handleLoadDemo}
            onImportJsonFiles={handleImportJsonFiles}
            onConnectSession={handleConnectSession}
            onInstagramLoginSuccess={handleInstagramLoginSuccess}
            isBusy={isBusy}
            errorMessage={errorMessage}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
            {/* Desktop Left Sidebar */}
            <aside className="hidden md:block md:col-span-3 lg:col-span-3 sticky top-20 space-y-6">
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-3 transition-colors cursor-pointer ${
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

              <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                <div className="space-y-0.5">
                  <div className="text-xs text-slate-500">Active Vault</div>
                  <div className="text-sm font-display font-bold text-slate-900 truncate">
                    {activeVault.username}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => globalFileInputRef.current?.click()}
                  className="w-full py-2 px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import JSON or ZIP</span>
                </button>
              </div>
            </aside>

            {/* Primary Content Viewport */}
            <div className="md:col-span-9 lg:col-span-9 min-w-0">
              {activeTab === 'leaderboard' && (
                <LeaderboardView
                  allFriends={friends}
                  filteredFriends={filteredFriends}
                  globalStats={globalStats}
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
                  scanningFriendId={scanningFriendId}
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
      </main>

      {/* Mobile Bottom Nav (compact <= 15% height) */}
      {activeVault && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-xs border-t border-slate-200 px-2 py-1.5 grid grid-cols-4 gap-1"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1.5 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
                  active ? 'text-rose-600 bg-rose-50' : 'text-slate-500'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Hidden Shared Multi-File Input */}
      <input
        ref={globalFileInputRef}
        type="file"
        accept=".json,application/json,.zip,application/zip"
        multiple
        aria-label="Import additional Instagram JSON or ZIP files"
        onChange={async (e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            await handleImportJsonFiles(files, '');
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
        onClose={() => setIsAccountsOpen(false)}
      />

      {/* Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-50 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-medium shadow-lg"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
