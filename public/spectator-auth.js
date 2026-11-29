// ============================================================================
// REEL WRAPPED '25 • MULTI-USER LOGIN GATE, IN-APP REEL SPECTATOR & LIVE SYNC
// 100% Local Privacy • Multi-Account Vault Switcher • Zero External Redirects
// ============================================================================

// Service worker is managed by index.html for offline PWA caching


const IN_APP_REEL_STREAMS = [
  "https://assets.mixkit.co/videos/preview/mixkit-girl-in-neon-light-dancing-40031-large.mp4",
  "https://assets.mixkit.co/videos/preview/mixkit-man-dancing-under-changing-lights-32809-large.mp4",
  "https://assets.mixkit.co/videos/preview/mixkit-tree-with-yellow-flowers-1173-large.mp4",
  "https://assets.mixkit.co/videos/preview/mixkit-waves-in-the-water-1164-large.mp4"
];

const MULTI_USER_STORAGE_KEY = 'ReelWrapped_MultiUserAccounts_v2';
const ACTIVE_USER_STORAGE_KEY = 'ReelWrapped_ActiveUsername_v2';

let spectatorFriendId = null;
let spectatorReelIdx = 0;
let spectatorMuted = false;
let pending2faState = null;

window.getReelWrappedApiUrl = function(path) {
  const custom = (localStorage.getItem('reelwrapped_backend_url') || '').trim().replace(/\/+$/, '');
  if (custom) return custom + path;
  return path;
};

window.saveCustomBackendUrl = function() {
  const val = (document.getElementById('custom-backend-input')?.value || '').trim().replace(/\/+$/, '');
  if (val) {
    localStorage.setItem('reelwrapped_backend_url', val);
    if (typeof showToast === 'function') showToast(`✅ Saved backend URL: ${val}`);
  } else {
    localStorage.removeItem('reelwrapped_backend_url');
    if (typeof showToast === 'function') showToast('🔄 Reset backend to default relative URL');
  }
};

// ============================================================================
// 1. MULTI-USER ACCOUNT STORE (ISOLATED VAULTS PER ACCOUNT)
// ============================================================================
function loadSavedAccountsMap() {
  try {
    const raw = localStorage.getItem(MULTI_USER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (_) {}
  return {};
}

function saveAccountsMap(map) {
  try {
    localStorage.setItem(MULTI_USER_STORAGE_KEY, JSON.stringify(map));
  } catch (_) {}
}

function getActiveAccountUsername() {
  return localStorage.getItem(ACTIVE_USER_STORAGE_KEY) || localStorage.getItem('rw_active_account') || '';
}

function setActiveAccountUsername(username) {
  if (username) {
    localStorage.setItem(ACTIVE_USER_STORAGE_KEY, username);
    localStorage.setItem('rw_active_account', username);
  } else {
    localStorage.removeItem(ACTIVE_USER_STORAGE_KEY);
    localStorage.removeItem('rw_active_account');
  }
  updateHeaderAccountBadge();
}

function saveUserAccountVault(username, modeLabel, friendsList, sessionData = null, avatarUrl = '', profileStats = null) {
  const clean = String(username || 'local_user').replace(/^@/, '').trim() || 'local_user';
  const map = loadSavedAccountsMap();
  const totalReels = (friendsList || []).reduce((s, f) => s + (f.totalReels || 0), 0);
  const totalLikes = (friendsList || []).reduce((s, f) => s + (f.totalReelLikes || 0), 0);
  const totalComments = (friendsList || []).reduce((s, f) => s + (f.totalReelComments || 0), 0);
  const existing = map[clean] || {};

  // Aggregate hashtags across friends
  const hashtagMap = {};
  (friendsList || []).forEach(f => {
    (f.hashtags || []).forEach(h => {
      hashtagMap[h.tag] = (hashtagMap[h.tag] || 0) + (h.count || 1);
    });
  });
  const topHashtags = Object.entries(hashtagMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([tag, count]) => ({ tag, count }));

  map[clean] = {
    username: clean,
    mode: modeLabel || existing.mode || 'Local Vault',
    updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    totalReels,
    totalLikes: profileStats?.totalLikes || totalLikes || existing.totalLikes || 0,
    totalComments: profileStats?.totalComments || totalComments || existing.totalComments || 0,
    followers: profileStats?.followers || existing.followers || 0,
    following: profileStats?.following || existing.following || 0,
    postsCount: profileStats?.postsCount || existing.postsCount || 0,
    mostSharedHashtag: profileStats?.mostSharedHashtag || topHashtags[0]?.tag || existing.mostSharedHashtag || '#reels',
    hashtags: (profileStats?.hashtags && profileStats.hashtags.length > 0) ? profileStats.hashtags : (topHashtags.length > 0 ? topHashtags : existing.hashtags || []),
    profileStats: profileStats || existing.profileStats || null,
    threadCount: (friendsList || []).length,
    friends: friendsList,
    session: sessionData || existing.session || null,
    avatar: avatarUrl || profileStats?.profilePicUrl || existing.avatar || ''
  };
  saveAccountsMap(map);
  setActiveAccountUsername(clean);
  renderMultiUserListUI();
  updateHeaderAccountBadge();
}

window.getActiveAccountAuthSession = function() {
  const active = getActiveAccountUsername();
  const map = loadSavedAccountsMap();
  return map[active]?.session || null;
};

window.switchToSavedAccount = async function(username) {
  if (typeof playUiPop === 'function') playUiPop(620);
  const clean = String(username || '').replace(/^@/, '').trim();
  if (!clean) return;

  if (typeof showToast === 'function') {
    showToast(`🔄 Switching account to @${clean}...`);
  }

  // 1. Notify server to switch active account namespace, session & vault
  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/switch-account'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: clean })
    });
    if (res.ok) {
      const serverData = await res.json();
      if (serverData.status === 'ok') {
        let friendsList = serverData.friends || [];
        if (clean === 'demo_syndicate' && (!friendsList || friendsList.length === 0)) {
          friendsList = window.DEFAULT_FRIENDS || [];
        }
        saveUserAccountVault(clean, serverData.hasSession ? 'Saved Session' : (clean === 'demo_syndicate' ? 'Interactive Demo' : 'Offline Vault'), friendsList);
        setActiveAccountUsername(clean);
        enrichFriendsWithPlayableStreams(friendsList);
        window.FRIENDS = friendsList;
        if (typeof FRIENDS !== 'undefined') FRIENDS = friendsList;
        if (friendsList.length > 0) {
          window.currentFriendId = friendsList[0].id;
          if (typeof currentFriendId !== 'undefined') currentFriendId = friendsList[0].id;
        } else {
          window.currentFriendId = null;
          if (typeof currentFriendId !== 'undefined') currentFriendId = null;
        }
        if (typeof window.saveFriendsToIndexedDB === 'function') {
          await window.saveFriendsToIndexedDB(friendsList);
        }
        if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
        if (typeof window.filterFriendsList === 'function') window.filterFriendsList();
        if (typeof window.selectFriend === 'function') {
          window.selectFriend(window.currentFriendId);
        }
        window.triggerGlobalCountRollup(700);
        closeStartLoginGate();
        renderMultiUserListUI();
        const totalCount = friendsList.reduce((s, f) => s + (f.totalReels || 0), 0);
        if (typeof showToast === 'function') {
          showToast(`✅ Switched to @${clean} (${totalCount.toLocaleString()} reels, ${friendsList.length} threads)`);
        }
        return;
      }
    }
  } catch (e) {
    console.warn('Switch account API fallback to local storage:', e);
  }

  // Fallback to local map if server is unreachable
  const map = loadSavedAccountsMap();
  const acct = map[clean];
  const fallbackFriends = (acct && Array.isArray(acct.friends) && acct.friends.length)
    ? acct.friends
    : (clean === 'demo_syndicate' ? (window.DEFAULT_FRIENDS || []) : []);
  if (!fallbackFriends || !fallbackFriends.length) return;

  setActiveAccountUsername(clean);
  enrichFriendsWithPlayableStreams(fallbackFriends);
  window.FRIENDS = fallbackFriends;
  if (typeof FRIENDS !== 'undefined') FRIENDS = fallbackFriends;
  window.currentFriendId = window.FRIENDS[0].id;
  if (typeof currentFriendId !== 'undefined') currentFriendId = window.FRIENDS[0].id;

  if (typeof window.saveFriendsToIndexedDB === 'function') {
    await window.saveFriendsToIndexedDB(window.FRIENDS);
  }
  if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
  if (typeof window.filterFriendsList === 'function') window.filterFriendsList();
  if (typeof window.selectFriend === 'function') window.selectFriend(window.currentFriendId);

  window.triggerGlobalCountRollup(700);
  closeStartLoginGate();
  renderMultiUserListUI();
  if (typeof showToast === 'function') {
    showToast(`✅ Switched to @${clean} (${acct.totalReels.toLocaleString()} reels)`);
  }
};

window.removeSavedAccount = async function(username, ev) {
  if (ev) ev.stopPropagation();
  const map = loadSavedAccountsMap();
  delete map[username];
  saveAccountsMap(map);

  // Clear Android CookieManager session so old credentials are forgotten
  if (window.Capacitor?.Plugins?.InstagramAuth?.clearSession) {
    try {
      await window.Capacitor.Plugins.InstagramAuth.clearSession();
    } catch (e) {
      console.warn('clearSession error:', e);
    }
  }

  const currentActive = getActiveAccountUsername();
  const remaining = Object.keys(map);

  if (currentActive === username || !currentActive) {
    if (remaining.length > 0) {
      await window.switchToSavedAccount(remaining[0]);
    } else {
      // Full Reset: No accounts remain on device
      setActiveAccountUsername('');
      try { localStorage.removeItem('rw_active_account'); } catch (_) {}

      window.FRIENDS = [];
      if (typeof FRIENDS !== 'undefined') FRIENDS = [];
      window.currentFriendId = null;
      if (typeof currentFriendId !== 'undefined') currentFriendId = null;

      // Clear IndexedDB
      if (typeof window.clearAppCache === 'function') {
        try { await window.clearAppCache(); } catch (_) {}
      } else if (typeof window.saveFriendsToIndexedDB === 'function') {
        try { await window.saveFriendsToIndexedDB([]); } catch (_) {}
      }

      // Close profile modal if open
      const profModal = document.getElementById('modal-profile');
      if (profModal) profModal.classList.add('hidden');

      // Reset all views
      if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
      if (typeof window.filterFriendsList === 'function') window.filterFriendsList();
      if (typeof window.renderLeaderboard === 'function') window.renderLeaderboard([]);
      if (typeof window.selectFriend === 'function') window.selectFriend(null);
      if (typeof updateHeaderAccountBadge === 'function') updateHeaderAccountBadge();

      // Open the clean start login gate
      window.openStartLoginGate();
    }
  }

  renderMultiUserListUI();
  if (typeof showToast === 'function') {
    showToast(`🗑️ Removed @${username} & reset app`);
  }
};

window.addNewInstagramAccount = async function() {
  if (typeof playUiPop === 'function') playUiPop(580);
  const profModal = document.getElementById('modal-profile');
  if (profModal) profModal.classList.add('hidden');

  if (window.Capacitor?.Plugins?.InstagramAuth?.clearSession) {
    try {
      await window.Capacitor.Plugins.InstagramAuth.clearSession();
    } catch (_) {}
  }

  const isAndroid = Boolean(window.Capacitor?.isNativePlatform?.() || window.Capacitor?.Plugins?.InstagramAuth);
  if (isAndroid) {
    await window.launchChromeInteractiveLogin('https://www.instagram.com/accounts/login/', true);
  } else {
    window.openStartLoginGate();
  }
};

window.syncSavedAccountsFromServer = async function() {
  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/saved-accounts'));
    if (res.ok) {
      const data = await res.json();
      if (data.status === 'ok' && Array.isArray(data.accounts)) {
        const map = loadSavedAccountsMap();
        data.accounts.forEach(acct => {
          if (!map[acct.username]) {
            map[acct.username] = {
              username: acct.username,
              mode: acct.hasSession ? 'Saved Session' : 'Offline Vault',
              updatedAt: new Date(acct.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              totalReels: acct.totalReels || 0,
              threadCount: acct.friendCount || 0,
              friends: [],
            };
          } else {
            if (acct.totalReels) map[acct.username].totalReels = acct.totalReels;
            if (acct.friendCount) map[acct.username].threadCount = acct.friendCount;
          }
        });
        saveAccountsMap(map);
        if (data.activeUser && !getActiveAccountUsername()) {
          setActiveAccountUsername(data.activeUser);
        }
        renderMultiUserListUI();
      }
    }
  } catch (_) {}
};

