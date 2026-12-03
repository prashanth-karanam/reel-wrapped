import { useState } from 'react';
import {
  Check,
  Copy,
  MessageSquare,
  Moon,
  Music,
  RefreshCw,
  Sparkles,
  Users,
} from 'lucide-react';
import type { AiDossierAnalysis, FriendDossier } from '../types/reel';
import { formatHourLabel, formatNum } from '../lib/telemetry';
import { Avatar } from './Avatar';
import { isAndroidApp } from '../lib/androidBridge';
import { generateLocalAiRoast } from '../lib/aiRoast';

interface DossierViewProps {
  friends: FriendDossier[];
  selectedFriend: FriendDossier | null;
  onSelectFriend: (id: string) => void;
  onOpenGhostRadar: () => void;
  onOpenStoryCard: () => void;
  onSaveAiAnalysis?: (friendId: string, analysis: AiDossierAnalysis) => Promise<void> | void;
}

type AiStyle = 'roast' | 'diagnosis' | 'wholesome';

export function DossierView({
  friends,
  selectedFriend,
  onSelectFriend,
  onOpenGhostRadar,
  onOpenStoryCard,
  onSaveAiAnalysis,
}: DossierViewProps) {
  const [aiStyle, setAiStyle] = useState<AiStyle>('roast');
  const [isGeneratingAi, setIsGeneratingAi] = useState(false);
  const [copiedAi, setCopiedAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  if (!selectedFriend) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-600">
        Select or import a conversation to view its dossier.
      </div>
    );
  }

  const maxHourVal = Math.max(1, ...selectedFriend.hourlyHistogram);
  let peakHour = 0;
  selectedFriend.hourlyHistogram.forEach((v, idx) => {
    if (v > (selectedFriend.hourlyHistogram[peakHour] || 0)) {
      peakHour = idx;
    }
  });

  const handleGenerateAi = async (styleToUse: AiStyle = aiStyle) => {
    setIsGeneratingAi(true);
    setAiError(null);
    try {
      let analysisText = '';
      let source: 'gemini' | 'local' = 'local';

      if (isAndroidApp()) {
        analysisText = generateLocalAiRoast(selectedFriend, 'You', styleToUse);
      } else {
        const res = await fetch('/api/ai/roast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            friend: selectedFriend,
            style: styleToUse,
          }),
        });
        const data = await res.json();
        if (!res.ok || data.status !== 'ok') {
          throw new Error(data.message || 'Could not generate analysis');
        }
        analysisText = data.analysis;
        source = data.source === 'gemini' ? 'gemini' : 'local';
      }

      const analysis: AiDossierAnalysis = {
        text: analysisText,
        style: styleToUse,
        source,
        timestamp: Date.now(),
      };

      if (onSaveAiAnalysis) {
        await onSaveAiAnalysis(selectedFriend.id, analysis);
      } else {
        selectedFriend.aiAnalysis = analysis;
      }
    } catch (err: any) {
      setAiError(err?.message || 'Failed to generate AI analysis.');
    } finally {
      setIsGeneratingAi(false);
    }
  };

  const handleCopyAiText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAi(true);
      setTimeout(() => setCopiedAi(false), 2000);
    } catch {
      // ignore
    }
  };

  const currentAnalysis = selectedFriend.aiAnalysis;

  return (
    <div className="space-y-6">
      {/* Friend Selector Row */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {friends.map((f) => {
          const active = f.id === selectedFriend.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => onSelectFriend(f.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Avatar src={f.avatar} name={f.name} size="sm" />
              <span>{f.name}</span>
              <span className={`font-mono ${active ? 'text-slate-300' : 'text-slate-400'}`}>
                {formatNum(f.totalReels)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main Dossier Header */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-center gap-4 min-w-0">
          <Avatar src={selectedFriend.avatar} name={selectedFriend.name} size="lg" />
          <div className="min-w-0 space-y-1">
            <div className="text-xs text-slate-500">
              Rank #{selectedFriend.rank} · {selectedFriend.handle} · {selectedFriend.seenStatus}
            </div>
            <h2 className="text-2xl font-display font-extrabold text-slate-900 truncate">
              {selectedFriend.name}
            </h2>
            <p className="text-sm text-slate-600">
              {selectedFriend.primaryRole} — {selectedFriend.statusSubtitle}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenGhostRadar}
            className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <MessageSquare className="w-4 h-4 text-slate-600" />
            <span>Open Ghost Radar</span>
          </button>
          <button
            type="button"
            onClick={onOpenStoryCard}
            className="px-4 py-2.5 rounded-xl brand-gradient text-white text-xs font-semibold hover:opacity-95 cursor-pointer whitespace-nowrap"
          >
            Export 9:16 Card
          </button>
        </div>
      </section>

      {/* AI Roast & Brainrot Diagnosis Card */}
      <section className="bg-gradient-to-br from-slate-900 via-zinc-900 to-slate-950 border border-slate-800 text-white rounded-2xl p-6 space-y-4 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl brand-gradient flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-white" />
            </span>
            <div>
              <h3 className="text-base font-display font-bold text-white flex items-center gap-2">
                <span>AI Brainrot Diagnosis &amp; Roast</span>
                {currentAnalysis?.source === 'gemini' ? (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/30">
                    Gemini 2.5 Flash
                  </span>
                ) : (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 border border-slate-700">
                    On-Device Heuristics
                  </span>
                )}
              </h3>
              <p className="text-xs text-slate-400">
                Personalized friendship teardown powered by your DM telemetry.
              </p>
            </div>
          </div>

          {/* Style Selector Buttons */}
          <div className="flex items-center gap-1 p-1 bg-slate-800/80 rounded-xl self-start sm:self-auto">
            <button
              type="button"
              onClick={() => {
                setAiStyle('roast');
                handleGenerateAi('roast');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                aiStyle === 'roast' ? 'bg-rose-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
              }`}
            >
              🔥 Savage Roast
            </button>
            <button
              type="button"
              onClick={() => {
                setAiStyle('diagnosis');
                handleGenerateAi('diagnosis');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                aiStyle === 'diagnosis' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
              }`}
            >
              🧠 Diagnosis
            </button>
            <button
              type="button"
              onClick={() => {
                setAiStyle('wholesome');
                handleGenerateAi('wholesome');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                aiStyle === 'wholesome' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
              }`}
            >
              💖 Wholesome
            </button>
          </div>
        </div>

        {/* Content Box */}
        <div className="p-4 rounded-xl bg-black/40 border border-slate-800/80 space-y-3">
          {isGeneratingAi ? (
            <div className="py-6 flex items-center justify-center gap-3 text-sm text-slate-400">
              <RefreshCw className="w-4 h-4 animate-spin text-rose-500" />
              <span>Analyzing reel patterns &amp; drafting diagnosis...</span>
            </div>
          ) : currentAnalysis ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-100 leading-relaxed font-sans">
                &ldquo;{currentAnalysis.text}&rdquo;
              </p>
              <div className="flex items-center justify-between pt-1 border-t border-slate-800 text-xs">
                <span className="text-slate-400 font-mono text-[11px]">
                  Mode: {currentAnalysis.style.toUpperCase()} · Updated {new Date(currentAnalysis.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyAiText(currentAnalysis.text)}
                    className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    {copiedAi ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span className="text-[11px]">{copiedAi ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGenerateAi(aiStyle)}
                    className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span className="text-[11px]">Regenerate</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="py-4 text-center space-y-3">
              <p className="text-xs text-slate-400">
                Generate an AI-powered roast or psychological diagnosis analyzing your exchange habits with {selectedFriend.name}.
              </p>
              <button
                type="button"
                onClick={() => handleGenerateAi('roast')}
                className="px-4 py-2 rounded-xl brand-gradient text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer hover:opacity-95"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Generate Friendship Diagnosis</span>
              </button>
            </div>
          )}

          {aiError && (
            <div className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/60 p-2.5 rounded-lg">
              {aiError}
            </div>
          )}
        </div>
      </section>

      {/* Two-Column Analytics Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Ratio Donut & Reflex */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 space-y-6">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-display font-bold text-slate-900">Send Ratio &amp; Reflex</h3>
            <span className="text-xs font-mono text-slate-500">
              {formatNum(selectedFriend.messagesScanned)} msgs
            </span>
          </div>

          <div className="flex items-center gap-6">
            <div className="relative w-32 h-32 shrink-0">
              <svg viewBox="0 0 36 36" className="w-full h-full -rotate-90" aria-label="Reel send ratio chart">
                <circle
                  cx="18"
                  cy="18"
                  r="15.915"
                  fill="none"
                  stroke="#E2E8F0"
                  strokeWidth="3.5"
                />
                <circle
                  cx="18"
                  cy="18"
                  r="15.915"
                  fill="none"
                  stroke="#E11D48"
                  strokeWidth="3.5"
                  strokeDasharray={`${selectedFriend.friendRatio}, 100`}
                />
                <circle
                  cx="18"
                  cy="18"
                  r="15.915"
                  fill="none"
                  stroke="#4F46E5"
                  strokeWidth="3.5"
                  strokeDasharray={`${selectedFriend.youRatio}, 100`}
                  strokeDashoffset={`-${selectedFriend.friendRatio}`}
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-lg font-mono font-bold text-slate-900 tabular-nums">
                  {formatNum(selectedFriend.totalReels)}
                </span>
                <span className="text-[11px] text-slate-500">reels</span>
              </div>
            </div>

            <div className="space-y-3 flex-1 min-w-0">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600 flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-600 inline-block" />
                  <span>{selectedFriend.name.split(' ')[0]}</span>
                </span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {formatNum(selectedFriend.friendCount)} ({selectedFriend.friendRatio}%)
                </span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600 flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-indigo-600 inline-block" />
                  <span>You</span>
                </span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {formatNum(selectedFriend.youCount)} ({selectedFriend.youRatio}%)
                </span>
              </div>
              <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                <span>Median Reply Speed</span>
                <span className="font-mono font-semibold text-slate-800">
                  {selectedFriend.responseReflex || 'Not enough turns'}
                </span>
              </div>
            </div>
          </div>

          {/* Streak & Engagement Summary */}
          <div className="grid grid-cols-2 gap-4 pt-4 border-t border-slate-100">
            <div>
              <div className="text-xs text-slate-500">Active / Peak Streak</div>
              <div className="text-base font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
                {selectedFriend.activeStreak}d / {selectedFriend.bestStreak}d
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Post Likes / Comments</div>
              <div className="text-base font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
                {selectedFriend.totalReelLikes !== null
                  ? `${formatNum(selectedFriend.totalReelLikes)} likes`
                  : 'Not in DM export'}
              </div>
            </div>
          </div>
        </section>

        {/* Right: 24-Hour Transmission Histogram */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-display font-bold text-slate-900 flex items-center gap-2">
                <Moon className="w-4 h-4 text-indigo-600" />
                <span>24-Hour Transmission Histogram</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">{selectedFriend.nightDesc}</p>
            </div>
            <div className="text-right">
              <span className="text-xs text-slate-500 block">Peak Hour</span>
              <span className="text-sm font-mono font-bold text-slate-900">
                {formatHourLabel(peakHour)} · {selectedFriend.nightScore}% night
              </span>
            </div>
          </div>

          <div className="h-44 flex items-end gap-1.5 pt-4">
            {selectedFriend.hourlyHistogram.map((val, hour) => {
              const heightPct = Math.max(4, Math.round((val / maxHourVal) * 100));
              const isNight = hour >= 23 || hour <= 4;
              return (
                <div
                  key={hour}
                  title={`${formatHourLabel(hour)}: ${val} reels`}
                  className="flex-1 flex flex-col items-center justify-end h-full group"
                >
                  <div
                    className={`w-full rounded-t-sm transition-all ${
                      isNight ? 'bg-indigo-600 group-hover:bg-indigo-500' : 'bg-rose-500 group-hover:bg-rose-400'
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-[11px] font-mono text-slate-400 border-t border-slate-100 pt-2">
            <span>12 AM</span>
            <span>6 AM</span>
            <span>12 PM</span>
            <span>6 PM</span>
            <span>11 PM</span>
          </div>
        </section>
      </div>

      {/* Bottom Telemetry Breakdown */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Top Creators */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-display font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-500" />
            <span>Top Shared Creators</span>
          </h3>
          {selectedFriend.creators.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">No creator metadata recorded in this thread.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {selectedFriend.creators.map((c) => (
                <li key={c.handle} className="py-2 flex items-center justify-between text-sm">
                  <span className="font-mono font-medium text-slate-800 truncate">{c.handle}</span>
                  <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                    {c.count} reels
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Top Reactions */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-display font-bold text-slate-900">Top Reactions</h3>
          {selectedFriend.reactions.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">No emoji reactions recorded in this thread.</p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {selectedFriend.reactions.map((r) => (
                <div
                  key={r.emoji}
                  className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between"
                >
                  <span className="text-xl">{r.emoji}</span>
                  <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {formatNum(r.count)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Top Hashtags & Sounds */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div className="space-y-3">
            <h3 className="text-sm font-display font-bold text-slate-900">Top Hashtags</h3>
            {selectedFriend.hashtags.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">No hashtags present in captions.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {selectedFriend.hashtags.map((h) => (
                  <li key={h.tag} className="py-2 flex items-center justify-between text-sm">
                    <span className="font-mono font-medium text-rose-600 truncate">{h.tag}</span>
                    <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                      {h.count} ({h.pct})
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {selectedFriend.audioTracks && selectedFriend.audioTracks.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <h4 className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                <Music className="w-3.5 h-3.5 text-slate-500" />
                <span>Top Audio Tracks</span>
              </h4>
              <ul className="divide-y divide-slate-100">
                {selectedFriend.audioTracks.map((a) => (
                  <li key={`${a.title}-${a.artist}`} className="py-1.5 flex items-center justify-between text-xs">
                    <div className="min-w-0 pr-2">
                      <div className="font-medium text-slate-800 truncate">{a.title}</div>
                      <div className="text-[11px] text-slate-400 truncate">{a.artist}</div>
                    </div>
                    <span className="font-mono text-slate-500 shrink-0">{a.count}x</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
