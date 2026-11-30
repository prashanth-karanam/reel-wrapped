import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { FriendDossier, GlobalStats } from '../types/reel';
import { formatNum } from '../lib/telemetry';
import { Avatar } from './Avatar';

interface WrappedStoryModalProps {
  isOpen: boolean;
  friends: FriendDossier[];
  globalStats: GlobalStats;
  onClose: () => void;
  onGoToExporter: () => void;
}

export function WrappedStoryModal({
  isOpen,
  friends,
  globalStats,
  onClose,
  onGoToExporter,
}: WrappedStoryModalProps) {
  const [slide, setSlide] = useState(0);
  const [guessId, setGuessId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSlide(0);
    setGuessId(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') setSlide((s) => Math.min(4, s + 1));
      if (e.key === 'ArrowLeft') setSlide((s) => Math.max(0, s - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen || friends.length === 0) return null;

  const topFriend = friends[0];
  const nightOwlWinner = [...friends].sort((a, b) => b.nightScore - a.nightScore)[0];
  const nightOwlChoices = friends.slice(0, 3);
  const internCandidate =
    [...friends].sort(
      (a, b) => Math.abs(b.friendCount - b.youCount) - Math.abs(a.friendCount - a.youCount)
    )[0] || topFriend;
  const isThemIntern = internCandidate.friendCount >= internCandidate.youCount;
  const internVolume = isThemIntern ? internCandidate.friendCount : internCandidate.youCount;
  const internHours = Math.max(1, Math.round((internVolume * 40) / 3600));
  const totalHours = Math.max(1, Math.round((globalStats.totalReels * 40) / 3600));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="5-Slide Interactive Wrapped Story"
      className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[400px] aspect-[9/15] bg-slate-900 border border-slate-800 rounded-3xl p-6 text-white flex flex-col justify-between shadow-2xl">
        {/* Progress Bars + Close */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5">
            {[0, 1, 2, 3, 4].map((idx) => (
              <div key={idx} className="h-1 flex-1 rounded-full bg-white/20 overflow-hidden">
                <div
                  className={`h-full transition-all ${idx <= slide ? 'bg-rose-500 w-full' : 'w-0'}`}
                />
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-mono">Slide {slide + 1} of 5</span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close wrapped story"
              className="p-1.5 rounded-lg bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Slide Content */}
        <div className="my-auto py-4 space-y-4">
          {slide === 0 && (
            <div className="text-center space-y-4">
              <p className="text-xs font-mono text-rose-400 uppercase tracking-wider">
                Your DM Telemetry
              </p>
              <div className="text-5xl font-mono font-extrabold tabular-nums">
                {formatNum(globalStats.totalReels)}
              </div>
              <p className="text-sm text-slate-300">
                Reels exchanged across {globalStats.totalThreads} threads (~{totalHours} hours of watch time)
              </p>
              <div className="grid grid-cols-2 gap-3 pt-2 text-left">
                <div className="p-3 rounded-xl bg-slate-800/80">
                  <div className="text-xs text-slate-400">Peak Hour</div>
                  <div className="text-sm font-mono font-bold mt-0.5">{globalStats.peakHourLabel}</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-800/80">
                  <div className="text-xs text-slate-400">Top Hashtag</div>
                  <div className="text-sm font-mono font-bold text-rose-400 mt-0.5">
                    {globalStats.topHashtag || '—'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {slide === 1 && (
            <div className="space-y-4">
              <p className="text-xs font-mono text-rose-400 uppercase tracking-wider">
                Quick Guess
              </p>
              <h3 className="text-xl font-display font-bold leading-snug">
                Who has the highest late-night share rate (11 PM – 4 AM)?
              </h3>
              <div className="space-y-2">
                {nightOwlChoices.map((c) => {
                  const chosen = guessId === c.id;
                  const isCorrect = c.id === nightOwlWinner.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setGuessId(c.id)}
                      className={`w-full p-3 rounded-xl border text-left flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                        chosen
                          ? isCorrect
                            ? 'bg-emerald-950/60 border-emerald-500'
                            : 'bg-rose-950/60 border-rose-500'
                          : 'bg-slate-800/70 border-slate-700 hover:bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar src={c.avatar} name={c.name} size="sm" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate">{c.name}</div>
                          <div className="text-xs text-slate-400 font-mono">{c.handle}</div>
                        </div>
                      </div>
                      {guessId && (
                        <span className="text-xs font-mono font-bold shrink-0">
                          {c.nightScore}%
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {guessId && (
                <p className="text-xs text-slate-300">
                  {guessId === nightOwlWinner.id
                    ? `Spot on — ${nightOwlWinner.name} leads at ${nightOwlWinner.nightScore}%.`
                    : `${nightOwlWinner.name} leads with ${nightOwlWinner.nightScore}% late-night reels.`}
                </p>
              )}
            </div>
          )}

          {slide === 2 && (
            <div className="text-center space-y-3">
              <p className="text-xs font-mono text-amber-300 uppercase tracking-wider">
                Most One-Sided Thread
              </p>
              <div className="flex justify-center">
                <Avatar src={internCandidate.avatar} name={internCandidate.name} size="lg" />
              </div>
              <h3 className="text-2xl font-display font-extrabold">
                {isThemIntern ? internCandidate.name : 'You'}
              </h3>
              <p className="text-sm text-slate-300">
                {isThemIntern
                  ? `${internCandidate.name} sent ${internCandidate.friendRatio}% of reels in this chat.`
                  : `You sent ${internCandidate.youRatio}% of reels to ${internCandidate.name}.`}
              </p>
              <div className="grid grid-cols-2 gap-3 pt-2 text-left">
                <div className="p-3 rounded-xl bg-slate-800/80">
                  <div className="text-xs text-slate-400">Reels Sent</div>
                  <div className="text-sm font-mono font-bold mt-0.5">{formatNum(internVolume)}</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-800/80">
                  <div className="text-xs text-slate-400">Est. Watch Time</div>
                  <div className="text-sm font-mono font-bold text-amber-300 mt-0.5">~{internHours}h</div>
                </div>
              </div>
            </div>
          )}

          {slide === 3 && (
            <div className="text-center space-y-3">
              <p className="text-xs font-mono text-rose-400 uppercase tracking-wider">
                #1 Reel Partner
              </p>
              <div className="flex justify-center">
                <Avatar src={topFriend.avatar} name={topFriend.name} size="lg" />
              </div>
              <h3 className="text-2xl font-display font-extrabold">{topFriend.name}</h3>
              <div className="text-3xl font-mono font-bold text-amber-300 tabular-nums">
                {formatNum(topFriend.totalReels)} reels
              </div>
              <p className="text-xs text-slate-300">
                {topFriend.bestStreak}d peak streak · {topFriend.responseReflex || topFriend.statusSubtitle}
              </p>
            </div>
          )}

          {slide === 4 && (
            <div className="text-center space-y-4">
              <p className="text-xs font-mono text-emerald-400 uppercase tracking-wider">
                Ready to Share
              </p>
              <h3 className="text-2xl font-display font-extrabold">{topFriend.primaryRole}</h3>
              <p className="text-sm text-slate-300 leading-relaxed">
                Generate a 1080×1920 PNG Story card for any friend across 6 visual themes.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoToExporter();
                }}
                className="w-full py-3 px-4 rounded-xl brand-gradient text-white text-sm font-semibold cursor-pointer"
              >
                Open 9:16 Card Exporter
              </button>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="flex items-center gap-3 pt-2">
          <button
            type="button"
            disabled={slide === 0}
            onClick={() => setSlide((s) => Math.max(0, s - 1))}
            className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Back</span>
          </button>
          <button
            type="button"
            onClick={() => (slide < 4 ? setSlide((s) => s + 1) : onClose())}
            className="flex-1 py-2.5 px-3 rounded-xl bg-white hover:bg-slate-100 text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <span>{slide < 4 ? 'Next' : 'Done'}</span>
            {slide < 4 && <ChevronRight className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