function getInitials(username) {
  if (!username) return 'RW';
  const clean = String(username).replace(/^@/, '').replace(/[^a-zA-Z0-9]/g, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  if (parts.length === 1 && parts[0].length >= 2) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase() || 'RW';
}

function updateHeaderAccountBadge() {
  const active = getActiveAccountUsername() || 'demo.mode';
  const map = loadSavedAccountsMap();
  const currentAccount = map[active] || {};
  const avatarUrl = currentAccount.avatar || '';

  const badgeBtn = document.getElementById('header-multiuser-btn');
  if (badgeBtn) {
    badgeBtn.innerHTML = `
      <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
      <span class="truncate max-w-[95px]">@${active}</span>
      <span class="text-[9px] opacity-70">⇄</span>
    `;
  }
  const initials = getInitials(active);
  const userHeaderAvatar = document.getElementById('user-header-avatar');
  if (userHeaderAvatar) {
    if (avatarUrl) {
      userHeaderAvatar.innerHTML = `<img src="${avatarUrl}" alt="${active}" class="w-full h-full rounded-full object-cover">`;
    } else {
      userHeaderAvatar.innerHTML = `<span id="user-header-initials" class="text-white text-[10px] font-black">${initials}</span>`;
    }
  }

  const profileInitials = document.getElementById('profile-initials-display');
  if (profileInitials) {
    if (avatarUrl) {
      profileInitials.innerHTML = `<img src="${avatarUrl}" alt="${active}" class="w-full h-full rounded-full object-cover">`;
    } else {
      profileInitials.innerHTML = initials;
    }
  }

  const profileHandle = document.getElementById('profile-handle-display');
  if (profileHandle) profileHandle.innerText = `@${active}`;

  const profileTotalReels = document.getElementById('profile-total-reels');
  if (profileTotalReels) {
    const reelsCount = currentAccount.totalReels || (window.FRIENDS || []).reduce((s, f) => s + (f.totalReels || 0), 0);
    profileTotalReels.innerText = `${reelsCount.toLocaleString()} Reels`;
  }

  const profileTotalLikes = document.getElementById('profile-total-likes');
  if (profileTotalLikes) {
    const lk = currentAccount.totalLikes || currentAccount.profileStats?.totalLikes || (window.FRIENDS || []).reduce((s, f) => s + (f.totalReelLikes || 0), 0);
    profileTotalLikes.innerText = lk > 0 ? (lk >= 1000 ? `${(lk / 1000).toFixed(1)}K` : lk.toLocaleString()) : '0';
  }

  const profileTotalComments = document.getElementById('profile-total-comments');
  if (profileTotalComments) {
    const cm = currentAccount.totalComments || currentAccount.profileStats?.totalComments || (window.FRIENDS || []).reduce((s, f) => s + (f.totalReelComments || 0), 0);
    profileTotalComments.innerText = cm > 0 ? (cm >= 1000 ? `${(cm / 1000).toFixed(1)}K` : cm.toLocaleString()) : '0';
  }

  const profileFollowers = document.getElementById('profile-followers-count');
  if (profileFollowers) {
    const fl = currentAccount.followers || currentAccount.profileStats?.followers || 0;
    profileFollowers.innerText = fl > 0 ? (fl >= 1000 ? `${(fl / 1000).toFixed(1)}K` : fl.toLocaleString()) : 'Active';
  }

  const profileTopHashtag = document.getElementById('profile-top-hashtag');
  if (profileTopHashtag) {
    profileTopHashtag.innerText = currentAccount.mostSharedHashtag || currentAccount.profileStats?.mostSharedHashtag || '#reels';
  }

  const profileHashtagsCloud = document.getElementById('profile-hashtags-cloud');
  if (profileHashtagsCloud) {
    const tags = currentAccount.hashtags || currentAccount.profileStats?.hashtags || [];
    if (tags.length === 0) {
      profileHashtagsCloud.innerHTML = `<span class="text-[10px] text-slate-400 font-mono">No profile hashtags indexed yet</span>`;
    } else {
      profileHashtagsCloud.innerHTML = tags.slice(0, 6).map((h, i) => `
        <span class="px-2 py-0.5 rounded-lg ${i === 0 ? 'bg-purple-100 text-purple-700 font-black' : 'bg-white text-slate-700 font-bold'} border border-slate-200 text-[10px] flex items-center gap-1">
          <span>${h.tag}</span>
          <span class="text-[9px] opacity-60 font-mono">${h.count}x</span>
        </span>
      `).join('');
    }
  }

  const profHeaders = document.querySelectorAll('#modal-profile h4');
  if (profHeaders.length > 0) profHeaders[0].innerText = `@${active}`;
}

function renderMultiUserListUI() {
  const map = loadSavedAccountsMap();
  const usernames = Object.keys(map);
  const active = getActiveAccountUsername();

  const containers = [
    document.getElementById('start-gate-accounts-list'),
    document.getElementById('profile-saved-accounts-list'),
    document.getElementById('vault-saved-accounts-list')
  ];

  containers.forEach(container => {
    if (!container) return;
    if (usernames.length === 0) {
      container.innerHTML = `
        <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-500 text-center">
          No saved accounts on this device yet. Connect an account below or import a JSON file.
        </div>
        <div class="pt-2">
          <button type="button" onclick="window.addNewInstagramAccount()" class="w-full py-2.5 px-3 rounded-xl bg-purple-50 hover:bg-purple-100 border border-purple-200 text-purple-700 font-black text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all cursor-pointer">
            <span>➕</span>
            <span>Add Instagram ID</span>
          </button>
        </div>
      `;
      return;
    }

    container.innerHTML = usernames.map(u => {
      const item = map[u];
      const isCurrent = u === active;
      const avatarHtml = item.avatar
        ? `<img src="${item.avatar}" alt="${u}" class="w-8 h-8 rounded-full object-cover shrink-0 border border-slate-200">`
        : `<div class="w-8 h-8 rounded-full brand-gradient-bg text-white font-black text-xs flex items-center justify-center shrink-0">${u.slice(0, 2).toUpperCase()}</div>`;

      return `
        <div onclick="switchToSavedAccount('${u}')" class="p-2.5 rounded-xl border flex items-center justify-between gap-2 cursor-pointer transition-all ${
          isCurrent
            ? 'bg-purple-50/90 border-purple-400 shadow-sm'
            : 'bg-white border-slate-200 hover:border-purple-300'
        }">
          <div class="flex items-center gap-2.5 min-w-0">
            ${avatarHtml}
            <div class="min-w-0 text-left">
              <div class="flex items-center gap-1.5">
                <span class="text-xs font-black text-slate-900 truncate">@${u}</span>
                ${isCurrent ? `<span class="px-1.5 py-0.2 rounded text-[8px] font-black bg-emerald-500 text-white uppercase">ACTIVE</span>` : ''}
              </div>
              <div class="text-[10px] font-mono text-slate-500 truncate">
                ${item.totalReels.toLocaleString()} reels • ${item.threadCount} threads • ${item.mode}
              </div>
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <span class="px-2 py-1 rounded-lg bg-slate-900 text-white text-[10px] font-bold">Switch →</span>
            <button type="button" onclick="removeSavedAccount('${u}', event)" class="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 text-xs font-bold" title="Remove account">✕</button>
          </div>
        </div>
      `;
    }).join('') + `
      <div class="pt-2">
        <button type="button" onclick="window.addNewInstagramAccount()" class="w-full py-2.5 px-3 rounded-xl bg-purple-50 hover:bg-purple-100 border border-purple-200 text-purple-700 font-black text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all cursor-pointer">
          <span>➕</span>
          <span>Add Another Instagram ID</span>
        </button>
      </div>
    `;
  });
}

window.openStartLoginGate = function() {
  renderMultiUserListUI();
  const gate = document.getElementById('modal-start-auth-gate');
  if (gate) gate.classList.remove('hidden');
};

window.closeStartLoginGate = function() {
  const gate = document.getElementById('modal-start-auth-gate');
  if (gate) gate.classList.add('hidden');
};

window.continueWithDemoProfile = function() {
  const demoStats = {
    totalLikes: 18420,
    totalComments: 2140,
    postsCount: 64,
    followers: 1840,
    following: 492,
    mostSharedHashtag: '#brainrot',
    mostSharedHashtagCount: 412,
    hashtags: [
      { tag: '#brainrot', count: 412, pct: '94%' },
      { tag: '#shitpost', count: 328, pct: '88%' },
      { tag: '#espressomemes', count: 215, pct: '76%' },
      { tag: '#techhumor', count: 180, pct: '64%' },
      { tag: '#catsoftiktok', count: 142, pct: '52%' }
    ]
  };
  saveUserAccountVault('demo_syndicate', 'Interactive Demo', window.DEFAULT_FRIENDS, null, 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=150&q=80', demoStats);
  window.switchToSavedAccount('demo_syndicate');
};

window.copyOneLinerCommand = function(cmdText, label) {
  navigator.clipboard?.writeText(cmdText);
  if (typeof showToast === 'function') showToast(`📋 Copied ${label} one-liner!`);
};

// ============================================================================
// 2. LIVE COUNTING SYMBOL (🔄) ANIMATION ENGINE (SMOOTH NON-ZERO ROLLUP)
// ============================================================================
window.animateNumberWithLoadingSymbol = function(el, targetValue, prefix = '', suffix = '', durationMs = 650) {
  if (!el) return;
  const target = Number(targetValue) || 0;
  if (el._countAnimFrame) cancelAnimationFrame(el._countAnimFrame);

  // Read current numeric value so we never reset/drop to 0 on re-scans!
  let startVal = typeof el._currentNumericVal === 'number'
    ? el._currentNumericVal
    : (parseInt((el.innerText || '').replace(/[^0-9]/g, '')) || 0);

  // If startVal is 0 and target is non-zero, start slightly below target for a quick roll-up
  if (startVal === 0 && target > 0) {
    startVal = Math.max(0, target - Math.min(150, Math.round(target * 0.1)));
  }
  if (startVal > target) startVal = target;
  if (startVal === target) {
    el._currentNumericVal = target;
    el.innerHTML = `${prefix}${target.toLocaleString()}${suffix}`;
    return;
  }

  const startTime = performance.now();
  function tick(now) {
    const elapsed = now - startTime;
    const progress = Math.min(1, elapsed / durationMs);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(startVal + (target - startVal) * eased);
    el._currentNumericVal = current;

    if (progress < 1) {
      el.innerHTML = `<span class="inline-block animate-spin text-[11px] mr-1 opacity-90">🔄</span>${prefix}${current.toLocaleString()}${suffix}`;
      el._countAnimFrame = requestAnimationFrame(tick);
    } else {
      el._currentNumericVal = target;
      el.innerHTML = `${prefix}${target.toLocaleString()}${suffix}`;
    }
  }
  el._countAnimFrame = requestAnimationFrame(tick);
};

window.triggerGlobalCountRollup = function(durationMs = 700) {
  const list = (window.FRIENDS && window.FRIENDS.length > 0) ? window.FRIENDS : (typeof FRIENDS !== 'undefined' && FRIENDS.length ? FRIENDS : []);
  if (!list || !list.length) return;

  const totalReels = list.reduce((acc, f) => acc + (Number(f.totalReels) || ((Number(f.friendCount) || 0) + (Number(f.youCount) || 0)) || 0), 0);
  const maxStreak = list.reduce((acc, f) => Math.max(acc, Number(f.bestStreak) || Number(f.streak) || 0), 0);
  const summaryEl = document.getElementById('banner-total-summary');
  const streakEl = document.getElementById('banner-peak-streak');

  if (summaryEl) {
    if (totalReels > 0) {
      window.animateNumberWithLoadingSymbol(
        summaryEl,
        totalReels,
        '',
        ` Reels Exchanged across ${list.length} top friends`,
        durationMs
      );
    } else {
      summaryEl.innerHTML = `<span class="inline-block animate-spin text-[11px] mr-1">🔄</span>Counting Reels across ${list.length} top friends...`;
    }
  }
  if (streakEl) streakEl.innerText = maxStreak > 0 ? `${maxStreak} Days` : `-- Days`;

  const f = list.find(x => x.id === window.currentFriendId) || list[0];
  if (f) {
    window.animateNumberWithLoadingSymbol(document.getElementById('dossier-total-reels'), f.totalReels, '', '', durationMs);
    window.animateNumberWithLoadingSymbol(document.getElementById('story-total-count'), f.totalReels, '', '', durationMs);
    window.animateNumberWithLoadingSymbol(
      document.getElementById('dossier-friend-stats'),
      f.friendCount,
      '',
      ` (${f.friendRatio}%)`,
      durationMs
    );
    window.animateNumberWithLoadingSymbol(
      document.getElementById('dossier-you-stats'),
      f.youCount,
      '',
      ` (${f.youRatio}%)`,
      durationMs
    );
  }

  document.querySelectorAll('[data-reel-count]').forEach(node => {
    const val = Number(node.getAttribute('data-reel-count') || 0);
    window.animateNumberWithLoadingSymbol(node, val, '', '', durationMs);
  });
};

const DEMO_FRIEND_IDS = new Set(['alex', 'sarah', 'marcus', 'priya', 'devon', 'elena']);

function enrichFriendsWithPlayableStreams(list) {
  if (!Array.isArray(list)) return;
  const activeUser = getActiveAccountUsername();
  const isDemoProfile = activeUser === 'demo_syndicate';
  list.forEach((f, fIdx) => {
    if (!Array.isArray(f.ghostMessages)) f.ghostMessages = [];
    const isDemoFriend = isDemoProfile || DEMO_FRIEND_IDS.has(String(f.id || ''));
    f.ghostMessages.forEach((m, mIdx) => {
      if (m.is_reel) {
        // Only attach fallback stock preview streams to Demo Mode profiles.
        // Real Instagram accounts use their authentic CDN video_url or Instagram Embed iframe.
        if (!m.video_url && isDemoFriend) {
          m.video_url = IN_APP_REEL_STREAMS[(fIdx + mIdx) % IN_APP_REEL_STREAMS.length];
        }
        if (!m.caption) {
          m.caption = `${m.creator ? m.creator + ' • ' : ''}${f.topGenre || 'Shared via Direct'}`;
        }
      }
    });
  });
}

function getPlayableReelItems(friend) {
  const msgs = (friend.ghostMessages || []).filter(m => m.is_reel);
  if (msgs.length > 0) return msgs;
  const isDemoFriend = DEMO_FRIEND_IDS.has(String(friend.id || '')) || getActiveAccountUsername() === 'demo_syndicate';
  return [{
    time: "02:45",
    sender: friend.name,
    is_me: false,
    is_reel: true,
    creator: (friend.creators && friend.creators[0]) ? friend.creators[0].handle : "@reels",
    video_url: isDemoFriend ? IN_APP_REEL_STREAMS[0] : "",
    caption: `${friend.topGenre || 'Shared Reel'} • Read-Only Local Preview`
  }];
}

// ============================================================================
// 3. LEADERBOARD, DOSSIER & IN-APP 9:16 REEL SPECTATOR
// ============================================================================
window.renderLeaderboard = function(list) {
  const container = document.getElementById('leaderboard-list');
  if (!container) return;
  const q = (document.getElementById('search-friends-input')?.value || '').trim();
  const allFriends = (window.FRIENDS && window.FRIENDS.length > 0) ? window.FRIENDS : (typeof FRIENDS !== 'undefined' && Array.isArray(FRIENDS) && FRIENDS.length ? FRIENDS : []);

  if (!list || !Array.isArray(list)) {
    list = allFriends;
  }

  if (!list || !list.length) {
    if (q) {
      container.innerHTML = `
        <div class="p-8 text-center text-xs text-slate-400 font-bold bg-slate-800/80 rounded-2xl border border-slate-700 space-y-2">
          <div>No friends match "<span class="text-white">${q}</span>"</div>
          <button onclick="clearSearch()" class="px-3 py-1 bg-slate-700 border border-slate-600 rounded-lg text-slate-200 hover:bg-slate-600 text-[11px] font-bold cursor-pointer">Clear Search</button>
        </div>
      `;
      return;
    }

    if (!allFriends || allFriends.length === 0) {
      const activeUser = (typeof getActiveAccountUsername === 'function') ? getActiveAccountUsername() : (localStorage.getItem('rw_active_account') || '');
      const savedMap = (typeof loadSavedAccountsMap === 'function') ? loadSavedAccountsMap() : {};
      const acctInfo = activeUser ? savedMap[activeUser] : null;
      const avatarUrl = acctInfo?.avatar || '';

      if (activeUser) {
        // User is authenticated! Keep dashboard chrome visible and never trap them on the login card!
        document.getElementById('leaderboard-hero-banner')?.classList.remove('hidden');
        document.getElementById('leaderboard-search-filters')?.classList.remove('hidden');
        document.getElementById('app-bottom-nav')?.classList.remove('hidden');
        document.getElementById('header-story-btn')?.classList.remove('hidden');
        document.getElementById('header-notifications-btn')?.classList.remove('hidden');

        container.innerHTML = `
          <div class="p-8 text-center text-xs text-purple-200 font-bold bg-slate-900/80 rounded-3xl border border-purple-500/30 space-y-3 shadow-xl animate-in fade-in">
            <span class="inline-block animate-spin text-3xl">🔄</span>
            <div class="text-sm font-black text-white">Loading @${activeUser}'s DM Leaderboard...</div>
            <p class="text-slate-400 text-[11px] max-w-xs mx-auto">Streaming your friends and cataloging reels live into your Wrapped dashboard...</p>
          </div>
        `;
        return;
      }

      // Hide Dashboard Chrome when unauthenticated / 0 friends scanned!
      document.getElementById('leaderboard-hero-banner')?.classList.add('hidden');
      document.getElementById('leaderboard-search-filters')?.classList.add('hidden');
      document.getElementById('app-bottom-nav')?.classList.add('hidden');
      document.getElementById('header-story-btn')?.classList.add('hidden');
      document.getElementById('header-notifications-btn')?.classList.add('hidden');

      container.innerHTML = `
        <div class="min-h-[580px] flex flex-col justify-between py-4 px-2 sm:px-4 text-center space-y-6">
          <!-- Glowing Hero Icon & Title -->
          <div class="space-y-3 pt-2">
            <div class="w-20 h-20 mx-auto rounded-3xl bg-gradient-to-tr from-amber-500 via-rose-500 to-purple-600 p-1 shadow-xl shadow-rose-500/25 flex items-center justify-center animate-pulse">
              <div class="w-full h-full bg-slate-950 rounded-[22px] flex items-center justify-center text-4xl">
                🎬
              </div>
            </div>
            <div>
              <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black bg-pink-500/15 text-pink-400 border border-pink-500/30 uppercase tracking-widest mb-1.5">
                ✨ 2025 INSTAGRAM EDITION
              </div>
              <h1 class="text-2xl sm:text-3xl font-black text-white tracking-tight">Reel Wrapped '25</h1>
              <p class="text-xs sm:text-sm text-slate-400 max-w-xs mx-auto mt-1 leading-relaxed">
                Discover who flooded your inbox with reels, your late-night 3 AM soulmate, and calculate your unspoken friendship stats.
              </p>
            </div>
          </div>

          <!-- Primary Action Card -->
          <div class="p-5 rounded-3xl bg-slate-950/80 border border-purple-500/30 shadow-2xl backdrop-blur-xl space-y-4">
            <div id="landing-account-section">
              ${activeUser ? `
                <div class="space-y-3">
                  <div class="flex items-center justify-between p-3 rounded-2xl bg-purple-950/40 border border-purple-500/30">
                    <div class="flex items-center gap-2.5 min-w-0">
                      <div class="w-10 h-10 rounded-full bg-gradient-to-tr from-pink-500 to-purple-600 p-0.5 flex items-center justify-center shrink-0 overflow-hidden">
                        ${avatarUrl ? `<img src="${avatarUrl}" class="w-full h-full object-cover rounded-full" alt="${activeUser}" />` : `<div class="w-full h-full bg-slate-900 rounded-full flex items-center justify-center text-white font-bold text-xs">${activeUser.slice(0, 2).toUpperCase()}</div>`}
                      </div>
                      <div class="text-left min-w-0">
                        <div class="text-xs font-black text-white truncate">@${activeUser}</div>
                        <div class="text-[10px] text-emerald-400 font-bold flex items-center gap-1">
                          <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                          Connected • Ready to Scan DMs
                        </div>
                      </div>
                    </div>
                    <button onclick="window.removeSavedAccount('${activeUser}')" class="text-[11px] text-slate-400 hover:text-rose-400 font-bold px-2 py-1 shrink-0 transition-colors cursor-pointer">
                      ✕ Remove
                    </button>
                  </div>

                  <button onclick="window.launchChromeInteractiveLogin()" class="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-pink-500 via-purple-600 to-indigo-600 text-white font-black text-xs shadow-lg shadow-purple-500/30 flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer">
                    <span>🚀</span>
                    <span>START REEL WRAPPED SCAN</span>
                  </button>

                  <button onclick="window.startFreshAccountLogin()" class="text-[11px] text-purple-300 hover:text-white font-bold transition-colors block mx-auto cursor-pointer">
                    + Log in with another Instagram ID
                  </button>
                </div>
              ` : `
                <div class="space-y-3">
                  <button onclick="window.launchChromeInteractiveLogin()" class="w-full py-4 px-4 rounded-2xl bg-gradient-to-r from-pink-500 via-purple-600 to-indigo-600 text-white font-black text-sm shadow-xl shadow-purple-500/30 flex items-center justify-center gap-2.5 active:scale-95 transition-all cursor-pointer">
                    <span class="text-base">📸</span>
                    <span>CONTINUE WITH INSTAGRAM</span>
                  </button>
                  <p class="text-[11px] text-slate-400">Direct in-app login • TLS 1.3 encryption • 100% on-device private</p>
                </div>
              `}
            </div>

            <!-- Live Status & Scan Progress Container -->
            <div id="landing-scan-status" class="hidden"></div>

            <!-- Instant Demo & File Import Row -->
            <div class="grid grid-cols-2 gap-2.5 pt-2 border-t border-slate-800">
              <button type="button" onclick="window.continueWithDemoProfile()" class="py-2.5 px-3 rounded-2xl bg-white/5 hover:bg-white/10 text-purple-200 border border-purple-400/20 font-bold text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer active:scale-95">
                <span>🎮</span>
                <span>Try Demo Mode</span>
              </button>
              <button type="button" onclick="document.getElementById('local-json-file-input').click()" class="py-2.5 px-3 rounded-2xl bg-white/5 hover:bg-white/10 text-slate-300 border border-slate-700 font-bold text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer active:scale-95">
                <span>📂</span>
                <span>Import JSON</span>
              </button>
            </div>
          </div>

          <!-- Feature preview grid -->
          <div class="grid grid-cols-2 gap-2 text-left">
            <div class="p-3 rounded-2xl bg-slate-900/60 border border-slate-800/80 space-y-1">
              <div class="text-xs font-black text-pink-400 flex items-center gap-1.5">
                <span>🥇</span> Friend Rankings
              </div>
              <p class="text-[11px] text-slate-400 leading-tight">Mutuals ranked by reel volume & streaks</p>
            </div>
            <div class="p-3 rounded-2xl bg-slate-900/60 border border-slate-800/80 space-y-1">
              <div class="text-xs font-black text-amber-400 flex items-center gap-1.5">
                <span>🌙</span> 3 AM Night Owls
              </div>
              <p class="text-[11px] text-slate-400 leading-tight">Midnight to dawn DM transmissions</p>
            </div>
            <div class="p-3 rounded-2xl bg-slate-900/60 border border-slate-800/80 space-y-1">
              <div class="text-xs font-black text-emerald-400 flex items-center gap-1.5">
                <span>⚖️</span> Intern Wage Ratio
              </div>
              <p class="text-[11px] text-slate-400 leading-tight">Who sends more & owes whom money</p>
            </div>
            <div class="p-3 rounded-2xl bg-slate-900/60 border border-slate-800/80 space-y-1">
              <div class="text-xs font-black text-indigo-400 flex items-center gap-1.5">
                <span>🎬</span> 9:16 Story Cards
              </div>
              <p class="text-[11px] text-slate-400 leading-tight">5-slide shareable deck with studio audio</p>
            </div>
          </div>

          <!-- Privacy Guarantee footer -->
          <div class="text-[10px] text-slate-500 font-medium flex items-center justify-center gap-1.5 pt-1">
            <span>🔒 100% On-Device Privacy • Direct Instagram TLS 1.3 • No Cloud Storage</span>
          </div>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="p-8 text-center text-xs text-slate-400 font-bold bg-slate-800/80 rounded-2xl border border-slate-700 space-y-2">
        <div>No friends match this filter.</div>
        <button onclick="if(typeof setFilter==='function')setFilter('all');else if(typeof window.renderLeaderboard==='function')window.renderLeaderboard(window.FRIENDS);" class="px-3 py-1.5 bg-gradient-to-r from-pink-500 to-purple-600 text-white rounded-lg text-[11px] font-bold cursor-pointer shadow-md">Show All Friends</button>
      </div>
    `;
    return;
  }

  // When list has items: Unhide Dashboard Chrome!
  document.getElementById('leaderboard-hero-banner')?.classList.remove('hidden');
  document.getElementById('leaderboard-search-filters')?.classList.remove('hidden');
  document.getElementById('app-bottom-nav')?.classList.remove('hidden');
  document.getElementById('header-story-btn')?.classList.remove('hidden');
  document.getElementById('header-notifications-btn')?.classList.remove('hidden');

  container.innerHTML = list.map(f => {
    const medal = f.rank === 1 ? '🥇' : f.rank === 2 ? '🥈' : f.rank === 3 ? '🥉' : `#${f.rank}`;
    const streakDisplay = (f.activeStreak && f.activeStreak > 0)
      ? `<span class="text-[10px] font-bold text-amber-600 block">🔥 ${f.activeStreak}d streak</span>`
      : `<span class="text-[10px] font-bold text-slate-500 block">⚡ ${f.bestStreak || f.streak || 1}d peak</span>`;

    const isComplete = (f.hasOlder === false || f.scanComplete);

    return `
      <div onclick="openFriendDossier('${f.id}')" class="p-3.5 rounded-2xl bg-white border ${f.isScanning ? 'border-purple-400 ring-2 ring-purple-400/30' : 'border-slate-200'} shadow-sm hover:border-purple-300 hover:shadow-md transition-all cursor-pointer active:scale-[0.99]">
        <div class="flex items-center justify-between gap-2.5">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <div class="relative shrink-0">
              <img src="${f.avatar}" alt="${f.name}" class="w-11 h-11 rounded-full object-cover border border-slate-200">
              <span class="absolute -top-1 -left-1 px-1.5 py-0.2 rounded-full text-[10px] font-black bg-white shadow border border-slate-100">${medal}</span>
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <h3 class="text-sm font-black text-slate-900 truncate">${f.name}</h3>
                <span class="px-1.5 py-0.5 rounded text-[9px] font-black bg-purple-50 text-purple-700 shrink-0">${f.statusTag}</span>
              </div>
              <p class="text-[11px] text-slate-500 font-medium truncate">${f.handle} • ${f.topGenre || 'Trending Reels Creator'}</p>

              <!-- Live 100-wave loading bar directly below the name -->
              ${f.isScanning ? `
                <div class="mt-2 p-2 rounded-xl bg-purple-950/10 border border-purple-400/40 space-y-1.5 animate-in fade-in">
                  <div class="flex items-center justify-between text-[10px] font-mono font-bold text-purple-900">
                    <span class="flex items-center gap-1.5">
                      <span class="inline-block animate-spin text-[10px]">🔄</span>
                      <span>Wave ${f.currentWave || 1}/${f.targetWaves || 100}</span>
                      <span class="text-slate-500 font-normal">(${Number(f.messagesScanned || 0).toLocaleString()} msgs)</span>
                    </span>
                    <span class="text-purple-700 font-black">${Math.min(100, Math.max(3, f.wavePct || Math.round(((f.currentWave || 1) / (f.targetWaves || 100)) * 100)))}%</span>
                  </div>
                  <div class="w-full bg-slate-200/80 rounded-full h-2 overflow-hidden p-0.5 border border-purple-200 shadow-inner">
                    <div class="brand-gradient-bg h-full rounded-full transition-all duration-300" style="width: ${Math.min(100, Math.max(5, f.wavePct || Math.round(((f.currentWave || 1) / (f.targetWaves || 100)) * 100)))}%"></div>
                  </div>
                  <div class="flex items-center justify-between text-[9px] font-mono text-purple-700 font-bold">
                    <span>🔥 Scanning reels live</span>
                    <span class="text-amber-600 font-black">+${Number(f.newReelsThisScan || 0).toLocaleString()} reels found</span>
                  </div>
                </div>
              ` : (!isComplete) ? `
                <!-- Option: There are still messages left, click here to scan more [button with short msg] -->
                <div class="mt-2 flex items-center justify-between gap-1.5 p-1.5 px-2 rounded-xl bg-purple-50/90 border border-purple-200/80 text-[10px] animate-in fade-in">
                  <div class="flex items-center gap-1 min-w-0 text-purple-900 font-bold">
                    <span class="text-amber-500 shrink-0">⏳</span>
                    <span class="truncate">There are still messages left</span>
                  </div>
                  <button type="button" onclick="event.stopPropagation(); window.deepScanFriend('${f.id}', 100)" class="shrink-0 px-2 py-0.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white font-black text-[9px] shadow-sm active:scale-95 transition-all cursor-pointer flex items-center gap-1" title="Click here to scan more (100 waves)">
                    <span>⚡</span>
                    <span>Scan More</span>
                  </button>
                </div>
              ` : ''}
            </div>
          </div>

          <div class="text-right shrink-0">
            <span data-reel-count="${f.totalReels}" class="text-sm font-black font-mono text-slate-900 block">${f.totalReels.toLocaleString()}</span>
            ${streakDisplay}
            ${isComplete
              ? `<div class="flex items-center justify-end gap-1 text-[10px] font-bold text-emerald-600 mt-0.5" title="Full DM Scan Completed">
                   <svg class="w-3.5 h-3.5 text-emerald-500 shrink-0" viewBox="0 0 20 20" fill="currentColor">
                     <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z" clip-rule="evenodd" />
                   </svg>
                   <span>Full Scan ✓</span>
                 </div>`
              : f.isScanning
              ? `<div class="flex items-center justify-end gap-1 text-[10px] font-bold text-purple-600 mt-0.5 animate-pulse">
                   <span class="inline-block animate-spin text-[10px]">🔄</span>
                   <span>Wave ${f.currentWave || 1}/100</span>
                 </div>`
              : `<button type="button" onclick="event.stopPropagation(); window.deepScanFriend('${f.id}', 100)" class="flex items-center justify-end gap-0.5 text-[9px] font-bold text-purple-600 hover:text-purple-800 bg-purple-50 px-1.5 py-0.5 rounded-md mt-0.5 cursor-pointer">
                   <span>⚡ Scan More</span>
                 </button>`
            }
          </div>
        </div>

        <div class="mt-3">
          <div class="flex justify-between text-[10px] font-mono text-slate-500 mb-1">
            <span>Them: ${f.friendCount.toLocaleString()} (${f.friendRatio}%)</span>
            <span>You: ${f.youCount.toLocaleString()} (${f.youRatio}%)</span>
          </div>
          <div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden flex">
            <div class="bg-pink-500 h-full transition-all duration-500" style="width: ${f.friendRatio}%"></div>
            <div class="bg-indigo-600 h-full transition-all duration-500" style="width: ${f.youRatio}%"></div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  document.querySelectorAll('[data-reel-count]').forEach(node => {
    const val = Number(node.getAttribute('data-reel-count') || 0);
    window.animateNumberWithLoadingSymbol(node, val, '', '', 550);
  });
};

// ============================================================================
// 3b. 100-WAVE DEEP SCANNER & AUTOMATIC SCAN UNTIL END
// ============================================================================
window.deepScanFriend = async function(friendId, maxWaves = 100) {
  const list = window.FRIENDS || [];
  const friend = list.find(f => f.id === friendId || f.thread_id === friendId);
  if (!friend) {
    if (typeof showToast === 'function') showToast('Friend not found in list.');
    return;
  }
  if (friend.hasOlder === false || friend.scanComplete) {
    if (typeof showToast === 'function') showToast(`✓ ${friend.name} is already 100% fully scanned!`);
    return;
  }
  if (friend.isScanning) {
    if (typeof showToast === 'function') showToast(`Already scanning ${friend.name}...`);
    return;
  }

  friend.isScanning = true;
  friend.currentWave = 1;
  friend.targetWaves = maxWaves;
  friend.wavePct = 1;
  friend.newReelsThisScan = 0;
  if (typeof window.renderLeaderboard === 'function') window.renderLeaderboard(window.FRIENDS);

  if (typeof showToast === 'function') {
    showToast(`⚡ Starting 100-wave scan for ${friend.name}...`);
  }

  try {
    const res = await window.clientDeepScanThread(friend.id, maxWaves, (prog) => {
      friend.currentWave = prog.wave;
      friend.targetWaves = prog.totalWaves;
      friend.wavePct = Math.min(100, Math.round((prog.wave / prog.totalWaves) * 100));
      friend.newReelsThisScan = (friend.newReelsThisScan || 0) + (prog.waveNewReels || 0);
      friend.totalReels = prog.totalReels;
      friend.messagesScanned = prog.messagesScanned;
      friend.hasOlder = prog.hasOlder;

      // Update UI in real-time
      if (typeof window.renderLeaderboard === 'function') window.renderLeaderboard(window.FRIENDS);
      if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
    });

    friend.isScanning = false;
    if (res && res.hasOlder === false) {
      friend.hasOlder = false;
      friend.scanComplete = true;
      if (typeof showToast === 'function') {
        showToast(`✅ ${friend.name} 100% Full Scan complete! Total: ${friend.totalReels} reels.`);
      }
    } else {
      if (typeof showToast === 'function') {
        showToast(`⚡ Finished 100 waves (+${friend.newReelsThisScan || 0} reels). Messages still left.`);
      }
    }
  } catch (err) {
    friend.isScanning = false;
    if (typeof showToast === 'function') showToast(err.message || 'Scan error');
  } finally {
    friend.isScanning = false;
    if (typeof window.saveFriendsToIndexedDB === 'function') {
      try { await window.saveFriendsToIndexedDB(window.FRIENDS); } catch (_) {}
    }
    if (typeof window.filterFriendsList === 'function') window.filterFriendsList();
    if (typeof window.renderLeaderboard === 'function') window.renderLeaderboard(window.FRIENDS);
    if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
  }
};

window.isAutoScanningAll = false;
window.triggerAutoScanUntilEnd = async function() {
  if (window.isAutoScanningAll) {
    window.isAutoScanningAll = false;
    const btnText = document.getElementById('btn-auto-scan-text');
    if (btnText) btnText.innerText = 'Auto Scan Until End';
    if (typeof showToast === 'function') showToast('Auto-scan paused.');
    return;
  }

  const list = window.FRIENDS || [];
  const uncompleted = list.filter(f => f.hasOlder !== false && !f.scanComplete);
  if (!uncompleted || uncompleted.length === 0) {
    if (typeof showToast === 'function') showToast('✓ All chats are already 100% fully scanned to the beginning!');
    return;
  }

  window.isAutoScanningAll = true;
  const btn = document.getElementById('btn-auto-scan');
  const btnText = document.getElementById('btn-auto-scan-text');
  if (btnText) btnText.innerText = '⏸️ Stop Auto Scan';
  if (btn) btn.classList.add('ring-2', 'ring-purple-400');
  if (typeof showToast === 'function') showToast(`🚀 Auto-scanning ${uncompleted.length} threads until end of history...`);

  try {
    while (window.isAutoScanningAll) {
      const currentList = window.FRIENDS || [];
      const targetFriend = currentList.find(f => f.hasOlder !== false && !f.scanComplete);
      if (!targetFriend) {
        if (typeof showToast === 'function') {
          showToast('🎉 All chats are 100% fully scanned to the beginning!');
        }
        break;
      }

      await window.deepScanFriend(targetFriend.id, 100);

      // Short breathing room between friends/waves
      await new Promise(r => setTimeout(r, 250));
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast(err.message || 'Auto-scan complete');
  } finally {
    window.isAutoScanningAll = false;
    if (btnText) {
      const remaining = (window.FRIENDS || []).filter(f => f.hasOlder !== false && !f.scanComplete).length;
      btnText.innerText = remaining === 0 ? '✓ All Chats Scanned' : '⚡ Auto Scan Until End';
    }
    if (btn) btn.classList.remove('ring-2', 'ring-purple-400');
  }
};

const _origSelectFriend = window.selectFriend;
if (typeof _origSelectFriend === 'function') {
  window.selectFriend = function(friendId) {
    _origSelectFriend(friendId);
    const f = (window.FRIENDS || []).find(x => x.id === friendId) || (window.FRIENDS || [])[0];
    if (f) {
      window.animateNumberWithLoadingSymbol(document.getElementById('dossier-total-reels'), f.totalReels, '', '', 500);
      window.animateNumberWithLoadingSymbol(document.getElementById('dossier-friend-stats'), f.friendCount, '', ` (${f.friendRatio}%)`, 500);
      window.animateNumberWithLoadingSymbol(document.getElementById('dossier-you-stats'), f.youCount, '', ` (${f.youRatio}%)`, 500);
    }
  };
}

window.renderGhostRadar = function(selectedFriend) {
  const receiptList = document.getElementById('ghost-receipt-list');
  const feedEl = document.getElementById('ghost-messages-feed');

  if (!window.FRIENDS || window.FRIENDS.length === 0 || !selectedFriend) {
    if (receiptList) {
      receiptList.innerHTML = `
        <div class="p-6 text-center rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
          <div class="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center mx-auto text-lg font-bold">
            👻
          </div>
          <div class="text-xs font-black text-slate-800 uppercase tracking-wide">Ghost Mode Standby</div>
          <p class="text-[11px] text-slate-500 max-w-xs mx-auto leading-relaxed">
            No DM threads scanned yet. Connect your account to inspect unseen messages and direct delivery timestamps with zero read receipts sent.
          </p>
          <div class="flex items-center justify-center gap-2 pt-1">
            <button onclick="window.openStartLoginGate()" class="px-3 py-1.5 rounded-xl brand-gradient-bg text-white font-bold text-[11px] shadow-sm cursor-pointer">
              🔐 Connect Account
            </button>
            <button onclick="window.continueWithDemoProfile()" class="px-3 py-1.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-[11px] cursor-pointer">
              ✨ Try Demo
            </button>
          </div>
        </div>
      `;
    }
    if (feedEl) {
      feedEl.innerHTML = `
        <div class="p-6 text-center rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-400">
          No conversation selected. Connect an account or select demo mode above.
        </div>
      `;
    }
    return;
  }

  enrichFriendsWithPlayableStreams(window.FRIENDS);

  if (receiptList) {
    receiptList.innerHTML = window.FRIENDS.map(f => {
      const isUnseen = (f.seenStatus || '').includes('UNSEEN');
      return `
        <div onclick="selectFriend('${f.id}')" class="p-2.5 rounded-xl border flex items-center justify-between cursor-pointer transition-all ${
          f.id === selectedFriend.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
        }">
          <div class="flex items-center gap-2.5 min-w-0">
            <img src="${f.avatar}" alt="${f.name}" class="w-8 h-8 rounded-full object-cover shrink-0">
            <div class="min-w-0">
              <div class="text-xs font-black truncate">${f.name}</div>
              <div class="text-[10px] opacity-75 font-mono truncate">${f.handle} • ${f.totalReels} reels</div>
            </div>
          </div>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-black shrink-0 ${
            isUnseen ? 'bg-rose-500/20 text-rose-500 border border-rose-500/30' : 'bg-emerald-500/20 text-emerald-500 border border-emerald-500/30'
          }">
            ${f.seenStatus || 'Seen (10m ago)'}
          </span>
        </div>
      `;
    }).join('');
  }

  if (feedEl) {
    const msgs = selectedFriend.ghostMessages || [];
    if (msgs.length === 0) {
      feedEl.innerHTML = `<div class="p-4 text-center text-xs text-slate-400">No recent messages in this thread.</div>`;
      return;
    }
    feedEl.innerHTML = msgs.map((m, i) => `
      <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5">
            <span class="font-mono text-[10px] text-slate-400">[${m.time}]</span>
            <span class="font-black ${m.is_me ? 'text-indigo-600' : 'text-pink-600'}">${m.sender}:</span>
            ${m.is_reel ? `<span class="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-mono text-[9px] font-black">REEL #${i + 1}</span>` : ''}
          </div>
          <div class="text-[11px] text-slate-600 truncate mt-0.5 font-mono">${m.creator ? m.creator + ' • ' : ''}${m.caption || m.text_or_url}</div>
        </div>
        ${m.is_reel ? `<button type="button" onclick="openInAppReelSpectator('${selectedFriend.id}', ${i})" class="px-2.5 py-1.5 rounded-lg brand-gradient-bg text-white text-[10px] font-black shrink-0 shadow-sm hover:opacity-95 active:scale-95 transition-all">👁️ Spectate In-App</button>` : ''}
      </div>
    `).join('');
  }
};

window.openInAppReelSpectator = function(friendId, msgIndex = 0) {
  if (typeof playUiPop === 'function') playUiPop(660);
  enrichFriendsWithPlayableStreams(FRIENDS);
  const f = FRIENDS.find(x => x.id === (friendId || currentFriendId)) || FRIENDS[0];
  spectatorFriendId = f.id;

  const allMsgs = f.ghostMessages || [];
  const targetMsg = allMsgs[msgIndex];
  const reelsOnly = getPlayableReelItems(f);

  let idxInReels = 0;
  if (targetMsg && targetMsg.is_reel) {
    const found = reelsOnly.indexOf(targetMsg);
    if (found >= 0) idxInReels = found;
  } else if (msgIndex < reelsOnly.length) {
    idxInReels = msgIndex;
  }
  spectatorReelIdx = idxInReels;

  const modal = document.getElementById('modal-reel-spectator');
  if (modal) {
    modal.classList.remove('hidden');
    renderSpectatorReel();
  }
};

window.closeInAppReelSpectator = function() {
  if (currentReelAbortController) {
    try { currentReelAbortController.abort(); } catch (_) {}
    currentReelAbortController = null;
  }
  const video = document.getElementById('spectator-video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  const iframe = document.getElementById('spectator-iframe');
  if (iframe) {
    iframe.src = 'about:blank';
    iframe.classList.add('hidden');
  }
  const modal = document.getElementById('modal-reel-spectator');
  if (modal) modal.classList.add('hidden');
};

window.nextSpectatorReel = function() {
  if (typeof playUiPop === 'function') playUiPop(580);
  const f = FRIENDS.find(x => x.id === spectatorFriendId) || FRIENDS[0];
  const reels = getPlayableReelItems(f);
  spectatorReelIdx = (spectatorReelIdx + 1) % reels.length;
  renderSpectatorReel();
};

window.prevSpectatorReel = function() {
  if (typeof playUiPop === 'function') playUiPop(460);
  const f = FRIENDS.find(x => x.id === spectatorFriendId) || FRIENDS[0];
  const reels = getPlayableReelItems(f);
  spectatorReelIdx = (spectatorReelIdx - 1 + reels.length) % reels.length;
  renderSpectatorReel();
};

window.toggleSpectatorMute = function() {
  const video = document.getElementById('spectator-video');
  const btn = document.getElementById('spectator-mute-btn');
  if (!video) return;
  spectatorMuted = !spectatorMuted;
  video.muted = spectatorMuted;
  if (btn) btn.innerText = spectatorMuted ? '🔇 Muted' : '🔊 Audio On';
};

let currentReelAbortController = null;

async function renderSpectatorReel() {
  const f = FRIENDS.find(x => x.id === spectatorFriendId) || FRIENDS[0];
  const reels = getPlayableReelItems(f);
  const item = reels[spectatorReelIdx] || reels[0];

  const video = document.getElementById('spectator-video');
  const iframe = document.getElementById('spectator-iframe');
  const loadingEl = document.getElementById('spectator-loading');
  const creatorEl = document.getElementById('spectator-creator');
  const senderEl = document.getElementById('spectator-sender');
  const captionEl = document.getElementById('spectator-caption');
  const counterEl = document.getElementById('spectator-counter');
  const friendAvatarEl = document.getElementById('spectator-friend-avatar');
  const friendNameEl = document.getElementById('spectator-friend-name');
  const igLink = document.getElementById('spectator-ig-link');

  if (friendAvatarEl) friendAvatarEl.src = f.avatar;
  if (friendNameEl) friendNameEl.innerText = `${f.name} (${f.handle})`;
  if (creatorEl) creatorEl.innerText = item.creator || '@instagram.reels';
  if (senderEl) senderEl.innerText = `${item.is_me ? 'You sent' : f.name + ' sent'} at ${item.time || '02:30'} • Read-Only Local Preview`;
  if (captionEl) captionEl.innerText = item.caption || item.text_or_url || 'Shared via Instagram Direct';
  if (counterEl) counterEl.innerText = `Reel ${spectatorReelIdx + 1} of ${reels.length}`;

  const targetUrl = item.text_or_url || item.reel_url || (item.shortcode ? `https://www.instagram.com/reel/${item.shortcode}/` : '');
  if (igLink && targetUrl) {
    igLink.href = targetUrl;
  }

  if (loadingEl) loadingEl.classList.remove('hidden');

  // Cancel any prior in-flight fetch
  if (currentReelAbortController) {
    try { currentReelAbortController.abort(); } catch (_) {}
  }
  currentReelAbortController = new AbortController();

  let shortcode = item.shortcode || '';
  if (!shortcode && targetUrl) {
    const m = targetUrl.match(/\/(?:reel|reels|p)\/([A-Za-z0-9_-]+)/);
    if (m) shortcode = m[1];
  }

  // Dual-Engine Resolution:
  // Engine 1: On-Demand authenticated direct MP4 streaming via backend /api/ig/reel-video
  // Engine 2: Instant Instagram official embed iframe fallback with zero black screen
  let directUrl = item.video_url || '';
  let embedUrl = shortcode ? `https://www.instagram.com/reel/${shortcode}/embed/` : '';

  try {
    if (targetUrl || shortcode) {
      const q = new URLSearchParams();
      if (targetUrl) q.set('url', targetUrl);
      if (shortcode) q.set('shortcode', shortcode);
      const res = await fetch(window.getReelWrappedApiUrl(`/api/ig/reel-video?${q.toString()}`), { signal: currentReelAbortController.signal });
      if (res.ok) {
        const data = await res.json();
        if (data.directUrl) directUrl = data.directUrl;
        if (data.embedUrl) embedUrl = data.embedUrl;
        if (data.shortcode && !shortcode) shortcode = data.shortcode;
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
  }

  if (loadingEl) loadingEl.classList.add('hidden');

  if (directUrl && video) {
    if (iframe) iframe.classList.add('hidden');
    video.classList.remove('hidden');
    video.muted = spectatorMuted;
    video.src = directUrl;

    video.onerror = () => {
      // Fallback to Engine 2 (Embed iframe) if direct CDN link throws format or token error
      if (embedUrl && iframe) {
        video.classList.add('hidden');
        iframe.classList.remove('hidden');
        iframe.src = embedUrl;
      }
    };

    video.play().catch(() => {
      video.muted = true;
      spectatorMuted = true;
      const btn = document.getElementById('spectator-mute-btn');
      if (btn) btn.innerText = '🔇 Tap for Audio';
      video.play().catch(() => {
        if (embedUrl && iframe) {
          video.classList.add('hidden');
          iframe.classList.remove('hidden');
          iframe.src = embedUrl;
        }
      });
    });
  } else if (embedUrl && iframe) {
    if (video) {
      video.pause();
      video.classList.add('hidden');
    }
    iframe.classList.remove('hidden');
    iframe.src = embedUrl;
  }
}

window.togglePasswordVisibility = function() {
  const input = document.getElementById('vault-password-input');
  if (!input) return;
  input.type = input.type === 'password' ? 'text' : 'password';
};

// ============================================================================
// 4. LIVE INSTAGRAM LOGIN & THREAD-BY-THREAD COUNTER PROGRESS
// ============================================================================
async function playLiveThreadCountingProgress(friendsList, statusEl, username) {
  if (!statusEl || !Array.isArray(friendsList)) return;
  statusEl.classList.remove('hidden');

  let cumulativeReels = 0;
  for (let i = 0; i < friendsList.length; i++) {
    const f = friendsList[i];
    const targetForThread = f.totalReels || 0;
    const steps = 5;
    for (let s = 1; s <= steps; s++) {
      const partial = cumulativeReels + Math.round((targetForThread * s) / steps);
      const pct = Math.round(((i + s / steps) / friendsList.length) * 100);
      statusEl.innerHTML = `
        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="flex items-center gap-1.5 text-amber-300 font-black">
              <span class="inline-block animate-spin text-xs">🔄</span>
              <span>COUNTING REAL DMs (THREAD ${i + 1}/${friendsList.length})</span>
            </span>
            <span class="text-white font-black font-mono">${partial.toLocaleString()} Reels</span>
          </div>
          <div class="text-[10px] text-emerald-300 truncate">
            ${f.name} (${f.handle}) • Them: ${f.friendCount} | You: ${f.youCount}
          </div>
          <div class="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
            <div class="h-full brand-gradient-bg transition-all duration-100" style="width: ${pct}%"></div>
          </div>
        </div>
      `;
      await new Promise(r => setTimeout(r, 45));
    }
    cumulativeReels += targetForThread;
  }

  statusEl.innerHTML = `
    <div class="space-y-2">
      <div class="flex items-center justify-between text-emerald-300 font-black">
        <span>✅ 100% REAL DMs LOADED (@${username})</span>
        <span class="text-amber-300 font-mono">${cumulativeReels.toLocaleString()} Reels</span>
      </div>
      <div class="grid grid-cols-3 gap-1.5 pt-1">
        <button type="button" onclick="closeStartLoginGate(); switchTab('tab-ghost')" class="py-1.5 px-2 rounded-lg bg-emerald-500 text-slate-950 font-black text-[10px] hover:bg-emerald-400">
          👻 See My DMs
        </button>
        <button type="button" onclick="closeStartLoginGate(); switchTab('tab-leaderboard')" class="py-1.5 px-2 rounded-lg bg-purple-500 text-white font-black text-[10px] hover:bg-purple-400">
          🏆 See Ranks
        </button>
        <button type="button" onclick="closeStartLoginGate(); switchTab('tab-dossier')" class="py-1.5 px-2 rounded-lg bg-pink-500 text-white font-black text-[10px] hover:bg-pink-400">
          📊 See Dossier
        </button>
      </div>
    </div>
  `;
}

async function applyLiveScanSuccess(data, statusEl) {
  const uname = data.user?.username || data.username || 'instagram_user';
  const avatarUrl = data.profilePicUrl || data.user?.profile_pic_url || '';
  if (Array.isArray(data.friends) && data.friends.length > 0) {
    enrichFriendsWithPlayableStreams(data.friends);

    if (statusEl) {
      const totalCount = (data.friends || []).reduce((s, x) => s + (x.totalReels || 0), 0);
      statusEl.innerHTML = `
        <div class="p-3.5 rounded-2xl bg-emerald-950/90 border border-emerald-400/50 text-white text-xs text-left space-y-1.5 shadow-xl animate-in fade-in duration-150">
          <div class="flex items-center gap-2 text-emerald-300 font-black">
            <svg class="w-5 h-5 text-emerald-400 shrink-0" viewBox="0 0 20 20" fill="currentColor">
              <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z" clip-rule="evenodd" />
            </svg>
            <span>Full DM Scan Complete ✓</span>
          </div>
          <p class="text-[11px] text-emerald-200/90 font-mono">Found ${totalCount.toLocaleString()} reels across ${(data.friends || []).length} top friends for @${uname}!</p>
        </div>
      `;
      await new Promise(r => setTimeout(r, 600));
    }

    saveUserAccountVault(uname, 'Live Direct_v2', data.friends, data.session || null, avatarUrl, data.profileStats || null);
    FRIENDS = data.friends;
    window.FRIENDS = data.friends;
    currentFriendId = FRIENDS[0].id;
    window.currentFriendId = currentFriendId;
    if (typeof saveFriendsToIndexedDB === 'function') await saveFriendsToIndexedDB(FRIENDS);
    if (typeof updateGlobalBannerSummary === 'function') updateGlobalBannerSummary();
    if (typeof filterFriendsList === 'function') filterFriendsList();
    if (typeof selectFriend === 'function') selectFriend(currentFriendId);
    window.triggerGlobalCountRollup(650);

    closeStartLoginGate();
    if (typeof switchTab === 'function') switchTab('tab-leaderboard');
    window.initLiveScanStream();

    if (typeof showToast === 'function') {
      const total = FRIENDS.reduce((s, x) => s + (x.totalReels || 0), 0);
      showToast(`🎉 Loaded ${FRIENDS.length} REAL DM threads (${total.toLocaleString()} reels) for @${uname}!`);
    }
  } else {
    // Fast login mode (scan is running in background swarm)
    setActiveAccountUsername(uname);
    closeStartLoginGate();
    if (typeof switchTab === 'function') switchTab('tab-leaderboard');
    window.initLiveScanStream();

    const banner = document.getElementById('live-scan-progress-banner');
    if (banner) {
      banner.classList.remove('hidden');
      banner.innerHTML = `
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2 min-w-0">
            <span class="inline-block w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping shrink-0"></span>
            <span class="text-xs font-black text-purple-200 tracking-wide truncate">⚡ Swarm Scanner Active for @${uname}...</span>
          </div>
          <span class="text-[10px] font-mono font-bold bg-white/15 border border-white/20 text-pink-200 px-2.5 py-0.5 rounded-full shrink-0">Pinging Chats...</span>
        </div>
        <div class="w-full bg-black/50 rounded-full h-2 overflow-hidden p-0.5 border border-white/10 mt-1">
          <div class="brand-gradient-bg h-full rounded-full transition-all duration-300" style="width: 15%"></div>
        </div>
        <div class="flex items-center justify-between text-[11px] font-mono text-purple-100/90 pt-0.5">
          <span>Pinging DM threads via 5x parallel workers...</span>
          <span class="font-bold text-amber-300">Counting live 🔄</span>
        </div>
      `;
    }

    if (typeof showToast === 'function') {
      showToast(`🚀 Authenticated as @${uname}! Swarm scanning all chats...`);
    }
  }
}

window.toggleStartPasswordVisibility = function() {
  const pwd = document.getElementById('start-password-input');
  const icon = document.getElementById('start-pwd-eye-icon');
  if (pwd) {
    if (pwd.type === 'password') {
      pwd.type = 'text';
      if (icon) icon.innerText = '🙈';
    } else {
      pwd.type = 'password';
      if (icon) icon.innerText = '👁️';
    }
  }
};

window.loginWithSavedSession = async function(username, sessionid) {
  const statusEl = document.getElementById('start-login-status');
  const btn = document.getElementById('btn-start-login');
  if (statusEl) {
    statusEl.classList.remove('hidden');
    statusEl.innerHTML = `
      <div class="flex items-center gap-2 text-amber-300 font-bold p-3 rounded-xl bg-slate-900 border border-slate-700 text-xs">
        <span class="inline-block animate-spin text-sm">🔄</span>
        <span>Logging in as @${username} &amp; counting real DM reels...</span>
      </div>
    `;
  }
  if (btn) btn.disabled = true;

  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, sessionid })
    });
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      await applyLiveScanSuccess(data, statusEl);
    } else {
      if (statusEl) {
        statusEl.innerHTML = `
          <div class="p-3 rounded-xl bg-rose-950/80 border border-rose-500/40 text-rose-200 text-xs text-left space-y-1">
            <div class="font-bold flex items-center gap-1.5 text-rose-300">
              <span>⚠️</span>
              <span>Saved session expired</span>
            </div>
            <p class="text-[11px] text-rose-200/80">Please enter your password below to refresh your session.</p>
          </div>
        `;
      }
      const uInput = document.getElementById('start-username-input');
      if (uInput) uInput.value = username;
      const pInput = document.getElementById('start-password-input');
      if (pInput) pInput.focus();
    }
  } catch (err) {
    if (statusEl) {
      statusEl.innerHTML = `
        <div class="p-3 rounded-xl bg-amber-950/80 border border-amber-500/40 text-amber-200 text-xs text-left">
          ⚠️ Could not connect to backend server. Make sure localhost:3000 is running!
        </div>
      `;
    }
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.startFreshAccountLogin = function() {
  window.launchChromeInteractiveLogin('https://www.instagram.com/accounts/login/', true);
};

window.launchChromeInteractiveLogin = async function(customUrl, forceNew = false) {
  const btn = document.getElementById('btn-chrome-popup-login');
  const btnText = document.getElementById('btn-chrome-popup-text');
  const statusEl = document.getElementById('landing-scan-status') || document.getElementById('start-login-status');

  const isAndroid = Boolean(window.Capacitor?.isNativePlatform?.() || window.Capacitor?.Plugins?.InstagramAuth);

  // ON ANDROID MOBILE: Open Official In-App Instagram Login (Zero External Server Needed!)
  if (isAndroid) {
    if (statusEl) {
      statusEl.classList.remove('hidden');
      statusEl.innerHTML = `
        <div class="p-3.5 rounded-2xl bg-indigo-950/90 border border-indigo-400/50 text-indigo-100 text-xs text-left space-y-1.5 shadow-lg">
          <div class="font-bold flex items-center gap-2 text-indigo-300">
            <span class="inline-block animate-spin text-sm">🔄</span>
            <span>Opening Official Instagram Login...</span>
          </div>
          <p class="text-[11px] text-indigo-200/90 leading-relaxed">
            Log in directly inside Instagram's secure official prompt. Supports 2FA, SMS, and device approvals with 100% on-device privacy!
          </p>
        </div>
      `;
    }

    try {
      const authPlugin = window.Capacitor?.Plugins?.InstagramAuth;
      if (authPlugin && authPlugin.openLogin) {
        const targetUrl = (typeof customUrl === 'string' && customUrl.startsWith('http'))
          ? customUrl
          : (window.__lastCheckpointUrl || 'https://www.instagram.com/accounts/login/?mtn');
        const res = await authPlugin.openLogin({ url: targetUrl, forceNew: Boolean(forceNew) });
        if (res && res.sessionid) {
          const uname = res.username || (res.ds_user_id ? `user_${res.ds_user_id}` : 'instagram_user');
          setActiveAccountUsername(uname);
          saveUserAccountVault(uname, 'Live Direct_v2', window.FRIENDS || [], res, res.profile_pic_url || '');

          // 1. Immediately dismiss all login modals & gates!
          closeStartLoginGate();

          // 2. Immediately reveal all dashboard chrome!
          document.getElementById('leaderboard-hero-banner')?.classList.remove('hidden');
          document.getElementById('leaderboard-search-filters')?.classList.remove('hidden');
          document.getElementById('app-bottom-nav')?.classList.remove('hidden');
          document.getElementById('header-story-btn')?.classList.remove('hidden');
          document.getElementById('header-notifications-btn')?.classList.remove('hidden');

          // 3. Switch immediately to the Leaderboard dashboard!
          if (typeof switchTab === 'function') switchTab('tab-leaderboard');

          // 4. Reveal the live-scan-progress-banner on the dashboard!
          const banner = document.getElementById('live-scan-progress-banner');
          if (banner) {
            banner.classList.remove('hidden');
            const titleEl = document.getElementById('live-scan-title');
            if (titleEl) titleEl.innerText = `⚡ Scanning DM Inbox for @${uname}...`;
          }

          if (typeof showToast === 'function') {
            showToast(`🚀 Logged in as @${uname}! Streaming reels into your dashboard...`);
          }

          // 5. Run the inbox scan asynchronously in background — NEVER blocking the user on the login screen!
          window.clientScanLiveInbox(res, uname, {
            maxPagesPerThread: 250,
            onProgress: (batch, total, scannedMsgs, totalReels, friends, info) => {
              if (typeof window.updateLiveScanUI === 'function') {
                window.updateLiveScanUI({
                  isScanning: true,
                  batch,
                  totalBatches: total,
                  scannedMessages: scannedMsgs,
                  totalReels,
                  friends,
                  activeUser: uname
                });
              }
              if (Array.isArray(friends) && friends.length > 0) {
                window.FRIENDS = friends;
                if (typeof FRIENDS !== 'undefined') FRIENDS = friends;
                if (!window.currentFriendId && friends[0]) {
                  window.currentFriendId = friends[0].id;
                  if (typeof currentFriendId !== 'undefined') currentFriendId = friends[0].id;
                }
                if (typeof window.filterFriendsList === 'function') window.filterFriendsList();
                if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
                if (typeof window.renderLeaderboard === 'function') window.renderLeaderboard(friends);
                if (typeof window.renderGhostRadar === 'function') window.renderGhostRadar();
                if (typeof window.renderFriendSelectorPills === 'function') window.renderFriendSelectorPills();
                if (typeof window.saveFriendsToIndexedDB === 'function') window.saveFriendsToIndexedDB(friends);
              }
            }
          }).then(async (scanRes) => {
            if (scanRes) {
              scanRes.session = res;
            }
            await applyLiveScanSuccess(scanRes, null);
          }).catch(err => {
            if (typeof showToast === 'function') showToast(err.message || 'Scan completed.');
          });

          return;
        }
          return;
        }
      }
    } catch (err) {
      if (statusEl) {
        statusEl.innerHTML = `
          <div class="p-3 rounded-xl bg-slate-900 border border-slate-700 text-slate-300 text-xs text-left">
            ℹ️ ${err.message || err || 'Login closed.'}
          </div>
        `;
      }
      return;
    }
    return;
  }

  // DESKTOP / PC BROWSER FLOW (Uses localhost:3000 Puppeteer Chrome)
  if (btn) {
    btn.disabled = true;
    btn.classList.add('opacity-75');
  }
  if (btnText) btnText.innerText = '🌐 Chrome Window Active... Please log in';
  if (statusEl) {
    statusEl.classList.remove('hidden');
    statusEl.innerHTML = `
      <div class="p-3.5 rounded-2xl bg-indigo-950/90 border border-indigo-400/50 text-indigo-100 text-xs text-left space-y-1.5 shadow-lg">
        <div class="font-bold flex items-center gap-2 text-indigo-300">
          <span class="inline-block animate-spin text-sm">🔄</span>
          <span>Chrome Instagram Window Active</span>
        </div>
        <p class="text-[11px] text-indigo-200/90 leading-relaxed">
          Log into Instagram in the popup window. When complete, this app will automatically detect your session, close the popup, and generate your Wrapped!
        </p>
      </div>
    `;
  }

  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/chrome-login'), { method: 'POST' });
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      await applyLiveScanSuccess(data, statusEl);
    } else {
      if (statusEl) {
        statusEl.innerHTML = `
          <div class="p-3 rounded-xl bg-rose-950/90 border border-rose-500/50 text-rose-200 text-xs text-left">
            ⚠️ ${data.message || 'Browser login cancelled or closed.'}
          </div>
        `;
      }
    }
  } catch (err) {
    if (statusEl) {
      statusEl.innerHTML = `
        <div class="p-3 rounded-xl bg-amber-950/90 border border-amber-500/50 text-amber-200 text-xs text-left">
          ⚠️ Could not launch Chrome popup. Make sure localhost:3000 is running on your PC.
        </div>
      `;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('opacity-75');
    }
    if (btnText) btnText.innerText = '🌐 1-CLICK LOGIN VIA CHROME POPUP (FASTEST)';
  }
};

