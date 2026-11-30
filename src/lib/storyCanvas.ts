import type { FriendDossier, StoryTheme } from '../types/reel';
import { formatNum } from './telemetry';

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number = 3
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let currentLine = '';

  for (const word of words) {
    const testLine = currentLine ? `${currentLine} ${word}` : word;
    if (ctx.measureText(testLine).width > maxWidth) {
      if (currentLine) lines.push(currentLine);
      currentLine = word;
      if (lines.length === maxLines - 1) {
        break;
      }
    } else {
      currentLine = testLine;
    }
  }

  if (currentLine && lines.length < maxLines) {
    lines.push(currentLine);
  } else if (lines.length === maxLines) {
    lines[maxLines - 1] = `${lines[maxLines - 1]}...`;
  }

  return lines;
}

export async function renderStoryCardPng(friend: FriendDossier, theme: StoryTheme): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1920;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const topTag = friend.hashtags[0]?.tag || '—';
  const topEmojis = friend.reactions.map((r) => r.emoji).slice(0, 3).join(' ') || '—';
  const topCreator = friend.creators[0]?.handle || '—';

  if (theme === 'receipt') {
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 0, 1080, 1920);
    ctx.fillStyle = '#FAF8F5';
    ctx.beginPath();
    ctx.roundRect(72, 96, 936, 1728, 28);
    ctx.fill();

    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 4;
    ctx.setLineDash([14, 10]);
    ctx.strokeRect(108, 132, 864, 1656);
    ctx.setLineDash([]);

    ctx.fillStyle = '#0F172A';
    ctx.textAlign = 'center';
    ctx.font = '800 54px "JetBrains Mono", monospace';
    ctx.fillText('DOPAMINE RECEIPT', 540, 240);
    ctx.font = '600 28px "JetBrains Mono", monospace';
    ctx.fillStyle = '#475569';
    ctx.fillText(`${friend.name.toUpperCase()} (${friend.handle})`, 540, 295);
    ctx.fillText('LOCAL DM ARCHIVE · VERIFIED COUNTS', 540, 340);

    const drawDash = (y: number) => {
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 3;
      ctx.setLineDash([12, 10]);
      ctx.beginPath();
      ctx.moveTo(148, y);
      ctx.lineTo(932, y);
      ctx.stroke();
      ctx.setLineDash([]);
    };

    drawDash(385);

    const rows: Array<[string, string]> = [
      ['THEM SENT', `${formatNum(friend.friendCount)} (${friend.friendRatio}%)`],
      ['YOU SENT', `${formatNum(friend.youCount)} (${friend.youRatio}%)`],
      ['PEAK STREAK', `${friend.bestStreak} DAYS`],
      ['NIGHT SCORE', `${friend.nightScore}%`],
      ['TOP CREATOR', topCreator],
      ['TOP TOPIC', topTag],
      ['REACTIONS', topEmojis],
    ];

    ctx.font = '700 32px "JetBrains Mono", monospace';
    rows.forEach(([label, val], i) => {
      const y = 460 + i * 98;
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'left';
      ctx.fillText(label, 152, y);
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'right';
      ctx.fillText(val, 928, y);
    });

    drawDash(1160);

    ctx.font = '800 46px "JetBrains Mono", monospace';
    ctx.fillStyle = '#0F172A';
    ctx.textAlign = 'left';
    ctx.fillText('TOTAL REELS', 152, 1240);
    ctx.textAlign = 'right';
    ctx.fillText(formatNum(friend.totalReels), 928, 1240);
    drawDash(1290);

    if (friend.aiAnalysis?.text) {
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'left';
      ctx.font = '700 24px "JetBrains Mono", monospace';
      ctx.fillText('DIAGNOSIS NOTE:', 152, 1345);

      ctx.fillStyle = '#0F172A';
      ctx.font = '500 24px "JetBrains Mono", monospace';
      const lines = wrapCanvasText(ctx, friend.aiAnalysis.text, 770, 3);
      lines.forEach((l, lIdx) => {
        ctx.fillText(l, 152, 1385 + lIdx * 34);
      });
      drawDash(1500);
    }

    ctx.textAlign = 'center';
    ctx.font = '700 44px "JetBrains Mono", monospace';
    ctx.fillStyle = '#0F172A';
    ctx.fillText('||| || |||| ||| || |||| |||', 540, 1620);
    ctx.font = '600 26px "JetBrains Mono", monospace';
    ctx.fillStyle = '#64748B';
    ctx.fillText('Reel Wrapped · Local Export', 540, 1695);
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png', 1));
  }

  if (theme === 'facts') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, 1080, 1920);
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 14;
    ctx.strokeRect(72, 96, 936, 1728);

    ctx.fillStyle = '#0F172A';
    ctx.textAlign = 'left';
    ctx.font = '800 84px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('Brainrot Facts', 120, 220);

    ctx.font = '600 34px "DM Sans", sans-serif';
    ctx.fillStyle = '#475569';
    ctx.fillText(`${friend.name} (${friend.handle})`, 120, 280);

    ctx.fillStyle = '#0F172A';
    ctx.fillRect(120, 318, 840, 22);
    ctx.font = '700 32px "DM Sans", sans-serif';
    ctx.fillText('Amount Per Friendship', 120, 395);
    ctx.font = '800 88px "JetBrains Mono", monospace';
    ctx.fillText(`${formatNum(friend.totalReels)} Reels`, 120, 495);
    ctx.fillRect(120, 530, 840, 14);

    const facts: Array<[string, string]> = [
      ['Their Share', `${friend.friendRatio}% (${formatNum(friend.friendCount)})`],
      ['Your Share', `${friend.youRatio}% (${formatNum(friend.youCount)})`],
      ['Active / Peak Streak', `${friend.streak}d / ${friend.bestStreak}d`],
      ['Late-Night Ratio (11p–4a)', `${friend.nightScore}%`],
      ['Median Reply Speed', friend.responseReflex || '—'],
      ['Top Creator', topCreator],
      ['Top Hashtag', topTag],
    ];

    facts.forEach(([k, v], idx) => {
      const y = 625 + idx * 110;
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'left';
      ctx.font = '700 32px "DM Sans", sans-serif';
      ctx.fillText(k, 120, y);
      ctx.textAlign = 'right';
      ctx.font = '700 32px "JetBrains Mono", monospace';
      ctx.fillText(v, 960, y);
      ctx.fillStyle = '#CBD5E1';
      ctx.fillRect(120, y + 28, 840, 3);
    });

    if (friend.aiAnalysis?.text) {
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(120, 1400, 840, 6);
      ctx.textAlign = 'left';
      ctx.font = '700 26px "DM Sans", sans-serif';
      ctx.fillText('DIAGNOSIS:', 120, 1445);
      ctx.font = '500 26px "DM Sans", sans-serif';
      ctx.fillStyle = '#334155';
      const lines = wrapCanvasText(ctx, friend.aiAnalysis.text, 840, 2);
      lines.forEach((l, lIdx) => {
        ctx.fillText(l, 120, 1485 + lIdx * 34);
      });
    }

    ctx.fillStyle = '#0F172A';
    ctx.fillRect(120, 1570, 840, 12);
    ctx.textAlign = 'left';
    ctx.font = '600 26px "DM Sans", sans-serif';
    ctx.fillStyle = '#475569';
    ctx.fillText('Computed locally from DM history · Zero cloud upload', 120, 1640);
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png', 1));
  }

  // Gradient card themes: sunset, midnight, cyber, gold
  const grad = ctx.createLinearGradient(0, 0, 1080, 1920);
  if (theme === 'midnight') {
    grad.addColorStop(0, '#09090B');
    grad.addColorStop(0.5, '#18181B');
    grad.addColorStop(1, '#27272A');
  } else if (theme === 'cyber') {
    grad.addColorStop(0, '#0F172A');
    grad.addColorStop(0.55, '#1E1B4B');
    grad.addColorStop(1, '#0F766E');
  } else if (theme === 'gold') {
    grad.addColorStop(0, '#1C1917');
    grad.addColorStop(0.55, '#451A03');
    grad.addColorStop(1, '#B45309');
  } else {
    grad.addColorStop(0, '#831843');
    grad.addColorStop(0.5, '#E11D48');
    grad.addColorStop(1, '#EA580C');
  }

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1920);

  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.font = '700 32px "JetBrains Mono", monospace';
  ctx.fillText('REEL WRAPPED · LOCAL ARCHIVE', 540, 185);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 74px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`${friend.name} & You`, 540, 325);

  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.font = '600 34px "JetBrains Mono", monospace';
  ctx.fillText(`${friend.handle} · ${friend.primaryRole}`, 540, 395);

  // Main KPI panel
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath();
  ctx.roundRect(100, 475, 880, 400, 36);
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = '700 28px "DM Sans", sans-serif';
  ctx.fillText('TOTAL REELS EXCHANGED', 540, 555);

  ctx.fillStyle = '#FDE047';
  ctx.font = '800 130px "JetBrains Mono", monospace';
  ctx.fillText(formatNum(friend.totalReels), 540, 700);

  // Ratio bar
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath();
  ctx.roundRect(170, 755, 740, 26, 13);
  ctx.fill();

  const splitW = Math.max(26, Math.round((740 * friend.friendRatio) / 100));
  ctx.fillStyle = '#FDE047';
  ctx.beginPath();
  ctx.roundRect(170, 755, splitW, 26, 13);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 28px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`Them: ${friend.friendRatio}%`, 170, 830);
  ctx.textAlign = 'right';
  ctx.fillText(`You: ${friend.youRatio}%`, 910, 830);

  // 2x2 metric grid
  const boxes: Array<[string, string]> = [
    ['PEAK STREAK', `${friend.bestStreak} Days`],
    ['NIGHT SCORE', `${friend.nightScore}%`],
    ['TOP CREATOR', topCreator],
    ['TOP REACTIONS', topEmojis],
  ];

  boxes.forEach(([label, val], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 100 + col * 455;
    const y = 925 + row * 230;

    ctx.fillStyle = 'rgba(0,0,0,0.24)';
    ctx.beginPath();
    ctx.roundRect(x, y, 425, 200, 28);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = '700 24px "DM Sans", sans-serif';
    ctx.fillText(label, x + 36, y + 62);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 42px "JetBrains Mono", monospace';
    ctx.fillText(val, x + 36, y + 138);
  });

  // Optional AI Diagnosis Card Banner
  if (friend.aiAnalysis?.text) {
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.roundRect(100, 1420, 880, 210, 26);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#FDE047';
    ctx.font = '700 22px "JetBrains Mono", monospace';
    ctx.fillText(`AI BRAINROT DIAGNOSIS (${friend.aiAnalysis.style.toUpperCase()})`, 136, 1468);

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = '500 26px "DM Sans", sans-serif';
    const lines = wrapCanvasText(ctx, `“${friend.aiAnalysis.text}”`, 808, 3);
    lines.forEach((l, lIdx) => {
      ctx.fillText(l, 136, 1515 + lIdx * 38);
    });
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255,255,255,0.68)';
  ctx.font = '600 28px "JetBrains Mono", monospace';
  ctx.fillText('100% On-Device DM Telemetry · Reel Wrapped', 540, 1750);

  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png', 1));
}
