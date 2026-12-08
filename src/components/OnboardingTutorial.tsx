import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';

interface OnboardingTutorialProps {
  isOpen: boolean;
  /** Called when the user finishes the final step. The tour cannot be skipped. */
  onFinish: () => void;
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface TutorialStep {
  target: string;
  title: string;
  body: string;
  note?: string;
}

const STEPS: TutorialStep[] = [
  {
    target: '[data-tour="profile"]',
    title: 'This circle is you',
    body: 'Your profile picture sits here. Tap it to see your saved accounts, import an archive, or sign in to another Instagram profile.',
  },
  {
    target: '[data-tour="scan"]',
    title: 'Reels load themselves',
    body: 'Once you are signed in, Reel Wrapped keeps scanning in the background: new reels are picked up automatically and every total climbs on its own. You do not have to sit and tap.',
    note: 'If the counter ever stalls, tap “Scan more reels” a few more times — each tap digs deeper into your history so you get your full data.',
  },
  {
    target: '[data-tour="board"]',
    title: 'The ranking moves with it',
    body: 'Every reel that arrives re-ranks the leaderboard immediately, so the #1 spot changes as your history fills in. Nothing is frozen — it simply keeps counting.',
  },
  {
    target: '[data-tour="tabs"]',
    title: 'Everything else lives here',
    body: 'Dossier is the numbers, Ghost Radar is the actual reels and messages, Feed Check scrolls your real feed and rates it, and Story Card turns any friend into a 1080×1920 export.',
  },
];

export function OnboardingTutorial({ isOpen, onFinish }: OnboardingTutorialProps) {
  const [step, setStep] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [cardHeight, setCardHeight] = useState(250);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isOpen) setStep(0);
  }, [isOpen]);

  // Follow the highlighted element: scroll it into view, then track it while
  // the smooth scroll finishes and while the page moves underneath.
  useEffect(() => {
    if (!isOpen) return;
    const selector = STEPS[step].target;
    let cancelled = false;

    const measure = () => {
      if (cancelled) return;
      const el = document.querySelector(selector) as HTMLElement | null;
      if (!el) {
        setRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) {
        setRect(null);
        return;
      }
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };

    const el = document.querySelector(selector) as HTMLElement | null;
    el?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    measure();

    const interval = window.setInterval(measure, 140);
    const stop = window.setTimeout(() => window.clearInterval(interval), 1000);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.clearTimeout(stop);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [isOpen, step]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
  }, [step, rect, isOpen]);

  if (!isOpen) return null;

  const current = STEPS[step];
  const isLast = step === STEPS.length - 1;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 360;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const cardWidth = Math.min(340, vw - 24);
  const margin = 12;

  let left = (vw - cardWidth) / 2;
  let top = vh / 2 - cardHeight / 2;

  if (rect) {
    left = rect.left + rect.width / 2 - cardWidth / 2;
    const below = rect.top + rect.height + 14;
    const above = rect.top - cardHeight - 14;
    top = below + cardHeight + margin <= vh ? below : Math.max(margin + 8, above);
  }

  left = Math.max(margin, Math.min(left, vw - cardWidth - margin));
  top = Math.max(margin + 8, Math.min(top, vh - cardHeight - margin));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tutorial-title"
      className="fixed inset-0 z-[60]"
    >
      {/* Blocks the app underneath until the tour is finished. */}
      <div className="absolute inset-0" aria-hidden="true" />

      {rect ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-2xl ring-2 ring-white/90"
          style={{
            top: Math.max(0, rect.top - 6),
            left: Math.max(0, rect.left - 6),
            width: rect.width + 12,
            height: rect.height + 12,
            boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.74)',
            transition: 'top 220ms ease, left 220ms ease, width 220ms ease, height 220ms ease',
          }}
        />
      ) : (
        <div aria-hidden="true" className="absolute inset-0 bg-slate-950/74" />
      )}

      <div
        ref={cardRef}
        className="absolute z-[61] rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
        style={{ top, left, width: cardWidth }}
      >
        <div className="brand-gradient px-4 py-3 text-white">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-white/20 flex items-center justify-center shrink-0">
                <Sparkles className="w-3.5 h-3.5" />
              </span>
              <p className="text-[11px] font-medium text-white/85 truncate">
                Guided tour · step {step + 1} of {STEPS.length}
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0" aria-hidden="true">
              {STEPS.map((_, idx) => (
                <span
                  key={idx}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === step ? 'w-5 bg-white' : 'w-1.5 bg-white/45'
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        <div className="p-4 space-y-3">
          <h2 id="tutorial-title" className="text-base font-display font-bold text-slate-900">
            {current.title}
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed">{current.body}</p>

          {current.note && (
            <p className="text-[11px] text-slate-700 bg-amber-50 border border-amber-200 rounded-xl p-2.5 leading-relaxed">
              {current.note}
            </p>
          )}

          <div className="flex items-center gap-2 pt-0.5">
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep((s) => Math.max(0, s - 1))}
                className="px-3 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (isLast) {
                  onFinish();
                } else {
                  setStep((s) => Math.min(STEPS.length - 1, s + 1));
                }
              }}
              className="flex-1 py-2.5 px-4 rounded-xl brand-gradient text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:opacity-95 active:scale-[0.99] transition-all cursor-pointer"
            >
              <span>{isLast ? "Let's see our magic" : 'Got it, next'}</span>
              {isLast ? <Sparkles className="w-4 h-4" /> : <ArrowRight className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
