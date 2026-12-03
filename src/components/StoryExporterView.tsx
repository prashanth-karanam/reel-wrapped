import { useState } from 'react';
import { Check, Copy, Download, Image as ImageIcon, Sparkles } from 'lucide-react';
import type { FriendDossier, StoryTheme } from '../types/reel';
import { formatNum } from '../lib/telemetry';
import { renderStoryCardPng } from '../lib/storyCanvas';
import { Avatar } from './Avatar';
import { androidSavePngDataUrl, isAndroidApp } from '../lib/androidBridge';

interface StoryExporterViewProps {
  friends: FriendDossier[];
  selectedFriend: FriendDossier | null;
  onSelectFriend: (id: string) => void;
}

const THEMES: Array<{ id: StoryTheme; label: string; previewClass: string }> = [
  { id: 'sunset', label: 'Sunset', previewClass: 'bg-gradient-to-br from-pink-900 via-rose-600 to-orange-600 text-white' },
  { id: 'midnight', label: 'Midnight', previewClass: 'bg-gradient-to-br from-zinc-950 via-zinc-900 to-zinc-800 text-white' },
  { id: 'cyber', label: 'Deep Teal', previewClass: 'bg-gradient-to-br from-slate-900 via-indigo-950 to-teal-800 text-white' },
  { id: 'gold', label: 'Amber Gold', previewClass: 'bg-gradient-to-br from-stone-900 via-amber-950 to-amber-700 text-white' },
  { id: 'receipt', label: 'Receipt', previewClass: 'bg-[#FAF8F5] text-slate-900 border-2 border-dashed border-slate-400 font-mono' },
  { id: 'facts', label: 'Nutrition Facts', previewClass: 'bg-white text-slate-900 border-4 border-slate-900' },
];

