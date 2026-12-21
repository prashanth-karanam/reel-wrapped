import { strFromU8 } from 'fflate';
import { decodeHtmlEntities, parseHtmlExportDate } from './htmlExportParser';
import { toLocalDateKey } from './telemetry';
import type { WatchHistoryRecord } from '../types/reel';

export interface WatchHistoryItem {
  code?: string;
  author?: string;
  title?: string;
  link?: string;
  time?: string;
  timestampMs?: number;
}

interface RawWatchEntry {
  code: string;
  author: string;
  title: string;
  link: string;
  time: string;
  timestampMs: number;
}

const WATCH_FILE_RE =
  /(?:^|\/)(?:watch_history|watched_videos|viewed_reels|videos_watched)\.(?:html|json)$/i;

const WATCH_SCAN_LIMIT = 100;

function htmlToText(fragment: string): string {
  return decodeHtmlEntities(
    String(fragment || '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** Reads a label/value table row from an export HTML block. */
function rowValue(block: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<td[^>]*>\\s*${escaped}\\s*<\\/td>\\s*<td[^>]*>([\\s\\S]*?)<\\/td>`, 'i');
  const m = block.match(re);
  return m ? htmlToText(m[1]) : '';
}

function toTimestampMs(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1e14) return Math.floor(value / 1000);
    if (value > 1e11) return Math.floor(value);
    if (value > 1e9) return Math.floor(value * 1000);
    return 0;
  }
  const text = String(value).trim();
  if (!text) return 0;
  if (/^\d+(?:\.\d+)?$/.test(text)) return toTimestampMs(Number(text));
  const htmlDate = parseHtmlExportDate(text);
  if (htmlDate > 0) return htmlDate;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function codeFromLink(link: string): string {
  const m = String(link || '').match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
  return m ? m[1] : '';
}

function authorFromLink(link: string): string {
  const m = String(link || '').match(/instagram\.com\/([A-Za-z0-9._]{2,30})\/(?:reel|reels|p|tv)\//i);
  return m ? m[1] : '';
}

function entryFromLink(link: string, title: string, time: string, timestampMs: number): RawWatchEntry | null {
  const cleanLink = String(link || '').trim();
  if (!cleanLink) return null;
  const ts = timestampMs || toTimestampMs(time);
  return {
    code: codeFromLink(cleanLink),
    author: authorFromLink(cleanLink),
    title: String(title || '').trim().slice(0, 240),
    link: cleanLink,
    time: time ? String(time).trim().slice(0, 60) : ts ? new Date(ts).toISOString().slice(0, 10) : '',
    timestampMs: ts,
  };
}

/** Parses one watch-history HTML page (blocks built from `pam` divs). */
export function parseWatchHistoryHtml(html: string): RawWatchEntry[] {
  const source = String(html || '');
  if (!source) return [];
  const entries: RawWatchEntry[] = [];
  const starts: number[] = [];
  const re = /<div[^>]*class="[^"]*\bpam\b[^"]*"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) starts.push(m.index);
  const blocks: string[] =
    starts.length > 0
      ? starts.map((start, i) => source.slice(start, i + 1 < starts.length ? starts[i + 1] : source.length))
      : [source];
  for (const block of blocks) {
    const timeMatch = block.match(
      /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, \d{4}(?:,? \d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?)?/i
    );
    const time = timeMatch ? timeMatch[0] : '';
    const linkMatch = block.match(
      /href="([^"]*instagram\.com\/(?:reel|reels|p|tv)\/[^"]+)"/i
    );
    if (linkMatch) {
      const link = decodeHtmlEntities(linkMatch[1]);
      const text = htmlToText(block).slice(0, 400);
      const entry = entryFromLink(link, text, time, 0);
      if (entry) entries.push(entry);
      continue;
    }
    // Export videos_watched / watch_history pages can list only the account
    // name and time (no reel link). Count those rows too.
    if (starts.length === 0) continue;
    const author = rowValue(block, 'Username') || rowValue(block, 'Owner') || rowValue(block, 'Name');
    const caption = rowValue(block, 'Caption') || rowValue(block, 'Title');
    const text = htmlToText(block).slice(0, 400);
    if (!author && !caption && !time) continue;
    entries.push({
      code: '',
      author: author.replace(/^@/, ''),
      title: caption || (author ? '' : text),
      link: '',
      time: time ? time.slice(0, 60) : '',
      timestampMs: toTimestampMs(time),
    });
  }
  return entries;
}

function collectFromObject(node: any, out: RawWatchEntry[], depth: number = 0): void {
  if (!node || depth > 6 || out.length > 5000) return;
  if (Array.isArray(node)) {
    for (const item of node) collectFromObject(item, out, depth + 1);
    return;
  }
  if (typeof node === 'string') {
    if (/instagram\.com\/(?:reel|reels|p|tv)\//i.test(node)) {
      const entry = entryFromLink(node, '', '', 0);
      if (entry) out.push(entry);
    }
    return;
  }
  if (typeof node !== 'object') return;

  // Older export shape: string_map_data with a URL/href + timestamp.
  if (node.string_map_data && typeof node.string_map_data === 'object') {
    const map = node.string_map_data as Record<string, any>;
    let link = '';
    let title = '';
    let author = '';
    let ts = 0;
    let time = '';
    for (const [key, val] of Object.entries(map)) {
      if (!val || typeof val !== 'object') continue;
      const v = val as any;
      const keyLower = key.toLowerCase();
      if (typeof v.href === 'string' && /instagram\.com\//i.test(v.href)) link = v.href;
      else if (typeof v.value === 'string' && /instagram\.com\/(?:reel|reels|p|tv)\//i.test(v.value)) {
        link = v.value;
      }
      if (/url|link|reel|video|watch/i.test(keyLower) && !link && typeof v.value === 'string' && /^https?:/i.test(v.value)) {
        link = v.value;
      }
      if (/caption|title/i.test(keyLower) && typeof v.value === 'string') title = v.value;
      if (/owner|username|author|account/i.test(keyLower) && typeof v.value === 'string') {
        author = v.value.replace(/^@/, '');
      }
      if (/time|timestamp|date/i.test(keyLower)) {
        if (v.timestamp) ts = toTimestampMs(v.timestamp);
        if (typeof v.value === 'string') time = v.value;
      }
    }
    if (link) {
      const entry = entryFromLink(link, title, time, ts);
      if (entry) out.push(entry);
    } else if (title || author || ts || time) {
      out.push({
        code: '',
        author,
        title: title || (author ? '' : 'Videos watched'),
        link: '',
        time: time ? String(time).slice(0, 60) : ts ? new Date(ts).toISOString().slice(0, 10) : '',
        timestampMs: ts,
      });
    }
  }

  if (Array.isArray(node.label_values)) {
    let link = '';
    let title = '';
    let author = '';
    let time = '';
    let ts = 0;
    for (const row of node.label_values) {
      const label = String(row?.label || row?.title || '').toLowerCase();
      const value = row?.value != null ? String(row.value) : '';
      const href = row?.href ? String(row.href) : '';
      if (/url|link/i.test(label) && (href || value)) link = href || value;
      if (/caption|title/i.test(label) && value) title = value;
      if (/owner|username|author|account/i.test(label) && value) author = value.replace(/^@/, '');
      if (/time|timestamp|date/i.test(label) && value) {
        time = value;
        ts = toTimestampMs(value);
      }
    }
    if (link) {
      const entry = entryFromLink(link, title, time, ts);
      if (entry) out.push(entry);
    } else if (title || author || ts || time) {
      out.push({
        code: '',
        author,
        title: title || (author ? '' : 'Videos watched'),
        link: '',
        time: time ? String(time).slice(0, 60) : ts ? new Date(ts).toISOString().slice(0, 10) : '',
        timestampMs: ts,
      });
    }
  }

  if (Array.isArray(node.string_list_data) && node.string_list_data.length > 0) {
    for (const row of node.string_list_data) {
      const href = String(row?.href || '');
      if (!/instagram\.com\/(?:reel|reels|p|tv)\//i.test(href)) continue;
      const ts = toTimestampMs(row?.timestamp);
      const entry = entryFromLink(href, String(node.title || ''), '', ts);
      if (entry) out.push(entry);
    }
  }

  for (const [key, val] of Object.entries(node)) {
    if (key === 'string_map_data' || key === 'label_values' || key === 'string_list_data') continue;
    if (val && typeof val === 'object') collectFromObject(val, out, depth + 1);
  }
}

/** Parses one watch-history JSON file with tolerant shape handling. */
export function parseWatchHistoryJson(raw: string): RawWatchEntry[] {
  let json: any;
  try {
    json = JSON.parse(String(raw || ''));
  } catch {
    return [];
  }
  const out: RawWatchEntry[] = [];
  collectFromObject(json, out);
  return out;
}

function dedupeEntries(entries: RawWatchEntry[]): RawWatchEntry[] {
  const seen = new Set<string>();
  const out: RawWatchEntry[] = [];
  for (const entry of entries) {
    const key = entry.link
      ? `${entry.link}|${entry.timestampMs || entry.time}`
      : `${entry.title}|${entry.time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** Turns raw watch entries into the saved vault summary (day buckets + sample list). */
export function summarizeWatchEntries(
  rawEntries: RawWatchEntry[] | Array<Record<string, any>>,
  source: WatchHistoryRecord['source'],
  nowMs: number = Date.now()
): WatchHistoryRecord | null {
  const entries: RawWatchEntry[] = [];
  for (const raw of rawEntries || []) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as any;
    let link = String(item.link || item.url || item.href || '').trim();
    if (!link && item.code) link = `https://www.instagram.com/reel/${item.code}/`;
    const code = String(item.code || codeFromLink(link) || '');
    const author = String(item.author || authorFromLink(link) || '').replace(/^@/, '');
    const ts = toTimestampMs(item.timestampMs ?? item.timestamp ?? item.ts ?? item.time ?? 0);
    const title = String(item.title || item.caption || '').trim().slice(0, 240);
    const time = String(item.time || '').trim().slice(0, 60);
    entries.push({
      code,
      author,
      title,
      link,
      time,
      timestampMs: ts,
    });
  }
  if (entries.length === 0) return null;
  const unique = dedupeEntries(entries);
  const days: Record<string, number> = {};
  let firstDate = '';
  let lastDate = '';
  for (const entry of unique) {
    if (!(entry.timestampMs > 0)) continue;
    const key = toLocalDateKey(entry.timestampMs);
    days[key] = (days[key] || 0) + 1;
    if (!firstDate || key < firstDate) firstDate = key;
    if (!lastDate || key > lastDate) lastDate = key;
  }
  const items: WatchHistoryItem[] = unique.slice(0, WATCH_SCAN_LIMIT).map((entry) => ({
    code: entry.code || undefined,
    author: entry.author || undefined,
    title: entry.title || undefined,
    link: entry.link || undefined,
    time: entry.time || undefined,
    timestampMs: entry.timestampMs || undefined,
  }));
  return {
    totalWatched: unique.length,
    reelsWatched: unique.length,
    days,
    firstDate: firstDate || undefined,
    lastDate: lastDate || undefined,
    updatedAt: nowMs,
    source,
    items,
  };
}

/**
 * Reads watch-history files from an already unzipped export. Supports the
 * export's videos_watched / watch_history / viewed_reels names in HTML or JSON.
 */
export function extractWatchHistoryFromUnzipped(
  unzipped: Record<string, Uint8Array>
): WatchHistoryRecord | null {
  const collected: RawWatchEntry[] = [];
  for (const [relativePath, bytes] of Object.entries(unzipped || {})) {
    const lower = String(relativePath || '').toLowerCase().replace(/\\/g, '/');
    if (lower.endsWith('/') || lower.includes('__macosx')) continue;
    if (!WATCH_FILE_RE.test(lower)) continue;
    try {
      const text = strFromU8(bytes);
      if (lower.endsWith('.html')) {
        collected.push(...parseWatchHistoryHtml(text));
      } else {
        collected.push(...parseWatchHistoryJson(text));
      }
    } catch {
      // Ignore a damaged file; other files still load.
    }
  }
  return summarizeWatchEntries(collected, 'export_zip');
}

interface WatchHistoryBridge {
  startWatchHistoryScan?: () => void;
}

declare global {
  interface Window {
    __onAndroidWatchHistoryResult?: (payloadJson: string) => void;
  }
}

export function isWatchHistoryScanAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const b = (window as any).AndroidReelWrapped as WatchHistoryBridge | undefined;
  return Boolean(b?.startWatchHistoryScan);
}

export type WatchHistoryScanResult =
  | { ok: true; record: WatchHistoryRecord }
  | { ok: false; message: string; loginRequired?: boolean };

/**
 * Uses the Android app's background WebView to call Instagram's private
 * Bloks Seen Content screen (the native Watch history screen). The desktop
 * web has no watch history route, so if Instagram blocks the screen the result
 * explains to import the full export ZIP (which carries videos_watched).
 */
export function androidScanWatchHistory(timeoutMs: number = 75_000): Promise<WatchHistoryScanResult> {
  const bridge = typeof window !== 'undefined'
    ? ((window as any).AndroidReelWrapped as WatchHistoryBridge | undefined)
    : undefined;
  if (!bridge?.startWatchHistoryScan) {
    return Promise.resolve({
      ok: false,
      message: 'Watch history check runs only in the Android app. Import your full export ZIP to count reels watched.',
    });
  }
  if (typeof window.__onAndroidWatchHistoryResult === 'function') {
    return Promise.resolve({ ok: false, message: 'A watch history check is already running.' });
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: WatchHistoryScanResult) => {
      if (settled) return;
      settled = true;
      window.__onAndroidWatchHistoryResult = undefined;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    timer = setTimeout(() => {
      finish({
        ok: false,
        message: 'The watch history check took too long. Check your connection and try again.',
      });
    }, timeoutMs);
    window.__onAndroidWatchHistoryResult = (payloadJson: string) => {
      let data: any = null;
      try {
        data = JSON.parse(String(payloadJson || '{}'));
      } catch {
        finish({ ok: false, message: 'Instagram sent back an unreadable watch history response.' });
        return;
      }
      const status = String(data?.status || '');
      if (status === 'login_required') {
        finish({
          ok: false,
          loginRequired: true,
          message: 'Sign in to Instagram again to read your watch history.',
        });
        return;
      }
      const items = Array.isArray(data?.items) ? data.items : [];
      const record = summarizeWatchEntries(items, 'live_scan');
      if (record && record.reelsWatched > 0) {
        finish({ ok: true, record });
        return;
      }
      if (status === 'ok' || status === 'empty' || items.length === 0) {
        finish({
          ok: false,
          message:
            'Instagram did not return watch history for this session. Import your export ZIP (Videos watched) to fill this number.',
        });
        return;
      }
      finish({
        ok: false,
        message: String(data?.message || 'Could not read your watch history. Try again in a minute.'),
      });
    };
    try {
      bridge.startWatchHistoryScan!();
    } catch (err: any) {
      finish({ ok: false, message: err?.message || 'Could not open the watch history scanner.' });
    }
  });
}
