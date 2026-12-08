import { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Gauge,
  Info,
  RefreshCw,
  Rss,
  Sparkles,
} from 'lucide-react';
import type { CommentCheckRecord, FeedScanRecord } from '../types/reel';
import type { FeedScore } from '../lib/feedScoring';
import { CommentCheckCard } from './CommentCheckCard';

interface FeedCheckViewProps {
  record: FeedScanRecord | null;
  isScanning: boolean;
  error: string | null;
  canScan: boolean;
  onScan: () => void;
  commentRecord: CommentCheckRecord | null;
  isScanningComments: boolean;
  commentError: string | null;
  canScanComments: boolean;
  onScanComments: () => void;
}

/** Rose ramp keeps one accent for the tab instead of four competing colours. */
const BAR_TONES = ['bg-rose-600', 'bg-rose-500', 'bg-rose-400', 'bg-rose-300'];

const TONE_DOT: Record<'good' | 'warn' | 'neutral', string> = {
  good: 'bg-emerald-500',
  warn: 'bg-amber-500',
  neutral: 'bg-slate-300',
};

function Ring({ score }: { score: FeedScore }) {
  const pct = Math.max(0, Math.min(100, score.overall));
  return (
    <div
      className="relative w-24 h-24 rounded-full shrink-0"
      style={{
        background: `conic-gradient(#e11d48 ${pct * 3.6}deg, #e2e8f0 ${pct * 3.6}deg)`,
      }}
      role="img"
      aria-label={`Feed score ${score.overall} out of 100, grade ${score.grade}`}
    >
      <div className="absolute inset-[9px] rounded-full bg-white flex flex-col items-center justify-center">
        <span className="text-2xl font-display font-extrabold text-slate-900 tabular-nums leading-none">
          {score.overall}
        </span>
        <span className="text-[10px] font-semibold text-slate-500 mt-1">{score.grade}</span>
      </div>
    </div>
  );
}