window.loadMoreReelsForSelectedFriend = async function() {
  const fid = window.currentFriendId;
  if (!fid) {
    if (typeof showToast === 'function') showToast('Please select a friend first.');
    return;
  }
  const btn = document.getElementById('btn-load-more-reels');
  const btnText = document.getElementById('btn-load-more-text');
  const statusBadge = document.getElementById('ghost-feed-status-badge');

  if (btn) btn.disabled = true;
  if (btnText) btnText.innerText = 'Loading older reels...';

  try {
    if (typeof window.clientDeepScanThread !== 'function') {
      throw new Error('Deep scan engine not initialized.');
    }
    const res = await window.clientDeepScanThread(fid, 8);
    const friend = (window.FRIENDS || []).find(f => f.id === fid || f.thread_id === fid);

    if (friend) {
      if (typeof window.renderGhostRadar === 'function') window.renderGhostRadar(friend);
      if (typeof window.selectFriend === 'function') window.selectFriend(friend.id);
      if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
      if (typeof window.filterFriendsList === 'function') window.filterFriendsList();
    }

    if (res && res.hasOlder === false) {
      if (btnText) btnText.innerText = '✓ All Reels Loaded';
      if (btn) btn.disabled = true;
    } else {
      if (btnText) btnText.innerText = 'Load More Reels';
      if (btn) btn.disabled = false;
    }

    if (statusBadge && friend) {
      statusBadge.innerText = `${friend.totalReels} reels (${friend.messagesScanned} msgs scanned)`;
    }

    if (typeof showToast === 'function') {
      if (res && res.newReelsFound > 0) {
        showToast(`🎉 Loaded +${res.newReelsFound} more reels! Total: ${res.totalReels} reels`);
      } else {
        showToast(res?.message || 'All reels up to this point have been loaded.');
      }
    }
  } catch (err) {
    console.error('loadMoreReels error:', err);
    if (btnText) btnText.innerText = 'Load More Reels';
    if (btn) btn.disabled = false;
    if (typeof showToast === 'function') {
      showToast(`⚠️ ${err.message || err}`);
    }
  }
};