export function StoryExporterView({
  friends,
  selectedFriend,
  onSelectFriend,
}: StoryExporterViewProps) {
  const [theme, setTheme] = useState<StoryTheme>('sunset');
  const [isExporting, setIsExporting] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [copiedImage, setCopiedImage] = useState(false);

  if (!selectedFriend) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-600">
        Select or import a conversation to generate a 9:16 Story card.
      </div>
    );
  }

  const activeTheme = THEMES.find((t) => t.id === theme) || THEMES[0];
  const topCreator = selectedFriend.creators[0]?.handle || '—';
  const topTag = selectedFriend.hashtags[0]?.tag || '—';
  const topReactions = selectedFriend.reactions.map((r) => r.emoji).slice(0, 3).join(' ') || '—';

  const handleDownloadPng = async () => {
    setIsExporting(true);
    try {
      const blob = await renderStoryCardPng(selectedFriend, theme);
      if (!blob) return;
      const filename = `reel-wrapped-${selectedFriend.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${theme}.png`;

      if (isAndroidApp()) {
        const dataUrl = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(String(reader.result || ''));
          reader.readAsDataURL(blob);
        });
        if (dataUrl && androidSavePngDataUrl(dataUrl, filename)) {
          return;
        }
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyImage = async () => {
    setIsExporting(true);
    try {
      const blob = await renderStoryCardPng(selectedFriend, theme);
      if (!blob) return;
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': blob }),
        ]);
        setCopiedImage(true);
        setTimeout(() => setCopiedImage(false), 2000);
      } else {
        await handleCopySummary();
      }
    } catch {
      await handleCopySummary();
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopySummary = async () => {
    const summary = [
      `Reel Wrapped · ${selectedFriend.name} (${selectedFriend.handle})`,
      `Total Reels: ${formatNum(selectedFriend.totalReels)} (Them ${selectedFriend.friendRatio}% / You ${selectedFriend.youRatio}%)`,
      `Peak Streak: ${selectedFriend.bestStreak} days · Night Score: ${selectedFriend.nightScore}%`,
      `Top Creator: ${topCreator}`,
      selectedFriend.aiAnalysis ? `AI Diagnosis: "${selectedFriend.aiAnalysis.text}"` : '',
    ].filter(Boolean).join('\n');

    try {
      await navigator.clipboard.writeText(summary);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
      {/* Left Controls */}
      <section className="lg:col-span-6 bg-white border border-slate-200 rounded-2xl p-6 space-y-6">
        <div className="space-y-1">
          <h2 className="text-lg font-display font-bold text-slate-900">1080×1920 Story Card Exporter</h2>
          <p className="text-sm text-slate-500">
            Export a high-resolution 9:16 PNG rendered directly via HTML5 Canvas, formatted for Instagram Stories.
          </p>
        </div>

        <div className="space-y-2">
          <label htmlFor="story-friend-select" className="block text-xs font-semibold text-slate-700">
            Conversation
          </label>
          <select
            id="story-friend-select"
            value={selectedFriend.id}
            onChange={(e) => onSelectFriend(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500/25 cursor-pointer"
          >
            {friends.map((f) => (
              <option key={f.id} value={f.id}>
                #{f.rank} · {f.name} ({formatNum(f.totalReels)} reels)
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-semibold text-slate-700">Card Theme</span>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {THEMES.map((t) => {
              const active = theme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTheme(t.id)}
                  className={`px-3 py-2.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                    active
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>

        {selectedFriend.aiAnalysis && (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
            <div className="font-semibold text-slate-800 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-rose-500" />
              <span>Includes AI Brainrot Diagnosis on Card</span>
            </div>
            <p className="text-slate-600 line-clamp-2">
              &ldquo;{selectedFriend.aiAnalysis.text}&rdquo;
            </p>
          </div>
        )}

        <div className="pt-3 border-t border-slate-200 flex flex-col gap-3">
          <button
            type="button"
            disabled={isExporting}
            onClick={handleDownloadPng}
            className="w-full py-3 px-4 rounded-xl brand-gradient text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:opacity-95 cursor-pointer disabled:opacity-60 shadow-xs"
          >
            <Download className="w-4 h-4" />
            <span>{isExporting ? 'Rendering 1080×1920 PNG...' : 'Download 1080×1920 Story PNG'}</span>
          </button>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={isExporting}
              onClick={handleCopyImage}
              className="py-2.5 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {copiedImage ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <ImageIcon className="w-3.5 h-3.5 text-slate-600" />}
              <span>{copiedImage ? 'Card Copied!' : 'Copy PNG Image'}</span>
            </button>

            <button
              type="button"
              onClick={handleCopySummary}
              className="py-2.5 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {copiedText ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-600" />}
              <span>{copiedText ? 'Summary Copied!' : 'Copy Text Summary'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Right Live 9:16 Card Preview */}
      <div className="lg:col-span-6 flex justify-center">
        <div
          className={`w-full max-w-[340px] aspect-[9/16] rounded-3xl p-6 flex flex-col justify-between shadow-xl ${activeTheme.previewClass}`}
        >
          {theme === 'receipt' ? (
            <>
              <div className="text-center space-y-1 pt-2 border-b-2 border-dashed border-slate-300 pb-3">
                <div className="text-base font-extrabold tracking-tight">DOPAMINE RECEIPT</div>
                <div className="text-[11px] text-slate-500">
                  {selectedFriend.name.toUpperCase()} ({selectedFriend.handle})
                </div>
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-600">THEM SENT</span>
                  <span className="font-bold">{formatNum(selectedFriend.friendCount)} ({selectedFriend.friendRatio}%)</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">YOU SENT</span>
                  <span className="font-bold">{formatNum(selectedFriend.youCount)} ({selectedFriend.youRatio}%)</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">PEAK STREAK</span>
                  <span className="font-bold">{selectedFriend.bestStreak} DAYS</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">NIGHT SCORE</span>
                  <span className="font-bold">{selectedFriend.nightScore}%</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">TOP CREATOR</span>
                  <span className="font-bold truncate max-w-[140px]">{topCreator}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">REACTIONS</span>
                  <span className="font-bold">{topReactions}</span>
                </div>
              </div>

              {selectedFriend.aiAnalysis && (
                <div className="border-t border-dashed border-slate-300 pt-2 text-[11px] text-slate-600 line-clamp-2 italic">
                  &ldquo;{selectedFriend.aiAnalysis.text}&rdquo;
                </div>
              )}

              <div className="border-t-2 border-dashed border-slate-300 pt-3 space-y-1.5 text-center">
                <div className="flex justify-between text-sm font-extrabold">
                  <span>TOTAL REELS</span>
                  <span>{formatNum(selectedFriend.totalReels)}</span>
                </div>
                <div className="text-xs tracking-widest text-slate-700 pt-1">||| || |||| ||| ||</div>
                <div className="text-[10px] text-slate-500">Reel Wrapped · Local Archive</div>
              </div>
            </>
          ) : theme === 'facts' ? (
            <>
              <div className="space-y-1 border-b-8 border-slate-900 pb-2">
                <div className="text-2xl font-display font-extrabold tracking-tight">Brainrot Facts</div>
                <div className="text-xs text-slate-600">{selectedFriend.name} ({selectedFriend.handle})</div>
              </div>
              <div className="border-b-4 border-slate-900 pb-2">
                <div className="text-[11px] font-bold text-slate-600">Amount Per Friendship</div>
                <div className="text-3xl font-mono font-extrabold">
                  {formatNum(selectedFriend.totalReels)} Reels
                </div>
              </div>
              <div className="space-y-1.5 text-xs divide-y divide-slate-200">
                <div className="flex justify-between pt-1">
                  <span className="font-semibold">Their Share</span>
                  <span className="font-mono font-bold">{selectedFriend.friendRatio}%</span>
                </div>
                <div className="flex justify-between pt-1">
                  <span className="font-semibold">Your Share</span>
                  <span className="font-mono font-bold">{selectedFriend.youRatio}%</span>
                </div>
                <div className="flex justify-between pt-1">
                  <span className="font-semibold">Peak Streak</span>
                  <span className="font-mono font-bold">{selectedFriend.bestStreak}d</span>
                </div>
                <div className="flex justify-between pt-1">
                  <span className="font-semibold">Night Ratio</span>
                  <span className="font-mono font-bold">{selectedFriend.nightScore}%</span>
                </div>
                <div className="flex justify-between pt-1">
                  <span className="font-semibold">Top Creator</span>
                  <span className="font-mono font-bold truncate max-w-[140px]">{topCreator}</span>
                </div>
                <div className="flex justify-between pt-1">
                  <span className="font-semibold">Top Topic</span>
                  <span className="font-mono font-bold">{topTag}</span>
                </div>
              </div>

              {selectedFriend.aiAnalysis && (
                <div className="border-t-2 border-slate-900 pt-1.5 text-[11px] text-slate-700 line-clamp-2">
                  <span className="font-bold">Rx:</span> {selectedFriend.aiAnalysis.text}
                </div>
              )}

              <div className="border-t-4 border-slate-900 pt-1.5 text-[10px] text-slate-500">
                Local-first DM archive telemetry
              </div>
            </>
          ) : (
            <>
              <div className="text-center space-y-2 pt-1">
                <div className="text-[11px] font-mono tracking-wider opacity-75">
                  REEL WRAPPED · LOCAL ARCHIVE
                </div>
                <div className="flex justify-center">
                  <Avatar src={selectedFriend.avatar} name={selectedFriend.name} size="lg" />
                </div>
                <div>
                  <h3 className="text-xl font-display font-extrabold leading-tight">
                    {selectedFriend.name} &amp; You
                  </h3>
                  <p className="text-xs font-mono opacity-80 mt-0.5">{selectedFriend.primaryRole}</p>
                </div>
              </div>

              <div className="bg-black/25 rounded-2xl p-3.5 space-y-2 text-center">
                <div className="text-[11px] opacity-75">Total Reels Exchanged</div>
                <div className="text-3xl font-mono font-extrabold text-amber-300 tabular-nums">
                  {formatNum(selectedFriend.totalReels)}
                </div>
                <div className="h-2 bg-white/20 rounded-full overflow-hidden flex">
                  <div className="bg-amber-300 h-full" style={{ width: `${selectedFriend.friendRatio}%` }} />
                  <div className="bg-indigo-400 h-full" style={{ width: `${selectedFriend.youRatio}%` }} />
                </div>
                <div className="flex justify-between text-[11px] font-mono opacity-90">
                  <span>Them {selectedFriend.friendRatio}%</span>
                  <span>You {selectedFriend.youRatio}%</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-left">
                <div className="bg-black/20 rounded-xl p-2.5">
                  <div className="text-[10px] opacity-70">Peak Streak</div>
                  <div className="text-xs font-mono font-bold mt-0.5">{selectedFriend.bestStreak} days</div>
                </div>
                <div className="bg-black/20 rounded-xl p-2.5">
                  <div className="text-[10px] opacity-70">Night Owl</div>
                  <div className="text-xs font-mono font-bold mt-0.5">{selectedFriend.nightScore}%</div>
                </div>
                <div className="bg-black/20 rounded-xl p-2.5">
                  <div className="text-[10px] opacity-70">Top Creator</div>
                  <div className="text-xs font-mono font-bold mt-0.5 truncate">{topCreator}</div>
                </div>
                <div className="bg-black/20 rounded-xl p-2.5">
                  <div className="text-[10px] opacity-70">Reactions</div>
                  <div className="text-xs font-bold mt-0.5">{topReactions}</div>
                </div>
              </div>

              {selectedFriend.aiAnalysis && (
                <div className="bg-black/30 rounded-xl p-2.5 text-[11px] text-amber-200 line-clamp-2 leading-relaxed">
                  &ldquo;{selectedFriend.aiAnalysis.text}&rdquo;
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
