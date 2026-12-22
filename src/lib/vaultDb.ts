import type { AccountVault, CachedThreadArchive } from '../types/reel';

const DB_NAME = 'ReelWrappedVaultDB_v4';
const DB_VERSION = 2;
const STORE_NAME = 'account_vaults';
const THREAD_STORE = 'thread_items';
const ACTIVE_ACCOUNT_KEY = 'rw_active_account_v4';
const SESSION_COOKIE_PREFIX = 'rw_session_cookie_v4:';

function openVaultDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'accountKey' });
      }
      if (!db.objectStoreNames.contains(THREAD_STORE)) {
        db.createObjectStore(THREAD_STORE, { keyPath: 'threadKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function getActiveAccountKey(): string {
  try {
    return localStorage.getItem(ACTIVE_ACCOUNT_KEY) || '';
  } catch {
    return '';
  }
}

export function setActiveAccountKey(accountKey: string): void {
  try {
    if (accountKey) {
      localStorage.setItem(ACTIVE_ACCOUNT_KEY, accountKey);
    } else {
      localStorage.removeItem(ACTIVE_ACCOUNT_KEY);
    }
  } catch {
    // ignore storage quota/privacy mode errors
  }
}

/**
 * The session cookie has to outlive the app process: Android destroys
 * sessionStorage when it kills the WebView, which looked to the user like
 * Instagram signing them out after a scan. It is kept in localStorage instead,
 * with sessionStorage only as a fallback for cookies saved by older builds.
 */
export function saveSessionCookieForAccount(accountKey: string, sessionCookie: string): void {
  const key = `${SESSION_COOKIE_PREFIX}${accountKey}`;
  try {
    if (sessionCookie) {
      localStorage.setItem(key, sessionCookie);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore quota/privacy errors
  }
  try {
    sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function getSessionCookieForAccount(accountKey: string): string {
  const key = `${SESSION_COOKIE_PREFIX}${accountKey}`;
  try {
    const stored = localStorage.getItem(key);
    if (stored) return stored;
  } catch {
    // fall through to the legacy store
  }
  try {
    return sessionStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

export async function saveAccountVault(vault: AccountVault): Promise<void> {
  const db = await openVaultDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(vault);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  setActiveAccountKey(vault.accountKey);
}

export async function loadAccountVault(accountKey: string): Promise<AccountVault | null> {
  if (!accountKey) return null;
  const db = await openVaultDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(accountKey);
    req.onsuccess = () => resolve((req.result as AccountVault) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function listSavedVaults(): Promise<AccountVault[]> {
  try {
    const db = await openVaultDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const list = ((req.result as AccountVault[]) || []).sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function loadThreadArchive(
  accountKey: string,
  threadId: string
): Promise<CachedThreadArchive | null> {
  if (!accountKey || !threadId) return null;
  try {
    const db = await openVaultDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(THREAD_STORE, 'readonly');
      const req = tx.objectStore(THREAD_STORE).get(`${accountKey}::${threadId}`);
      req.onsuccess = () => resolve((req.result as CachedThreadArchive) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function saveThreadArchive(archive: CachedThreadArchive): Promise<void> {
  if (!archive.threadKey) return;
  try {
    const db = await openVaultDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(THREAD_STORE, 'readwrite');
      tx.objectStore(THREAD_STORE).put(archive);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore storage quota errors
  }
}

function legacyReactionCount(item: any): number {
  const r = item?.reactions;
  if (!r) return 0;
  if (Array.isArray(r)) return r.length;
  return (Array.isArray(r.emojis) ? r.emojis.length : 0) + (Array.isArray(r.likes) ? r.likes.length : 0);
}

/** Merges and deduplicates converted direct items newest-first without double-counting. */
export function mergeLegacyItems(existing: any[], incoming: any[]): any[] {
  const byKey = new Map<string, any>();
  const keyFor = (item: any, fallbackIdx: number): string => {
    const id = String(item?.item_id || '');
    if (id) return `id:${id}`;
    const url = String(item?.xma_media_share?.[0]?.target_url || item?.text || '');
    return `ts:${item?.timestamp || 0}|${item?.user_id || ''}|${item?.item_type || ''}|${url || fallbackIdx}`;
  };
  for (let i = 0; i < existing.length; i++) {
    const item = existing[i];
    if (item) byKey.set(keyFor(item, i), item);
  }
  for (let i = 0; i < incoming.length; i++) {
    const item = incoming[i];
    if (!item) continue;
    const k = keyFor(item, existing.length + i);
    const prev = byKey.get(k);
    if (!prev || (!prev.user_id && item.user_id)) {
      byKey.set(k, item);
    } else if (legacyReactionCount(item) > legacyReactionCount(prev)) {
      byKey.set(k, { ...prev, reactions: item.reactions });
    }
  }
  return Array.from(byKey.values()).sort(
    (a, b) => Number(b?.timestamp || 0) - Number(a?.timestamp || 0)
  );
}

export async function deleteAccountVault(accountKey: string): Promise<void> {
  const db = await openVaultDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(accountKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  saveSessionCookieForAccount(accountKey, '');
  if (getActiveAccountKey() === accountKey) {
    setActiveAccountKey('');
  }
}

export async function purgeAllVaults(): Promise<void> {
  try {
    const db = await openVaultDB();
    await new Promise<void>((resolve, reject) => {
      const stores = db.objectStoreNames.contains(THREAD_STORE)
        ? [STORE_NAME, THREAD_STORE]
        : [STORE_NAME];
      const tx = db.transaction(stores, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      if (db.objectStoreNames.contains(THREAD_STORE)) {
        tx.objectStore(THREAD_STORE).clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    setActiveAccountKey('');
    for (const store of [localStorage, sessionStorage]) {
      try {
        for (const k of Object.keys(store)) {
          if (k.startsWith(SESSION_COOKIE_PREFIX)) {
            store.removeItem(k);
          }
        }
      } catch {
        // ignore
      }
    }
  }
}