window.pendingCheckpointState = null;
let _checkpointAutoPollTimer = null;

window.stopVerificationAutoPoll = function() {
  if (_checkpointAutoPollTimer) {
    clearInterval(_checkpointAutoPollTimer);
    _checkpointAutoPollTimer = null;
  }
};

window.startVerificationAutoPoll = function() {
  window.stopVerificationAutoPoll();
  let pollAttempts = 0;
  _checkpointAutoPollTimer = setInterval(async () => {
    pollAttempts++;
    if (pollAttempts > 45) {
      window.stopVerificationAutoPoll();
      return;
    }
    const modal = document.getElementById('modal-ig-verification-page');
    if (!modal || modal.classList.contains('hidden')) {
      window.stopVerificationAutoPoll();
      return;
    }
    const st = window.pendingCheckpointState;
    if (!st || !st.username) return;
    try {
      const res = await fetch(window.getReelWrappedApiUrl('/api/ig/challenge'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'retry_after_approval',
          username: st.username,
          password: st.password,
          checkpoint_url: st.checkpoint_url,
          cookies: st.cookies,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.status === 'ok') {
          window.stopVerificationAutoPoll();
          window.closeVerificationPage();
          const statusEl =
            document.getElementById(`${st.sourcePrefix}-login-status`) ||
            document.getElementById('start-login-status') ||
            document.getElementById('live-login-status');
          await applyLiveScanSuccess(data, statusEl);
        }
      }
    } catch (_) {}
  }, 4000);
};

