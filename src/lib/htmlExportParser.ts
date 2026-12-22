/**
 * Parser for the HTML format of Instagram's "Download your information" export
 * (message_1.html files under your_instagram_activity/messages/inbox/<chat>/).
 *
 * Newer Instagram exports ship HTML by default. This converts one chat HTML
 * file into the same thread shape the JSON parser already understands, so the
 * analytics, dedupe and merge code stay in one place.
 */

export interface HtmlExportReaction {
  reaction: string;
  actor?: string;
}

export interface HtmlExportMessage {
  sender_name: string;
  timestamp_ms: number;
  content?: string;
  share?: {
    link?: string;
    share_text?: string;
    original_content_owner?: string;
  };
  reactions?: HtmlExportReaction[];
  /** Marks messages that came from the HTML chat page (minute-only timestamps). */
  fromHtml?: boolean;
}

export interface HtmlExportThread {
  title: string;
  thread_path: string;
  participants: Array<{ name: string }>;
  messages: HtmlExportMessage[];
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

export function decodeHtmlEntities(input: string): string {
  return String(input || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function htmlToText(fragment: string): string {
  return decodeHtmlEntities(
    String(fragment || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/**
 * Reads Instagram's HTML timestamp labels. It accepts both old and new shapes:
 * "Dec 08, 2026 5:11 am" and "Sep 8, 2016, 4:36 PM". It also strips hidden
 * direction marks and extra commas so timestamps never fall back to import time.
 */
export function parseHtmlExportDate(label: string): number {
  const cleaned = htmlToText(label)
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/,/g, ' ')
    .replace(/\bat\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const m = cleaned.match(
    /([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2})\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i
  );
  if (!m) return 0;
  const month = MONTHS[m[1].toLowerCase()];
  if (month === undefined) return 0;
  const day = Number(m[2]);
  const year = Number(m[3]);
  let hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] || 0);
  const meridian = (m[7] || '').toLowerCase();
  if (meridian === 'pm' && hour < 12) hour += 12;
  if (meridian === 'am' && hour === 12) hour = 0;
  return Date.UTC(year, month, day, hour, minute, second);
}

function parseAnchorHref(segment: string): string {
  const m = segment.match(/<a\b[^>]*href=["']([^"']+)["']/i);
  return m ? decodeHtmlEntities(m[1]) : '';
}

function isReelLink(url: string): boolean {
  return /instagram\.com\/(?:reel|reels|p)\//i.test(url);
}

/** One leading emoji cluster (handles ZWJ sequences, skin tones and keycaps). */
const EMOJI_CLUSTER_RE =
  /^(?:\p{Regional_Indicator}{2}|[\d#*]\uFE0F?\u20E3|(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})(?:\p{Emoji_Modifier}|\uFE0F)?(?:\u200D(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})(?:\p{Emoji_Modifier}|\uFE0F)?)*)/u;

/** Keeps a single plain heart and the emoji-with-variation-selector heart in one bucket. */
export function normalizeEmoji(input: string): string {
  const e = String(input || '').trim();
  if (!e) return '';
  return e === '\u2764' ? '\u2764\uFE0F' : e;
}

/**
 * HTML reaction rows look like `<li><span>💯✨ shashi ✨</span></li>`: the
 * reaction emoji, then the display name of the person who reacted.
 */
export function splitLeadingEmoji(text: string): { emoji: string; rest: string } {
  const value = String(text || '').trim();
  const m = value.match(EMOJI_CLUSTER_RE);
  if (!m) return { emoji: '', rest: value };
  return { emoji: normalizeEmoji(m[0]), rest: value.slice(m[0].length).trim() };
}

/**
 * Parses one chat HTML file into a thread object. Returns null when the file
 * has no message blocks.
 */
export function parseInstagramHtmlExport(html: string, fileName: string): HtmlExportThread | null {
  const source = String(html || '');
  if (!source) return null;

  const titleMatch = source.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? htmlToText(titleMatch[1]) : '';

  // Each message lives in a <div class="pam ..."> block.
  const starts: number[] = [];
  const marker = /<div class="pam\b/g;
  let m: RegExpExecArray | null;
  while ((m = marker.exec(source))) starts.push(m.index);
  if (starts.length === 0) return null;

  const messages: HtmlExportMessage[] = [];
  const senders: string[] = [];

  for (let i = 0; i < starts.length; i++) {
    const block = source.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : source.length);
    if (!/<h2\b/i.test(block)) continue;
    const senderMatch = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const sender = senderMatch ? htmlToText(senderMatch[1]) : '';
    if (!sender) continue;

    const timeMatch = block.match(/<div[^>]*class="[^"]*_a6-o[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const timestampMs = timeMatch ? parseHtmlExportDate(timeMatch[1]) : 0;

    // Message body sits between the _a6-p wrapper and the timestamp div.
    const bodyStart = block.search(/<div[^>]*class="[^"]*_a6-p[^"]*"[^>]*>/i);
    const timeStart = block.search(/<div[^>]*class="[^"]*_a6-o[^"]*"[^>]*>/i);
    let body =
      bodyStart >= 0
        ? block.slice(bodyStart, timeStart > bodyStart ? timeStart : block.length)
        : '';
    body = body.replace(/^<div[^>]*class="[^"]*_a6-p[^"]*"[^>]*>/i, '');

    // Reaction summaries on a message: <ul class="_a6-q"><li><span>❤Name</span></li></ul>.
    // Read them, then strip them so they are not mixed into the message text.
    const reactions: HtmlExportReaction[] = [];
    const reactionListRe = /<ul[^>]*class="[^"]*_a6-q[^"]*"[^>]*>([\s\S]*?)<\/ul>/gi;
    let listMatch: RegExpExecArray | null;
    while ((listMatch = reactionListRe.exec(body))) {
      const spanRe = /<li[^>]*>(?:\s*<span[^>]*>)?([\s\S]*?)(?:<\/span>)?\s*<\/li>/gi;
      let spanMatch: RegExpExecArray | null;
      while ((spanMatch = spanRe.exec(listMatch[1]))) {
        const raw = htmlToText(spanMatch[1]);
        const { emoji, rest } = splitLeadingEmoji(raw);
        if (emoji) reactions.push({ reaction: emoji, actor: rest || undefined });
      }
    }
    if (reactions.length > 0 || /<ul[^>]*class="[^"]*_a6-q[^"]*"/i.test(body)) {
      body = body.replace(/<ul[^>]*class="[^"]*_a6-q[^"]*"[^>]*>[\s\S]*?<\/ul>/gi, '');
    }

    const href = parseAnchorHref(body);
    const hasAttachment = /sent an attachment/i.test(body) || isReelLink(href);

    // Split the body on closing divs and read the visible text pieces.
    const pieces = body
      .replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, '</div>')
      .split(/<\/div>/i)
      .map((chunk) => htmlToText(chunk))
      .filter((text) => text.length > 0)
      .filter((text) => !/(?:^|\s)sent an attachment\.?$/i.test(text))
      .filter((text) => !/^https?:\/\//i.test(text));

    const msg: HtmlExportMessage = {
      sender_name: sender,
      timestamp_ms: timestampMs,
      fromHtml: true,
    };

    if (hasAttachment && href) {
      // Attachment layout: caption, creator handle, link. Keep the first two.
      const caption = pieces[0] && !pieces[0].includes(href) ? pieces[0] : '';
      const creator = pieces[1] && !pieces[1].includes(href) ? pieces[1] : '';
      msg.share = {
        link: href,
        share_text: caption || undefined,
        original_content_owner: creator || undefined,
      };
    } else if (hasAttachment) {
      msg.content = pieces.join('\n') || 'Shared attachment';
    } else {
      const text = pieces.join('\n');
      if (text) msg.content = text;
    }

    if (reactions.length > 0) msg.reactions = reactions;
    if (!msg.share && !msg.content && reactions.length === 0) continue;
    messages.push(msg);
    if (!senders.includes(sender)) senders.push(sender);
  }

  if (messages.length === 0) return null;

  // HTML shows display names, not usernames. The viewer is the name that keeps
  // showing up across threads, so the shared parser infers it by frequency.
  const participants: Array<{ name: string }> = senders.map((name) => ({ name }));

  return {
    title,
    thread_path: fileName,
    participants,
    messages,
  };
}