function MetricBar({
  label,
  value,
  meaning,
  tone,
}: {
  label: string;
  value: number;
  meaning: string;
  tone: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-semibold text-slate-800">{label}</span>
        <span className="text-xs font-mono font-bold text-slate-900 tabular-nums">
          {Math.round(value)}
        </span>
      </div>
      <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full ${tone}`}
          style={{ width: `${Math.max(2, Math.min(100, value))}%` }}
        />
      </div>
      <p className="text-[10px] text-slate-500 leading-snug">{meaning}</p>
    </div>
  );
}

export function FeedCheckView({
  record,
  isScanning,
  error,
  canScan,
  onScan,
  commentRecord,
  isScanningComments,
  commentError,
  canScanComments,
  onScanComments,
}: FeedCheckViewProps) {
  const [showBreakdown, setShowBreakdown] = useState(false);
  const score = record?.score || null;
  const posts = record?.posts || [];
  const scannedAt = record?.scannedAt ? new Date(record.scannedAt) : null;

  // One row per creator: post count plus the last caption we saw from them, so
  // the old separate "last posts" panel is no longer needed.
  const creators = new Map<string, { posts: number; video: number; lastCaption: string }>();
  for (const post of posts) {
    const current = creators.get(post.author) || { posts: 0, video: 0, lastCaption: '' };
    current.posts += 1;
    if (post.hasVideo) current.video += 1;
    if (post.caption) current.lastCaption = post.caption;
    creators.set(post.author, current);
  }
  const topCreators = [...creators.entries()]
    .sort((a, b) => b[1].posts - a[1].posts)
    .slice(0, 6);

  const topFixes = score?.recommendations.slice(0, 2) || [];

  return (
    <div className="space-y-4">
      {/* Hero: verdict, scan button, score, two fixes. Everything else folds away. */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-slate-500">Feed Check</p>
            <h2 className="text-lg sm:text-xl font-display font-extrabold text-slate-900 tracking-tight">
              What Instagram is feeding you
            </h2>
          </div>
          <button
            type="button"
            disabled={isScanning || !canScan}
            onClick={onScan}
            className="shrink-0 px-3.5 py-2 rounded-xl brand-gradient text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
          >
            {isScanning ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Rss className="w-3.5 h-3.5" />
            )}
            <span>{isScanning ? 'Reading…' : score ? 'Re-scan' : 'Scan feed'}</span>
          </button>
        </div>

        {!canScan && (
          <p className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2.5 leading-relaxed">
            The scan runs inside the Android app, because it scrolls your real Instagram feed.
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="flex items-start gap-2 text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded-lg p-2.5 leading-relaxed"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </p>
        )}

        {isScanning && (
          <p className="flex items-center gap-2 text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-rose-600" />
            <span>Reading your Reels feed privately in the background…</span>
          </p>
        )}

        {score ? (
          <div className="flex items-center gap-4">
            <Ring score={score} />
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                    score.confidence === 'high'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : score.confidence === 'medium'
                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : 'bg-slate-100 text-slate-600 border border-slate-200'
                  }`}
                >
                  {score.confidence} confidence
                </span>
                <span className="text-[10px] text-slate-500 font-mono">
                  {score.sampleSize} posts · {score.uniqueAuthors} creators
                  {record?.tookMs ? ` · ${Math.round(record.tookMs / 1000)}s` : ''}
                </span>
              </div>
              <p className="text-xs text-slate-700 leading-snug">
                {score.overall >= 80
                  ? 'Healthy and varied — the algorithm is showing range, not one loop.'
                  : score.overall >= 60
                    ? 'Decent mix with a few soft spots. Worth a monthly check.'
                    : 'Leaning on a narrow set of accounts. The fixes below change it fast.'}
              </p>
              {scannedAt && (
                <p className="text-[10px] text-slate-400">
                  {scannedAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                  {record?.scrolls ? ` · ${record.scrolls} screens` : ''}
                </p>
              )}
            </div>
          </div>
        ) : (
          !isScanning && (
            <p className="text-[11px] text-slate-500">
              Tap “Scan feed”. The app scrolls a few screens and reads the posts it passes.
            </p>
          )
        )}

        {topFixes.length > 0 && (
          <ol className="space-y-1.5 border-t border-slate-100 pt-3">
            {topFixes.map((fix, index) => (
              <li key={index} className="flex items-start gap-2 text-[11px] text-slate-700 leading-snug">
                <span className="w-4 h-4 rounded bg-slate-900 text-white text-[9px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  {index + 1}
                </span>
                <span>{fix}</span>
              </li>
            ))}
          </ol>
        )}

        {score && (
          <button
            type="button"
            onClick={() => setShowBreakdown((open) => !open)}
            aria-expanded={showBreakdown}
            className="w-full pt-1 inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
          >
            <Gauge className="w-3.5 h-3.5" />
            <span>{showBreakdown ? 'Hide full breakdown' : 'Full breakdown'}</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showBreakdown ? 'rotate-180' : ''}`} />
          </button>
        )}
      </section>

      {score && showBreakdown && (
        <>
          <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <MetricBar
                tone={BAR_TONES[0]}
                label="Creator variety"
                value={score.variety}
                meaning={`${score.uniqueAuthors} different accounts in the sample.`}
              />
              <MetricBar
                tone={BAR_TONES[1]}
                label="Repeat protection"
                value={score.balance}
                meaning={
                  score.topAuthor
                    ? `@${score.topAuthor} fills ${Math.round(score.topAuthorShare * 100)}% of the sample.`
                    : 'No single account dominates.'
                }
              />
              <MetricBar
                tone={BAR_TONES[2]}
                label="Engagement level"
                value={score.engagement}
                meaning={
                  score.medianLikes === null
                    ? 'Like counts were hidden, so this is left out of the total.'
                    : `Median post has ~${Math.round(score.medianLikes).toLocaleString()} likes.`
                }
              />
              <MetricBar
                tone={BAR_TONES[3]}
                label="Format mix"
                value={score.formatMix}
                meaning={`${Math.round(score.videoShare * 100)}% video. A balanced mix scores highest.`}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100">
              <span className="text-[10px] font-semibold text-slate-500 mr-1">Themes read:</span>
              {score.themes.length === 0 ? (
                <span className="text-[10px] text-slate-400">captions were too short to bucket</span>
              ) : (
                score.themes.map((theme) => (
                  <span
                    key={theme.label}
                    className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700"
                  >
                    {theme.label} · {theme.count}
                  </span>
                ))
              )}
              {score.sponsoredShare > 0 && (
                <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                  {Math.round(score.sponsoredShare * 100)}% sponsored
                </span>
              )}
            </div>

            {(score.bestPost || score.worstPost) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  { label: 'Best post in sample', post: score.bestPost },
                  { label: 'Weakest post in sample', post: score.worstPost },
                ].map(({ label, post }) =>
                  post ? (
                    <div key={label} className="rounded-xl border border-slate-100 bg-slate-50/60 p-2.5 min-w-0">
                      <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">
                        {label} · {post.likes.toLocaleString()} likes
                      </p>
                      <p className="text-[11px] text-slate-700 leading-snug truncate">@{post.author}</p>
                      <p className="text-[10px] text-slate-500 leading-snug line-clamp-2">
                        {post.caption || 'No caption read'}
                      </p>
                    </div>
                  ) : null
                )}
              </div>
            )}

            <p className="flex items-start gap-1.5 text-[10px] text-slate-400 leading-relaxed">
              <Info className="w-3 h-3 shrink-0 mt-0.5" />
              <span>Read from the posts the scanner opened. Nothing leaves this device.</span>
            </p>
          </section>

          <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2.5">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-rose-600" />
              <h3 className="text-sm font-display font-bold text-slate-900">What stands out</h3>
            </div>
            <ul className="space-y-2.5">
              {score.insights.map((insight, idx) => (
                <li key={`${insight.label}-${idx}`} className="flex items-start gap-2">
                  <span className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${TONE_DOT[insight.tone]}`} />
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-slate-900">{insight.label}</p>
                    <p className="text-[10px] text-slate-500 leading-snug">{insight.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {score.recommendations.length > 2 && (
            <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2">
              <h3 className="text-sm font-display font-bold text-slate-900">More fixes</h3>
              <ol className="space-y-1.5">
                {score.recommendations.slice(2).map((rec, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-[11px] text-slate-700 leading-snug">
                    <span className="w-4 h-4 rounded bg-slate-100 text-slate-600 text-[9px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      {idx + 3}
                    </span>
                    <span>{rec}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}

      {score && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2.5">
          <h3 className="text-sm font-display font-bold text-slate-900">Who keeps showing up</h3>
          {topCreators.length === 0 ? (
            <p className="text-[11px] text-slate-500">No creators captured.</p>
          ) : (
            <ul className="space-y-2.5">
              {topCreators.map(([author, info]) => (
                <li key={author} className="min-w-0">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[11px] font-semibold text-slate-800 truncate">@{author}</span>
                    <span className="text-[10px] font-mono text-slate-500 tabular-nums shrink-0">
                      {info.posts} post{info.posts === 1 ? '' : 's'}
                      {info.video ? ` · ${info.video} video` : ''}
                    </span>
                  </div>
                  {info.lastCaption && (
                    <p className="text-[10px] text-slate-500 truncate leading-snug">{info.lastCaption}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <CommentCheckCard
        record={commentRecord}
        isScanning={isScanningComments}
        error={commentError}
        canScan={canScanComments}
        onScan={onScanComments}
      />
    </div>
  );
}