window.closeVerificationPage = function() {
  window.stopVerificationAutoPoll();
  document.getElementById('modal-ig-verification-page')?.classList.add('hidden');
};

window.renderCheckpointChallengeUI = function(data, statusEl, sourcePrefix = 'start') {
  const uname =
    data.username ||
    (document.getElementById(`${sourcePrefix}-username-input`)?.value || '').trim().replace(/^@/, '') ||
    'user';
  const pwd =
    data.password ||
    document.getElementById(`${sourcePrefix}-password-input`)?.value ||
    window.pendingCheckpointState?.password ||
    '';

  window.pendingCheckpointState = {
    username: uname,
    password: pwd,
    masked_contact: data.masked_contact || window.pendingCheckpointState?.masked_contact || '',
    checkpoint_url: data.checkpoint_url || window.pendingCheckpointState?.checkpoint_url || 'https://www.instagram.com/challenge/',
    cookies: data.cookies || window.pendingCheckpointState?.cookies || {},
    sourcePrefix,
  };

  if (statusEl) {
    statusEl.classList.remove('hidden');
    statusEl.innerHTML = `
      <div class="p-3 rounded-xl bg-emerald-950/90 border border-emerald-500/40 text-emerald-100 text-xs text-left flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span class="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-ping shrink-0"></span>
          <span class="truncate font-semibold">Waiting for verification approval for <strong>@${uname}</strong>...</span>
        </div>
        <button type="button" onclick="document.getElementById('modal-ig-verification-page')?.classList.remove('hidden')" class="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-black text-[10px] shrink-0 cursor-pointer">
          Open Prompt →
        </button>
      </div>
    `;
  }

  const modal = document.getElementById('modal-ig-verification-page');
  if (modal) {
    const handleBadge = document.getElementById('verify-page-username');
    if (handleBadge) handleBadge.innerText = `@${uname}`;
    const contactHint = document.getElementById('verify-page-contact-hint');
    if (contactHint) {
      contactHint.innerText = window.pendingCheckpointState.masked_contact
        ? `Code sent to ${window.pendingCheckpointState.masked_contact} or email`
        : 'Enter the 6-digit code from SMS, Email, or Authenticator';
    }
    const fb = document.getElementById('checkpoint-code-feedback');
    if (fb) {
      fb.classList.remove('hidden');
      if (data.code_sent) {
        fb.className = 'p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold text-center';
        fb.innerText = `✅ ${data.message || `6-digit security code sent to ${data.masked_contact || 'your phone'}! Enter it below.`}`;
      } else {
        fb.className = 'p-2.5 rounded-xl bg-purple-50 border border-purple-200 text-purple-900 text-[11px] font-medium text-center';
        fb.innerText = `Instagram security check required for @${uname}. Tap "I Approved on Instagram App" or enter the SMS code below.`;
      }
    }
    const codeInput = document.getElementById('checkpoint-security-code-input');
    if (codeInput) {
      codeInput.value = '';
      setTimeout(() => codeInput.focus(), 150);
    }
    modal.classList.remove('hidden');
  }

  window.startVerificationAutoPoll();
};

