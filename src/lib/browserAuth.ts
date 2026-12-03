import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export type IgPageStage = 'login_flow' | '2fa' | 'challenge' | 'authenticated' | 'other';

export interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  expires?: number;
}

export interface ExtractedIgCookies {
  sessionid: string;
  dsUserId: string;
  csrftoken: string;
  cookieHeader: string;
}

export interface DetectedBrowser {
  name: string;
  executablePath: string;
}

export function isLoopbackIp(ip: string | undefined): boolean {
  if (!ip) return false;
  const normalized = ip.trim().toLowerCase();
  if (normalized === '::1' || normalized === 'localhost') return true;
  const bareV4 = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
  return bareV4 === '127.0.0.1' || bareV4.startsWith('127.');
}

export function classifyInstagramPageUrl(urlStr: string): IgPageStage {
  let u: URL;
  try {
    u = new URL(String(urlStr || '').trim());
  } catch {
    return 'other';
  }

  const host = u.hostname.toLowerCase();
  if (host !== 'www.instagram.com' && host !== 'instagram.com' && host !== 'm.instagram.com') {
    return 'other';
  }

  const p = u.pathname.toLowerCase();
  if (p.includes('/two_factor')) {
    return '2fa';
  }
  if (
    p.startsWith('/challenge') ||
    p.startsWith('/checkpoint') ||
    p.startsWith('/accounts/suspended') ||
    p.startsWith('/consent') ||
    p.startsWith('/privacy/checks')
  ) {
    return 'challenge';
  }
  if (
    p.startsWith('/accounts/login') ||
    p.startsWith('/accounts/emailsignup') ||
    p.startsWith('/accounts/password') ||
    p === '/login' ||
    p === '/login/'
  ) {
    return 'login_flow';
  }

  return 'authenticated';
}

export function extractInstagramCookiesFromCdp(
  cookies: CdpCookie[],
  nowEpochSec: number = Math.floor(Date.now() / 1000)
): ExtractedIgCookies | null {
  if (!Array.isArray(cookies) || cookies.length === 0) return null;

  const jar = new Map<string, string>();
  for (const c of cookies) {
    if (!c || typeof c.name !== 'string' || typeof c.value !== 'string') continue;
    const name = c.name.trim();
    const value = c.value.trim();
    if (!name || !value || /[;\r\n]/.test(name) || /[;\r\n]/.test(value)) continue;

    const domain = String(c.domain || '').trim().toLowerCase();
    if (domain !== '.instagram.com' && domain !== 'instagram.com' && domain !== 'www.instagram.com') {
      continue;
    }

    if (typeof c.expires === 'number' && c.expires > 0 && c.expires < nowEpochSec) {
      continue;
    }

    // Prefer root/.instagram.com or set first non-empty occurrence
    if (!jar.has(name) || domain === '.instagram.com') {
      jar.set(name, value);
    }
  }

  const rawSessionId = jar.get('sessionid') || '';
  if (!rawSessionId) return null;

  let decodedSessionId = rawSessionId;
  try {
    decodedSessionId = decodeURIComponent(rawSessionId);
  } catch {
    decodedSessionId = rawSessionId;
  }

  let dsUserId = jar.get('ds_user_id') || '';
  if (!dsUserId) {
    const firstPart = decodedSessionId.split(/%3A|:/)[0];
    if (/^\d+$/.test(firstPart)) {
      dsUserId = firstPart;
      jar.set('ds_user_id', dsUserId);
    }
  }

  if (!dsUserId) return null;

  jar.set('sessionid', encodeURIComponent(decodedSessionId));
  const csrftoken = jar.get('csrftoken') || '';

  const cookieHeader = Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  return {
    sessionid: decodedSessionId,
    dsUserId,
    csrftoken,
    cookieHeader,
  };
}