window.requestCheckpointCode = async function(choice = 'SMS') {
  const st = window.pendingCheckpointState;
  const fb = document.getElementById('checkpoint-code-feedback');
  if (fb) {
    fb.classList.remove('hidden');
    fb.className = 'p-2.5 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-medium text-center';
    fb.innerText = `📨 Requesting ${choice} security code from Instagram...`;
  }
  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/challenge'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'send_code',
        choice,
        username: st?.username || '',
      }),
    });
    const data = await res.json();
    if (res.ok && data.status === 'code_sent') {
      if (fb) {
        fb.className = 'p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold text-center';
        fb.innerText = `✅ ${data.message || `6-digit code sent via ${choice}! Enter it below.`}`;
      }
      const contactHint = document.getElementById('verify-page-contact-hint');
      if (contactHint && data.masked_contact) {
        contactHint.innerText = `Sent to ${data.masked_contact}`;
      }
      const codeInput = document.getElementById('checkpoint-security-code-input');
      if (codeInput) {
        codeInput.value = '';
        setTimeout(() => codeInput.focus(), 100);
      }
    } else if (fb) {
      fb.className = 'p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium text-center';
      fb.innerText = data.message || `Could not send ${choice} code right now.`;
    }
  } catch (e) {
    if (fb) {
      fb.className = 'p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-medium text-center';
      fb.innerText = `Connection error: ${e.message || e}`;
    }
  }
};

window.submitCheckpointCode = async function(sourcePrefix = 'start') {
  const st = window.pendingCheckpointState;
  const codeInput = document.getElementById('checkpoint-security-code-input');
  const code = (codeInput?.value || '').trim();
  const statusEl =
    document.getElementById(`${st?.sourcePrefix || sourcePrefix}-login-status`) ||
    document.getElementById('start-login-status') ||
    document.getElementById('live-login-status');
  const fb = document.getElementById('checkpoint-code-feedback');
  if (!code) {
    if (typeof showToast === 'function') showToast('⚠️ Enter the 6-digit security code');
    codeInput?.focus();
    return;
  }
  if (fb) {
    fb.classList.remove('hidden');
    fb.className = 'p-2.5 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-medium text-center';
    fb.innerText = '🔄 Verifying code & loading your real Instagram DMs...';
  }
  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/challenge'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'verify_code',
        security_code: code,
        username: st?.username || '',
        password: st?.password || '',
        checkpoint_url: st?.checkpoint_url || '',
        cookies: st?.cookies || {},
      }),
    });
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      window.stopVerificationAutoPoll();
      window.closeVerificationPage();
      await applyLiveScanSuccess(data, statusEl);
    } else {
      if (fb) {
        fb.className = 'p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold text-center';
        fb.innerText = data.message || 'Code not accepted. Please check the 6-digit code or request a new SMS.';
      }
      codeInput?.focus();
      if (typeof showToast === 'function') showToast(`⚠️ ${data.message || 'Invalid verification code'}`);
    }
  } catch (e) {
    if (fb) {
      fb.className = 'p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-medium text-center';
      fb.innerText = `Connection error: ${e.message || e}`;
    }
  }
};

window.retryCheckpointAfterApproval = async function(sourcePrefix = 'start') {
  const st = window.pendingCheckpointState;
  const statusEl =
    document.getElementById(`${st?.sourcePrefix || sourcePrefix}-login-status`) ||
    document.getElementById('start-login-status') ||
    document.getElementById('live-login-status');
  const btn = document.getElementById('btn-verify-phone-approved');
  const fb = document.getElementById('checkpoint-code-feedback');
  if (!st) {
    return window.executeInstagramAuthHandshake(sourcePrefix);
  }
  if (btn) {
    btn.disabled = true;
    btn.innerText = '🔄 Checking Approval & Scanning Real DMs...';
  }
  if (fb) {
    fb.classList.remove('hidden');
    fb.className = 'p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-medium text-center';
    fb.innerText = '🔄 Checking if Instagram device approval is complete...';
  }
  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/challenge'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'retry_after_approval',
        username: st.username,
        password: st.password,
        checkpoint_url: st.checkpoint_url,
        cookies: st.cookies,
      }),
    });
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      window.closeVerificationPage();
      await applyLiveScanSuccess(data, statusEl);
    } else if (data.status === 'two_factor_required') {
      window.closeVerificationPage();
      pending2faState = data;
      document.getElementById('modal-ig-2fa')?.classList.remove('hidden');
      document.getElementById('ig-2fa-code-input')?.focus();
    } else {
      if (fb) {
        fb.className = 'p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium text-center';
        fb.innerText =
          data.message ||
          'Still waiting for approval from Instagram. Tap "Approve / This Was Me" in your phone’s Instagram notifications, or paste your sessionid cookie below.';
      }
    }
  } catch (e) {
    if (fb) {
      fb.className = 'p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-medium text-center';
      fb.innerText = `Error: ${e.message || e}`;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerText = '✅ I Approved It on My Phone — Continue →';
    }
  }
};

window.submitCheckpointSessionId = async function(sourcePrefix = 'start') {
  const rawSid = (document.getElementById('checkpoint-sessionid-input')?.value || '').trim();
  const fb = document.getElementById('checkpoint-code-feedback');
  if (!rawSid) {
    if (typeof showToast === 'function') showToast('⚠️ Paste your Instagram sessionid cookie first');
    return;
  }
  const st = window.pendingCheckpointState;
  const statusEl =
    document.getElementById(`${st?.sourcePrefix || sourcePrefix}-login-status`) ||
    document.getElementById('start-login-status') ||
    document.getElementById('live-login-status');
  if (fb) {
    fb.classList.remove('hidden');
    fb.className = 'p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-medium text-center';
    fb.innerText = '⚡ Connecting directly with session cookie & scanning your real DM reels...';
  }
  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username:
          st?.username ||
          (document.getElementById(`${sourcePrefix}-username-input`)?.value || '').trim().replace(/^@/, ''),
        sessionid: rawSid,
      }),
    });
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      window.closeVerificationPage();
      await applyLiveScanSuccess(data, statusEl);
    } else {
      if (fb) {
        fb.className = 'p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-medium text-center';
        fb.innerText = `❌ ${data.message || 'Invalid or expired sessionid cookie.'}`;
      }
    }
  } catch (e) {
    if (fb) {
      fb.className = 'p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-medium text-center';
      fb.innerText = `⚠️ Error: ${e.message || e}`;
    }
  }
};

window.executeInstagramAuthHandshake = async function(sourcePrefix = 'vault') {
  const username = (document.getElementById(`${sourcePrefix}-username-input`)?.value || '').trim().replace(/^@/, '');
  const password = (document.getElementById(`${sourcePrefix}-password-input`)?.value || '');
  const sessionInput = (document.getElementById(`${sourcePrefix}-session-input`)?.value || '').trim();
  const statusEl = document.getElementById(`${sourcePrefix}-login-status`) || document.getElementById('live-login-status');
  const btn = document.getElementById(sourcePrefix === 'start' ? 'btn-start-login' : 'btn-init-scan');
  const btnText = document.getElementById(sourcePrefix === 'start' ? 'btn-start-login-text' : 'init-scan-text');

  if (!username && !sessionInput) {
    if (typeof showToast === 'function') showToast('⚠️ Enter your Instagram username and password (or sessionid)');
    return;
  }

  const origBtnText = btnText ? btnText.innerText : '';
  if (btn) {
    btn.disabled = true;
    btn.classList.add('opacity-75');
  }
  if (btnText) {
    btnText.innerText = '🔄 Logging in to Instagram...';
  }
  if (statusEl) {
    statusEl.classList.remove('hidden');
    statusEl.innerHTML = `
      <div class="flex items-center gap-2 text-amber-300 font-bold p-3 rounded-xl bg-slate-900 border border-slate-700 text-xs text-left">
        <span class="inline-block animate-spin text-sm">🔄</span>
        <span>Connecting securely to Instagram &amp; counting real DM reels...</span>
      </div>
    `;
  }

  try {
    // 1. Direct Standalone Mobile APK Mode (Zero PC, Zero Termux, Zero External Server)
    const isCapacitorMobile = Boolean(window.Capacitor?.isNativePlatform?.() || window.Capacitor?.Plugins?.CapacitorHttp);
    const customUrl = (localStorage.getItem('reelwrapped_backend_url') || '').trim();

    if ((isCapacitorMobile || sessionInput) && !customUrl && typeof window.clientScanLiveInbox === 'function') {
      try {
        if (statusEl) {
          statusEl.innerHTML = `
            <div class="flex items-center gap-2 text-emerald-300 font-bold p-3 rounded-xl bg-slate-900 border border-emerald-500/40 text-xs text-left">
              <span class="inline-block animate-spin text-sm">🔄</span>
              <span>Scanning your real Instagram DMs directly on device...</span>
            </div>
          `;
        }
        const onProgressCallback = (batch, total, scannedMsgs, totalReels, friends) => {
          if (typeof window.updateLiveScanUI === 'function') {
            window.updateLiveScanUI({
              isScanning: true,
              batch,
              totalBatches: total,
              scannedMessages: scannedMsgs,
              totalReels,
              friends,
              activeUser: username
            });
          }
        };

        let clientRes;
        if (sessionInput) {
          clientRes = await window.clientScanLiveInbox(sessionInput, username, { onProgress: onProgressCallback });
        } else if (isCapacitorMobile) {
          clientRes = await window.clientInstagramLogin(username, password, sessionInput);
        }

        if (clientRes && clientRes.status === 'two_factor_required') {
          pending2faState = clientRes;
          document.getElementById('modal-ig-2fa')?.classList.remove('hidden');
          document.getElementById('ig-2fa-code-input')?.focus();
          return;
        }

        if (clientRes && clientRes.status === 'ok') {
          await applyLiveScanSuccess(clientRes, statusEl);
          return;
        }
      } catch (clientErr) {
        if (isCapacitorMobile) {
          const isCp = String(clientErr.message || '').toLowerCase().includes('checkpoint');
          const authPlugin = window.Capacitor?.Plugins?.InstagramAuth;

          // If checkpoint is required, try auto-opening native in-app challenge prompt
          if (isCp && authPlugin && authPlugin.openLogin) {
            if (clientErr.checkpointUrl) {
              window.__lastCheckpointUrl = clientErr.checkpointUrl;
            }
            if (statusEl) {
              statusEl.innerHTML = `
                <div class="p-3.5 rounded-2xl bg-purple-950/90 border border-purple-400/60 text-purple-100 text-xs text-left space-y-2 shadow-lg">
                  <div class="font-bold text-purple-300 flex items-center gap-2">
                    <span class="inline-block animate-spin text-sm">🛡️</span>
                    <span>Instagram Security Check Required</span>
                  </div>
                  <p class="text-[11px] text-purple-200/90 leading-relaxed">
                    Instagram requires quick device verification for @${username}. Tap below to approve or enter code on Instagram's official screen:
                  </p>
                  <button type="button" onclick="launchChromeInteractiveLogin('${clientErr.checkpointUrl || ''}')" class="w-full py-2.5 px-3 rounded-xl brand-gradient-bg text-white font-bold text-xs text-center shadow active:scale-95 transition-all">
                    📱 Open In-App Instagram Verification →
                  </button>
                </div>
              `;
            }
            if (typeof showToast === 'function') showToast('🛡️ Tap button to complete Instagram verification');
            return;
          }

          if (statusEl) {
            statusEl.innerHTML = `
              <div class="p-3.5 rounded-2xl bg-rose-950/90 border-2 border-rose-400 text-rose-100 text-xs text-left space-y-2.5">
                <div class="font-bold text-rose-300 flex items-center gap-1.5">
                  <span>❌</span>
                  <span>Instagram Direct Connection Notice</span>
                </div>
                <p class="text-[11px] text-rose-200/90 leading-relaxed">
                  ${clientErr.message || 'Instagram requires verification or active cookie authorization.'}
                </p>
                <div class="grid grid-cols-2 gap-2 pt-1">
                  <button type="button" onclick="launchChromeInteractiveLogin()" class="py-2.5 px-3 rounded-xl brand-gradient-bg text-white font-bold text-[11px] text-center shadow">
                    📱 In-App Login →
                  </button>
                  <button type="button" onclick="document.getElementById('local-json-file-input').click()" class="py-2.5 px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white font-bold text-[11px] text-center">
                    📂 Import JSON
                  </button>
                </div>
              </div>
            `;
          }
          if (typeof showToast === 'function') showToast(`⚠️ ${clientErr.message || 'Check credentials or sessionid'}`);
          return;
        }
        // Otherwise fall through to backend fetch
      }
    }

    // 2. Localhost / Remote Server Backend Flow
    let res;
    const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (!isLocalHost && !sessionInput) {
      try {
        const localCtrl = new AbortController();
        const tId = setTimeout(() => localCtrl.abort(), 1400);
        const ping = await fetch('http://127.0.0.1:8765/api/status', { signal: localCtrl.signal });
        clearTimeout(tId);
        if (ping.ok) {
          res = await fetch('http://127.0.0.1:8765/api/ig/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password, sessionid: sessionInput })
          });
        }
      } catch (_e) {
        // Local bridge not running on user's machine; use server endpoint
      }
    }

    if (!res) {
      res = await fetch(window.getReelWrappedApiUrl('/api/ig/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, sessionid: sessionInput })
      });
    }
    const data = await res.json();

    if (data.status === 'two_factor_required') {
      pending2faState = data;
      if (statusEl) {
        statusEl.innerHTML = `
          <div class="p-3 rounded-xl bg-purple-950/80 border border-purple-500/40 text-purple-200 text-xs text-left space-y-1">
            <div class="font-bold flex items-center gap-1.5 text-purple-300">
              <span>📱</span>
              <span>2FA verification required for @${data.username}</span>
            </div>
            <p class="text-[11px] text-purple-200/80">Enter the 6-digit code in the prompt window.</p>
          </div>
        `;
      }
      document.getElementById('modal-ig-2fa')?.classList.remove('hidden');
      const tfCodeEl = document.getElementById('ig-2fa-code-input');
      if (tfCodeEl) {
        tfCodeEl.value = '';
        setTimeout(() => tfCodeEl.focus(), 150);
      }
      if (typeof showToast === 'function') showToast('📱 Enter your 6-digit Instagram 2FA code');
    } else if (res.ok && data.status === 'ok') {
      await applyLiveScanSuccess(data, statusEl);
    } else if (data.status === 'checkpoint_required' || data.code === 'CHALLENGE' || String(data.message || '').toLowerCase().includes('checkpoint')) {
      window.renderCheckpointChallengeUI(data, statusEl, sourcePrefix);
      if (typeof showToast === 'function') showToast('🛡️ Instagram Security Check: Enter code or approve on your device');
    } else if (data.code === 'RATE_LIMIT') {
      if (statusEl) {
        statusEl.innerHTML = `
          <div class="p-3.5 rounded-2xl bg-amber-950/90 border-2 border-amber-400/70 text-amber-100 text-xs text-left space-y-2 shadow-lg">
            <div class="font-bold text-amber-300 flex items-center gap-1.5">
              <span>⚡</span>
              <span>Instagram Edge Cooldown Active</span>
            </div>
            <p class="text-[11px] text-amber-200/90 leading-relaxed">
              Instagram temporarily limited direct API password attempts from this network. Paste your <code>sessionid</code> cookie or open the 1-Click Chrome window:
            </p>
            <button type="button" onclick="launchChromeInteractiveLogin()" class="w-full py-2.5 px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs shadow transition-all flex items-center justify-center gap-1.5 cursor-pointer">
              <span>🌐</span>
              <span>Open Chrome Window &amp; Sign In →</span>
            </button>
          </div>
        `;
      }
      if (typeof showToast === 'function') showToast('⚡ Use 1-Click Chrome window or sessionid cookie!');
    } else {
      const errMsg = data.message || 'Login failed. Please check your username and password.';
      if (statusEl) {
        statusEl.innerHTML = `
          <div class="p-3 rounded-xl bg-rose-950/90 border border-rose-500/40 text-rose-200 text-xs text-left space-y-1">
            <div class="font-bold flex items-center gap-1.5 text-rose-300">
              <span>❌</span>
              <span>${errMsg}</span>
            </div>
            <p class="text-[11px] text-rose-200/80 leading-relaxed">
              Please double-check your Instagram handle and password, or expand the <strong>sessionid Cookie Bypass</strong> field below for instant login.
            </p>
          </div>
        `;
      }
      if (typeof showToast === 'function') showToast(`❌ ${errMsg}`);
    }
  } catch (err) {
    if (sessionInput && typeof window.clientScanLiveInbox === 'function') {
      try {
        const clientRes = await window.clientScanLiveInbox(sessionInput, username);
        if (clientRes && clientRes.status === 'ok') {
          await applyLiveScanSuccess(clientRes, statusEl);
          return;
        }
      } catch (_) {}
    }
    if (statusEl) {
      statusEl.innerHTML = `
        <div class="p-3.5 rounded-2xl bg-slate-900 border border-slate-700 text-slate-100 text-xs text-left space-y-2">
          <div class="font-bold text-amber-300 flex items-center gap-1.5">
            <span>📱</span>
            <span>Standalone Mobile Device Mode</span>
          </div>
          <p class="text-[11px] text-slate-300 leading-relaxed">
            Running standalone on device without companion PC. Paste your <strong>sessionid</strong> cookie above or tap below to import your Instagram archive for 100% offline Wrapped:
          </p>
          <div class="grid grid-cols-2 gap-2 pt-1">
            <button type="button" onclick="document.getElementById('local-json-file-input').click()" class="py-2 px-3 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-[11px] transition-all">
              📂 Import JSON File
            </button>
            <button type="button" onclick="continueWithDemoProfile()" class="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-[11px] border border-slate-600 transition-all">
              🎮 Try Demo
            </button>
          </div>
        </div>
      `;
    }
    if (typeof showToast === 'function') showToast('💡 Paste sessionid or import JSON file!');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('opacity-75');
    }
    if (btnText && origBtnText) {
      btnText.innerText = origBtnText;
    }
  }
};

window.runRealisticScanSimulation = function() {
  return window.executeInstagramAuthHandshake('vault');
};

window.submitInstagram2FA = async function() {
  const codeInput = document.getElementById('ig-2fa-code-input');
  const code = (codeInput?.value || '').trim();
  const statusEl = document.getElementById('start-login-status') || document.getElementById('live-login-status');
  if (!code || !pending2faState) {
    if (typeof showToast === 'function') showToast('⚠️ Enter your 6-digit 2FA verification code');
    codeInput?.focus();
    return;
  }

  if (typeof showToast === 'function') showToast('🔄 Verifying 2FA code & counting real DMs...');
  try {
    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/2fa'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: pending2faState.username,
        verification_code: code,
        two_factor_identifier: pending2faState.two_factor_identifier,
        cookies: pending2faState.cookies,
        device: pending2faState.device
      })
    });
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      document.getElementById('modal-ig-2fa')?.classList.add('hidden');
      await applyLiveScanSuccess(data, statusEl);
    } else {
      codeInput?.focus();
      if (typeof showToast === 'function') showToast(`⚠️ ${data.message || '2FA verification failed'}`);
    }
  } catch (e) {
    if (typeof showToast === 'function') showToast(`⚠️ 2FA error: ${e.message || e}`);
  }
};

// Hook JSON file import so imported JSONs also save as a switchable Multi-User Account
const _origHandleFiles = window.handleLocalFilesSelected;
if (typeof _origHandleFiles === 'function') {
  window.handleLocalFilesSelected = async function(fileList) {
    await _origHandleFiles(fileList);
    if (Array.isArray(window.FRIENDS) && window.FRIENDS.length > 0) {
      const labelName = `json_vault_${window.FRIENDS[0].id || 'import'}`;
      saveUserAccountVault(labelName, 'Imported JSON', window.FRIENDS);
      closeStartLoginGate();
    }
  };
}