export function findInstalledChromiumBrowser(options?: {
  platform?: string;
  env?: Record<string, string | undefined>;
  fileExists?: (filePath: string) => boolean;
}): DetectedBrowser | null {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const exists = options?.fileExists ?? ((p: string) => fs.existsSync(p));

  const customPath = env.IG_BROWSER_PATH?.trim();
  if (customPath && exists(customPath)) {
    return { name: 'Custom Chromium Browser', executablePath: customPath };
  }

  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LocalAppData || '';

    const candidates: DetectedBrowser[] = [
      { name: 'Google Chrome', executablePath: path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { name: 'Google Chrome', executablePath: path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      ...(localAppData
        ? [{ name: 'Google Chrome', executablePath: path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') }]
        : []),
      { name: 'Microsoft Edge', executablePath: path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { name: 'Microsoft Edge', executablePath: path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { name: 'Brave', executablePath: path.join(programFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') },
      ...(localAppData
        ? [{ name: 'Brave', executablePath: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') }]
        : []),
    ];

    return candidates.find((c) => exists(c.executablePath)) || null;
  }

  if (platform === 'darwin') {
    const candidates: DetectedBrowser[] = [
      { name: 'Google Chrome', executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { name: 'Microsoft Edge', executablePath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { name: 'Brave', executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
      { name: 'Chromium', executablePath: '/Applications/Chromium.app/Contents/MacOS/Chromium' },
    ];
    return candidates.find((c) => exists(c.executablePath)) || null;
  }

  const binNames: Array<{ name: string; bin: string }> = [
    { name: 'Google Chrome', bin: 'google-chrome' },
    { name: 'Google Chrome', bin: 'google-chrome-stable' },
    { name: 'Microsoft Edge', bin: 'microsoft-edge' },
    { name: 'Chromium', bin: 'chromium' },
    { name: 'Chromium', bin: 'chromium-browser' },
    { name: 'Brave', bin: 'brave-browser' },
  ];

  const pathDirs = (env.PATH || '/usr/local/bin:/usr/bin:/bin').split(path.delimiter).filter(Boolean);
  for (const { name, bin } of binNames) {
    for (const dir of pathDirs) {
      const fullPath = path.join(dir, bin);
      if (exists(fullPath)) {
        return { name, executablePath: fullPath };
      }
    }
  }

  return null;
}

export function getFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to bind ephemeral loopback port.')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export async function fetchCdpVersion(port: number): Promise<{
  Browser?: string;
  'User-Agent'?: string;
  webSocketDebuggerUrl?: string;
} | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    return (await res.json()) as any;
  } catch {
    return null;
  }
}

export async function fetchCdpTargets(port: number): Promise<
  Array<{
    id: string;
    type: string;
    url: string;
    title?: string;
    webSocketDebuggerUrl?: string;
  }>
> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function cdpSendCommand(
  wsUrl: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs: number = 8000
): Promise<any> {
  const WsCtor = globalThis.WebSocket;
  if (typeof WsCtor !== 'function') {
    throw new Error('Node runtime does not support native WebSocket (Node 22+ required).');
  }

  const ws = new WsCtor(wsUrl);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP connect timeout (${method})`)), timeoutMs);
    ws.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    ws.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket connection failed (${method})`));
      },
      { once: true }
    );
  });

  try {
    const reqId = 1;
    return await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.removeEventListener('message', handleMessage);
        ws.removeEventListener('close', handleClose);
        reject(new Error(`CDP command timeout (${method})`));
      }, timeoutMs);

      const handleClose = () => {
        clearTimeout(timer);
        ws.removeEventListener('message', handleMessage);
        reject(new Error(`CDP WebSocket closed before reply (${method})`));
      };

      const handleMessage = (ev: MessageEvent) => {
        try {
          const parsed = JSON.parse(String(ev.data));
          if (parsed.id === reqId) {
            clearTimeout(timer);
            ws.removeEventListener('message', handleMessage);
            ws.removeEventListener('close', handleClose);
            if (parsed.error) {
              reject(new Error(parsed.error.message || `CDP error (${method})`));
            } else {
              resolve(parsed.result);
            }
          }
        } catch {
          // ignore non-matching frames
        }
      };

      ws.addEventListener('message', handleMessage);
      ws.addEventListener('close', handleClose, { once: true });

      ws.send(JSON.stringify({ id: reqId, method, params }));
    });
  } finally {
    try {
      ws.close();
    } catch {
      // ignore close cleanup errors
    }
  }
}

export async function removeProfileDirSafe(profileDir: string): Promise<void> {
  if (!profileDir) return;
  try {
    await fs.promises.rm(profileDir, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 250,
    });
  } catch {
    // ignore locked file cleanup failures on OS exit
  }
}