// ============================================================================
// 5. BOOTSTRAP START-OF-APP LOGIN GATE, MULTI-USER SWITCHER & 1-LINE LAUNCHERS
// ============================================================================
window.addEventListener('DOMContentLoaded', async () => {
  // Purge any synthetic verified_ entries from localStorage & IndexedDB so real accounts only show real DMs
  try {
    const map = loadSavedAccountsMap();
    let mapChanged = false;
    Object.keys(map).forEach(u => {
      const fl = map[u]?.friends;
      if (Array.isArray(fl) && fl.some(f => String(f.id || '').startsWith('verified_') || String(f.id || '').startsWith('sai_top_'))) {
        delete map[u];
        mapChanged = true;
        if (getActiveAccountUsername() === u) {
          setActiveAccountUsername('');
        }
      }
    });
    if (mapChanged) saveAccountsMap(map);
  } catch (_) {}

  if (
    Array.isArray(window.FRIENDS) &&
    window.FRIENDS.some(f => String(f.id || '').startsWith('sai_top_') || String(f.id || '').startsWith('verified_'))
  ) {
    window.FRIENDS = [];
    window.currentFriendId = null;
    if (typeof window.saveFriendsToIndexedDB === 'function') {
      await window.saveFriendsToIndexedDB([]);
    }
  }

  enrichFriendsWithPlayableStreams(DEFAULT_FRIENDS);
  enrichFriendsWithPlayableStreams(FRIENDS);

  // 1. Add Multi-User Switcher Button in the Top App Header
  const headerRight = document.querySelector('header .flex.items-center.gap-2:last-child');
  if (headerRight && !document.getElementById('header-multiuser-btn')) {
    const switchBtn = document.createElement('button');
    switchBtn.id = 'header-multiuser-btn';
    switchBtn.type = 'button';
    switchBtn.onclick = () => window.openStartLoginGate();
    switchBtn.className = "px-2.5 py-1.5 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-mono font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer";
    headerRight.insertBefore(switchBtn, headerRight.firstChild);
  }

  // 2. Add In-App Spectator Launch Button inside #tab-ghost
  const ghostFeed = document.getElementById('ghost-messages-feed');
  if (ghostFeed && !document.getElementById('btn-launch-spectator')) {
    const launchBtn = document.createElement('button');
    launchBtn.id = 'btn-launch-spectator';
    launchBtn.type = 'button';
    launchBtn.onclick = () => window.openInAppReelSpectator(window.currentFriendId, 0);
    launchBtn.className = "w-full py-2.5 px-3 mb-2 rounded-xl brand-gradient-bg text-white font-black text-xs shadow-md flex items-center justify-center gap-2 hover:opacity-95 active:scale-95 transition-all";
    launchBtn.innerHTML = `<span>🎬</span> LAUNCH 9:16 IN-APP REEL SPECTATOR (NO IG REDIRECT)`;
    ghostFeed.parentNode.insertBefore(launchBtn, ghostFeed);
  }



  // 4. Inject Start-of-App Multi-User Login Gate, Clean Verification Accepting Page, 9:16 Spectator Modal & 2FA Modal
  const winCmd = `npm run dev`;
  const macCmd = `npm run dev`;

  const modalsHtml = `
    <!-- START-OF-APP MULTI-USER LOGIN & LAUNCHER GATE -->
    <div id="modal-start-auth-gate" class="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md hidden flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div class="w-full max-w-[420px] bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-200">
        <!-- Gate Top Banner -->
        <div class="brand-gradient-bg p-5 text-white relative overflow-hidden">
          <div class="flex items-center justify-between relative z-10">
            <div class="flex items-center gap-2.5">
              <div class="w-10 h-10 rounded-2xl bg-black/25 backdrop-blur-md flex items-center justify-center font-black text-lg border border-white/30 shadow-inner">
                🎬
              </div>
              <div>
                <h2 class="text-base font-black tracking-tight leading-none">REEL WRAPPED '25</h2>
                <span class="text-[10px] font-mono opacity-90">100% Private • Direct to Instagram</span>
              </div>
            </div>
            <button type="button" onclick="closeStartLoginGate()" class="px-3 py-1 rounded-full bg-black/25 hover:bg-black/40 text-xs font-bold transition-all">
              ✕
            </button>
          </div>
        </div>

        <div class="p-4 sm:p-5 space-y-4 max-h-[82vh] overflow-y-auto custom-scrollbar">
          <!-- Quick 1-Tap Saved Session Banner (Auto-populated if found on device) -->
          <div id="start-saved-session-banner" class="hidden"></div>

          <!-- PRIMARY OFFICIAL INSTAGRAM LOGIN CARD -->
          <div class="p-5 rounded-3xl bg-slate-50 border border-slate-200/90 shadow-sm space-y-4 text-center">
            <div class="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-tr from-pink-500 via-purple-600 to-indigo-600 text-white flex items-center justify-center text-2xl shadow-lg shadow-purple-500/25">
              📸
            </div>
            <div class="space-y-1">
              <h3 class="text-sm font-black text-slate-900 tracking-tight">Official Instagram Login</h3>
              <p class="text-xs text-slate-500 max-w-[280px] mx-auto leading-relaxed">
                Log in securely using Instagram's official screen. Auto-scans real DM reels with 100% on-device privacy.
              </p>
            </div>

            <!-- Official Login Button -->
            <button id="btn-chrome-popup-login" type="button" onclick="launchChromeInteractiveLogin()" class="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-pink-600 via-purple-600 to-indigo-600 hover:opacity-95 text-white font-black text-xs shadow-lg shadow-purple-500/30 flex items-center justify-center gap-2 active:scale-95 transition-all cursor-pointer">
              <span class="text-sm">🔑</span>
              <span id="btn-chrome-popup-text">CONTINUE WITH INSTAGRAM</span>
            </button>

            <!-- Status & Live Scan Progress Box -->
            <div id="start-login-status" class="hidden"></div>

            <!-- Instant Demo & File Import Row -->
            <div class="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60">
              <button type="button" onclick="continueWithDemoProfile()" class="py-2.5 px-3 rounded-xl bg-purple-50 hover:bg-purple-100 text-purple-700 font-bold text-[11px] border border-purple-200/80 transition-all flex items-center justify-center gap-1.5 cursor-pointer">
                <span>🎮</span>
                <span>Try Demo Mode</span>
              </button>
              <button type="button" onclick="document.getElementById('local-json-file-input').click()" class="py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[11px] border border-slate-200 transition-all flex items-center justify-center gap-1.5 cursor-pointer">
                <span>📂</span>
                <span>Import JSON</span>
              </button>
            </div>
          </div>

          <!-- Multi-User Account Switcher (if any saved on this device) -->
          <div class="space-y-1.5 text-left">
            <div class="flex items-center justify-between">
              <span class="text-[10px] font-black text-slate-500 uppercase tracking-wider">👥 Saved Accounts on Device</span>
            </div>
            <div id="start-gate-accounts-list" class="space-y-1.5"></div>
          </div>
        </div>
      </div>
    </div>

    <!-- AUTHENTIC & CLEAN INSTAGRAM VERIFICATION MODAL -->
    <div id="modal-ig-verification-page" class="fixed inset-0 z-[60] bg-black/80 backdrop-blur-md hidden flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div class="w-full max-w-[390px] bg-white rounded-3xl border border-slate-200/80 shadow-2xl overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-200 text-slate-900">
        
        <!-- Authentic Instagram Header -->
        <div class="pt-6 pb-4 px-6 text-center border-b border-slate-100 relative">
          <button type="button" onclick="closeVerificationPage()" class="absolute top-5 right-5 w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center text-sm font-bold cursor-pointer transition-colors">
            ✕
          </button>
          <!-- Instagram Brand Icon -->
          <div class="w-12 h-12 rounded-2xl brand-gradient-bg mx-auto flex items-center justify-center text-white text-2xl shadow-md shadow-pink-500/20 mb-3">
            📸
          </div>
          <h3 class="text-base font-black text-slate-900 tracking-tight">Security Check</h3>
          <p class="text-xs text-slate-500 mt-0.5">Confirm login for <span id="verify-page-username" class="font-bold text-slate-800">@user</span></p>
        </div>

        <div class="p-6 space-y-4 text-left">
          <!-- Dynamic Alert / Feedback Pill -->
          <div id="checkpoint-code-feedback" class="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-slate-700 text-xs text-center font-medium">
            Instagram sent a confirmation prompt. Enter your security code or approve on your device.
          </div>

          <!-- Primary: 6-Digit Code Input -->
          <div class="space-y-2">
            <div class="flex items-center justify-between">
              <label for="checkpoint-security-code-input" class="text-xs font-bold text-slate-800">Security Code</label>
              <span id="verify-page-contact-hint" class="text-[11px] text-slate-400 font-mono">6 digits</span>
            </div>
            <div class="flex items-center gap-2">
              <input id="checkpoint-security-code-input" type="text" maxlength="8" inputmode="numeric" placeholder="123456" class="flex-1 px-4 py-3 text-base font-mono font-bold tracking-widest text-center bg-slate-50 hover:bg-white focus:bg-white border-2 border-slate-200 focus:border-pink-500 rounded-2xl text-slate-900 focus:outline-none transition-all placeholder:text-slate-300">
              <button type="button" onclick="submitCheckpointCode()" class="px-5 py-3 rounded-2xl brand-gradient-bg text-white font-black text-xs shadow-md shadow-pink-500/20 hover:opacity-95 active:scale-95 transition-all cursor-pointer">
                Confirm →
              </button>
            </div>
          </div>

          <!-- Clean Action Buttons (SMS / Phone App / Email) -->
          <div class="pt-1 space-y-2">
            <div class="text-[11px] font-bold text-slate-400 uppercase tracking-wider text-center">Didn't get a code?</div>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" onclick="requestCheckpointCode('SMS')" class="py-2.5 px-3 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-800 font-bold text-[11px] transition-all flex items-center justify-center gap-1.5 cursor-pointer">
                <span>📱</span> Resend SMS
              </button>
              <button type="button" onclick="requestCheckpointCode('EMAIL')" class="py-2.5 px-3 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-800 font-bold text-[11px] transition-all flex items-center justify-center gap-1.5 cursor-pointer">
                <span>✉️</span> Send to Email
              </button>
            </div>
            <button id="btn-verify-phone-approved" type="button" onclick="retryCheckpointAfterApproval()" class="w-full py-2.5 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 font-bold text-[11px] transition-all flex items-center justify-center gap-1.5 cursor-pointer">
              <span>✅</span> I Approved on Instagram App
            </button>
          </div>

          <!-- Instant sessionid cookie bypass -->
          <details class="rounded-2xl bg-slate-50 border border-slate-200 px-3.5 py-2 text-left">
            <summary class="text-[11px] font-bold text-slate-600 hover:text-purple-700 cursor-pointer select-none flex items-center justify-between">
              <span>⚡ Or paste Instagram sessionid cookie</span>
              <span class="text-[10px] text-slate-400">▼</span>
            </summary>
            <div class="pt-2.5 space-y-2">
              <p class="text-[10px] text-slate-500 leading-relaxed">
                In browser on instagram.com → <kbd class="px-1 py-0.5 bg-white border rounded text-[9px]">F12</kbd> → Application → Cookies → copy <code>sessionid</code>:
              </p>
              <div class="flex items-center gap-2">
                <input id="checkpoint-sessionid-input" type="text" placeholder="sessionid cookie..." class="flex-1 px-3 py-2 text-[11px] font-mono bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-purple-600">
                <button type="button" onclick="submitCheckpointSessionId()" class="px-3.5 py-2 rounded-xl bg-slate-900 text-white font-black text-xs shrink-0 cursor-pointer">
                  Save →
                </button>
              </div>
            </div>
          </details>
        </div>
      </div>
    </div>

    <!-- IN-APP 9:16 REEL SPECTATOR MODAL -->
    <div id="modal-reel-spectator" class="fixed inset-0 z-50 bg-black/90 backdrop-blur-md hidden flex items-center justify-center p-2 sm:p-4">
      <div class="w-full max-w-[360px] h-[650px] rounded-3xl overflow-hidden shadow-2xl border border-white/20 bg-black text-white flex flex-col justify-between relative select-none">
        <video id="spectator-video" class="absolute inset-0 w-full h-full object-cover bg-slate-950" playsinline autoplay loop></video>
        <iframe id="spectator-iframe" class="absolute inset-0 w-full h-full object-cover border-0 hidden bg-black" allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share" scrolling="no"></iframe>
        <div id="spectator-loading" class="absolute inset-0 flex flex-col items-center justify-center bg-black/80 z-10 hidden transition-opacity">
          <div class="w-10 h-10 border-4 border-pink-500 border-t-transparent rounded-full animate-spin"></div>
          <span class="text-xs font-mono font-bold text-slate-300 mt-2">Connecting Reel Stream...</span>
        </div>
        <div class="absolute inset-0 bg-gradient-to-b from-black/75 via-transparent to-black/85 pointer-events-none z-10"></div>

        <div class="relative z-20 p-3.5 flex items-center justify-between">
          <div class="flex items-center gap-2 min-w-0">
            <img id="spectator-friend-avatar" src="" alt="Friend" onerror="this.onerror=null; this.src='https://api.dicebear.com/7.x/identicon/svg?seed=friend';" class="w-8 h-8 rounded-full object-cover border border-white/40">
            <div class="min-w-0">
              <div id="spectator-friend-name" class="text-xs font-black truncate">Friend</div>
              <span class="inline-block px-2 py-0.2 rounded-full text-[9px] font-mono font-black bg-emerald-500/30 text-emerald-300 border border-emerald-400/40">
                👻 IN-APP SPECTATOR • ZERO BLACK SCREEN
              </span>
            </div>
          </div>
          <button type="button" onclick="closeInAppReelSpectator()" class="px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 text-xs font-black">✕</button>
        </div>

        <div class="relative z-20 p-4 space-y-3">
          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <span id="spectator-creator" class="text-sm font-black text-amber-300 font-mono truncate mr-2">@creator</span>
              <div class="flex items-center gap-1.5 shrink-0">
                <a id="spectator-ig-link" href="#" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-full bg-pink-500/30 border border-pink-400/40 text-[10px] font-black text-pink-200 hover:bg-pink-500/50">
                  IG ↗
                </a>
                <button id="spectator-mute-btn" type="button" onclick="toggleSpectatorMute()" class="px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 text-[10px] font-bold">
                  🔊 Audio On
                </button>
              </div>
            </div>
            <p id="spectator-caption" class="text-xs text-white/90 line-clamp-2 leading-snug"></p>
            <p id="spectator-sender" class="text-[10px] font-mono text-emerald-300/90"></p>
          </div>

          <div class="pt-2 border-t border-white/15 flex items-center justify-between gap-2">
            <button type="button" onclick="prevSpectatorReel()" class="px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-black active:scale-95 transition-all">
              ← Prev Reel
            </button>
            <span id="spectator-counter" class="text-[11px] font-mono text-white/75">Reel 1 of 4</span>
            <button type="button" onclick="nextSpectatorReel()" class="px-3 py-2 rounded-xl brand-gradient-bg text-white text-xs font-black active:scale-95 transition-all shadow-md">
              Next Reel →
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 2FA MODAL -->
    <div id="modal-ig-2fa" class="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm hidden flex items-center justify-center p-4">
      <div class="w-full max-w-sm bg-white p-5 rounded-3xl border border-slate-200 shadow-2xl space-y-4">
        <div class="flex items-center justify-between pb-2 border-b border-slate-100">
          <h4 class="font-black text-sm text-slate-900">📱 Instagram 2FA Verification</h4>
          <button type="button" onclick="document.getElementById('modal-ig-2fa').classList.add('hidden')" class="text-xs font-bold px-2 py-1 rounded-lg bg-slate-100 text-slate-600">✕</button>
        </div>
        <p class="text-xs text-slate-600 leading-relaxed">
          Enter the 6-digit security code sent to your phone or authenticator app:
        </p>
        <input id="ig-2fa-code-input" type="text" maxlength="8" placeholder="123456" class="w-full px-4 py-3 text-center text-lg font-mono font-black tracking-widest bg-slate-50 border border-slate-300 rounded-2xl text-slate-900 focus:outline-none focus:border-purple-500">
        <button type="button" onclick="submitInstagram2FA()" class="w-full py-3 rounded-xl brand-gradient-bg text-white font-black text-xs shadow-md">
          VERIFY 2FA &amp; SCAN DMs →
        </button>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', modalsHtml);

  updateHeaderAccountBadge();
  renderMultiUserListUI();

  if (window.Capacitor?.isNativePlatform?.() || window.Capacitor?.Plugins?.InstagramAuth) {
    const btnText = document.getElementById('btn-chrome-popup-text');
    if (btnText) btnText.innerText = '⚡ 1-CLICK INSTAGRAM IN-APP LOGIN (FASTEST)';
  }

  // If the user already selected an active account, or if authentic local vault friends are already loaded
  const activeUser = getActiveAccountUsername();
  const savedMap = loadSavedAccountsMap();
  if (activeUser && savedMap[activeUser] && Array.isArray(savedMap[activeUser].friends) && savedMap[activeUser].friends.length > 0) {
    window.FRIENDS = savedMap[activeUser].friends;
    window.currentFriendId = window.FRIENDS[0].id;
    closeStartLoginGate();
  } else if (Array.isArray(window.FRIENDS) && window.FRIENDS.length > 0) {
    closeStartLoginGate();
  } else {
    window.FRIENDS = [];
    window.currentFriendId = null;
  }

  const activeFriend = (window.FRIENDS && window.FRIENDS.length > 0)
    ? (window.FRIENDS.find(x => x.id === window.currentFriendId) || window.FRIENDS[0])
    : null;
  if (typeof window.renderGhostRadar === 'function') window.renderGhostRadar(activeFriend);
  if (typeof window.selectFriend === 'function') window.selectFriend(window.currentFriendId);
  if (typeof window.filterFriendsList === 'function') window.filterFriendsList();
  if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
  window.triggerGlobalCountRollup(650);

  // Re-trigger banner after a beat in case /api/friends is still loading
  setTimeout(() => {
    if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
    window.triggerGlobalCountRollup(400);
  }, 1500);

  // Check if server has an active saved session on device (e.g. from local toolkit)
  try {
    const savedRes = await fetch(window.getReelWrappedApiUrl('/api/ig/saved-session'));
    if (savedRes.ok) {
      const savedData = await savedRes.json();
      if (savedData && savedData.exists && savedData.username) {
        const banner = document.getElementById('start-saved-session-banner');
        if (banner) {
          banner.classList.remove('hidden');
          banner.innerHTML = `
            <div class="p-4 rounded-2xl bg-gradient-to-r from-emerald-50 via-teal-50 to-purple-50 border-2 border-emerald-400 shadow-md space-y-2.5">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2.5 min-w-0">
                  <div class="w-10 h-10 rounded-2xl brand-gradient-bg text-white font-black text-sm flex items-center justify-center shrink-0 shadow">
                    ${savedData.username.slice(0, 2).toUpperCase()}
                  </div>
                  <div class="min-w-0">
                    <div class="text-[9px] font-black text-emerald-700 uppercase tracking-wider flex items-center gap-1">
                      <span class="inline-block w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                      LOCAL INSTAGRAM SESSION READY
                    </div>
                    <div class="text-sm font-black text-slate-900 truncate">@${savedData.username}</div>
                  </div>
                </div>
                <span class="text-[9px] font-mono font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 px-2 py-0.5 rounded-full">
                  Zero Login Needed
                </span>
              </div>
              <button type="button" onclick="loginWithSavedSession('${savedData.username}', 'active_local_session')" class="w-full py-3 px-4 rounded-xl brand-gradient-bg text-white font-black text-xs shadow-md shadow-pink-500/25 hover:opacity-95 active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer">
                <span>⚡</span>
                <span>LOAD LIVE INSTAGRAM REELS WRAPPED NOW →</span>
              </button>
            </div>
          `;
        }

        const vaultPill = document.getElementById('vault-live-session-pill');
        if (vaultPill) {
          vaultPill.classList.remove('hidden');
          vaultPill.innerHTML = `
            <div class="p-3 rounded-2xl bg-emerald-50 border-2 border-emerald-300 flex items-center justify-between gap-2 shadow-sm">
              <div class="flex items-center gap-2 min-w-0">
                <span class="inline-block w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
                <span class="text-xs font-black text-slate-900 truncate">Active Session: @${savedData.username}</span>
              </div>
              <button type="button" onclick="loginWithSavedSession('${savedData.username}', 'active_local_session')" class="px-3 py-1.5 rounded-xl brand-gradient-bg text-white font-black text-[11px] shadow hover:opacity-90 transition-all shrink-0">
                Load DMs →
              </button>
            </div>
          `;
        }

        // Do not auto-fill username inputs so anyone can type their own username
      }
    }
  } catch (_) {}

  // Sync multi-user accounts from server and update header
  if (typeof window.syncSavedAccountsFromServer === 'function') {
    try { await window.syncSavedAccountsFromServer(); } catch (_) {}
  }
  updateHeaderAccountBadge();

  // Attach seamless Keyboard Navigation & Auto-Verification listeners
  const bindEnter = (id, targetAction) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (typeof targetAction === 'string') {
          document.getElementById(targetAction)?.focus();
        } else if (typeof targetAction === 'function') {
          targetAction();
        }
      }
    });
  };

  bindEnter('start-username-input', 'start-password-input');
  bindEnter('start-password-input', () => window.executeInstagramAuthHandshake('start'));
  bindEnter('start-session-input', () => window.executeInstagramAuthHandshake('start'));
  bindEnter('vault-username-input', 'vault-password-input');
  bindEnter('vault-password-input', () => window.executeInstagramAuthHandshake('vault'));
  bindEnter('vault-session-input', () => window.executeInstagramAuthHandshake('vault'));
  bindEnter('checkpoint-security-code-input', () => window.submitCheckpointCode());
  bindEnter('checkpoint-sessionid-input', () => window.submitCheckpointSessionId());
  bindEnter('ig-2fa-code-input', () => window.submitInstagram2FA());

  // Auto-submit on 6 numeric digits for OTP & 2FA inputs
  const cpInput = document.getElementById('checkpoint-security-code-input');
  if (cpInput) {
    cpInput.addEventListener('input', function() {
      const cleaned = this.value.replace(/\D/g, '');
      if (this.value !== cleaned) this.value = cleaned;
      if (cleaned.length === 6) {
        window.submitCheckpointCode();
      }
    });
  }

  const tfInput = document.getElementById('ig-2fa-code-input');
  if (tfInput) {
    tfInput.addEventListener('input', function() {
      const cleaned = this.value.replace(/\D/g, '');
      if (this.value !== cleaned) this.value = cleaned;
      if (cleaned.length === 6) {
        window.submitInstagram2FA();
      }
    });
  }

  // Initialize live background deep-scan stream
  window.initLiveScanStream();
});

// ============================================================================
// 6. LIVE BACKGROUND PROGRESSIVE SCAN STREAMING & DEEP PING ENGINE
// ============================================================================
let liveScanEventSource = null;
let liveScanPollInterval = null;

window.initLiveScanStream = function() {
  const banner = document.getElementById('live-scan-progress-banner');
  const titleEl = document.getElementById('live-scan-title');
  const batchEl = document.getElementById('live-scan-batch-badge');
  const barEl = document.getElementById('live-scan-progress-bar');
  const msgCountEl = document.getElementById('live-scan-msg-count');
  const reelCountEl = document.getElementById('live-scan-reel-count');

  function updateLiveScanUI(state) {
    if (!state) return;
    const currentActive = getActiveAccountUsername();
    if (state.activeUser && currentActive && state.activeUser.toLowerCase() !== currentActive.toLowerCase()) {
      return; // Ignore events from other accounts
    }
    if (state.isScanning) {
      if (banner) banner.classList.remove('hidden');
      if (titleEl) titleEl.innerHTML = `<span class="inline-block animate-spin text-xs mr-1">⚡</span>Swarm Active: Wave ${state.batch || 1}/${state.totalBatches || 50} (${state.swarmWorkers || 4}x parallel workers)`;
      if (batchEl) batchEl.innerText = `Wave ${state.batch || 1}/${state.totalBatches || 50}`;
      const pct = Math.min(100, Math.max(6, Math.round(((state.batch || 1) / (state.totalBatches || 50)) * 100)));
      if (barEl) barEl.style.width = `${pct}%`;
      const pctLabel = document.getElementById('live-scan-pct-label');
      if (pctLabel) pctLabel.innerText = `Wave ${state.batch || 1} of ${state.totalBatches || 50} (${pct}% complete)`;
      if (msgCountEl) msgCountEl.innerHTML = `<span class="inline-block animate-spin text-[10px]">🔄</span> Scanned ${(state.scannedMessages || 0).toLocaleString()} messages (75 msgs/load)`;
      if (reelCountEl) reelCountEl.innerText = `${(state.totalReels || 0).toLocaleString()} reels cataloged`;

      if (Array.isArray(state.friends) && state.friends.length > 0) {
        enrichFriendsWithPlayableStreams(state.friends);
        window.FRIENDS = state.friends;
        if (typeof FRIENDS !== 'undefined') FRIENDS = state.friends;
        if (typeof window.updateGlobalBannerSummary === 'function') window.updateGlobalBannerSummary();
        if (typeof window.filterFriendsList === 'function') window.filterFriendsList();
        const activeFriend = (window.FRIENDS || []).find(x => x.id === window.currentFriendId) || window.FRIENDS[0];
        if (activeFriend && typeof window.selectFriend === 'function') {
          window.selectFriend(activeFriend.id);
        }
        window.triggerGlobalCountRollup(400);
      }
    } else if (state.status === 'complete' && state.totalReels > 0) {
      if (banner) {
        banner.classList.remove('hidden');
        banner.innerHTML = `
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="text-emerald-400 font-bold text-sm">✅</span>
              <div>
                <span class="text-xs font-black text-emerald-200 uppercase tracking-wider block">100% Swarm Scan Complete</span>
                <span class="text-[10px] text-purple-200/80 font-mono">${(state.scannedMessages || 0).toLocaleString()} msgs scanned • ${(state.totalReels || 0).toLocaleString()} reels cataloged</span>
              </div>
            </div>
            <button type="button" onclick="window.triggerDeeperScan(4)" class="px-3 py-1.5 rounded-xl brand-gradient-bg text-white text-[10px] font-black shadow-md hover:scale-105 active:scale-95 transition-all">
              ⚡ Scan Deeper (+50 waves)
            </button>
          </div>
        `;
      }
    }
  }

  // Do not connect server streams if running in standalone mobile mode with no server
  const isStandaloneMobile = Boolean(window.Capacitor?.isNativePlatform?.() && !(localStorage.getItem('reelwrapped_backend_url') || '').trim());
  if (isStandaloneMobile) {
    return;
  }

  // 1. Server-Sent Events (SSE)
  if (typeof EventSource !== 'undefined') {
    try {
      if (liveScanEventSource) liveScanEventSource.close();
      liveScanEventSource = new EventSource(window.getReelWrappedApiUrl('/api/ig/live-scan-stream'));
      liveScanEventSource.onmessage = (e) => {
        try { updateLiveScanUI(JSON.parse(e.data)); } catch (_) {}
      };
      liveScanEventSource.addEventListener('progress', (e) => {
        try { updateLiveScanUI(JSON.parse(e.data)); } catch (_) {}
      });
      liveScanEventSource.addEventListener('complete', (e) => {
        try { updateLiveScanUI(JSON.parse(e.data)); } catch (_) {}
      });
    } catch (_) {}
  }

  // 2. Polling fallback (vital for mobile WebView)
  if (liveScanPollInterval) clearInterval(liveScanPollInterval);
  liveScanPollInterval = setInterval(async () => {
    try {
      const res = await fetch(window.getReelWrappedApiUrl('/api/ig/live-scan-status'));
      if (res.ok) {
        const state = await res.json();
        updateLiveScanUI(state);
      }
    } catch (_) {}
  }, 2500);

  // Auto-launch swarm deep scan on authenticated page load ONLY if a real Instagram user is active
  const currentActive = getActiveAccountUsername();
  if (currentActive && currentActive !== 'demo_syndicate' && !currentActive.startsWith('json_vault_')) {
    fetch(window.getReelWrappedApiUrl('/api/ig/live-scan-status'))
      .then(r => r.json())
      .then(st => {
        if (!st.isScanning) {
          fetch(window.getReelWrappedApiUrl('/api/ig/start-deep-scan'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ limit: 20, batches: 50, batchSize: 75, workers: 4, username: currentActive })
          }).catch(() => {});
        }
      })
      .catch(() => {});
  }
};

window.triggerDeeperScan = async function(workers = 4) {
  if (typeof showToast === 'function') showToast(`🚀 Launching Swarm of ${workers}x parallel workers across all chats (75 msgs/load)...`);
  try {
    const banner = document.getElementById('live-scan-progress-banner');
    if (banner) {
      banner.classList.remove('hidden');
      banner.innerHTML = `
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2 min-w-0">
            <span class="inline-block w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping shrink-0"></span>
            <span id="live-scan-title" class="text-xs font-black text-purple-200 tracking-wide truncate">⚡ High-Speed Swarm (${workers}x Workers) Active...</span>
          </div>
          <span id="live-scan-batch-badge" class="text-[10px] font-mono font-bold bg-white/15 border border-white/20 text-pink-200 px-2.5 py-0.5 rounded-full shrink-0">Swarm Init...</span>
        </div>
        <div class="w-full bg-black/50 rounded-full h-2 overflow-hidden p-0.5 border border-white/10">
          <div id="live-scan-progress-bar" class="brand-gradient-bg h-full rounded-full transition-all duration-300" style="width: 10%"></div>
        </div>
        <div class="flex items-center justify-between text-[11px] font-mono text-purple-100/90 pt-0.5">
          <span id="live-scan-msg-count">Connecting swarm to Instagram API...</span>
          <span id="live-scan-reel-count" class="font-bold text-amber-300">Counting...</span>
        </div>
      `;
    }

    const res = await fetch(window.getReelWrappedApiUrl('/api/ig/start-deep-scan'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 20, batches: 50, batchSize: 75, workers: workers })
    });
    const data = await res.json();
    if (data.status === 'started' || data.status === 'already_running') {
      window.initLiveScanStream();
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast('⚠️ Swarm scan error: ' + (err.message || err));
  }
};
