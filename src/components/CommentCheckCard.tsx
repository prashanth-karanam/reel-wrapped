import { Heart, MessageCircle, RefreshCw } from 'lucide-react';
import type { CommentCheckRecord } from '../types/reel';

interface CommentCheckCardProps {
  record: CommentCheckRecord | null;
  isScanning: boolean;
  error: string | null;
  canScan: boolean;
  onScan: () => void;
}

/** One compact list row shared by the "top comments" list. */
function CommentRow({
  author,
  text,
  likes,
  highlight,
}: {
  author: string;
  text: string;
  likes: number;
  highlight?: boolean;
}) {
  return (
    <li className="flex items-start gap-2.5 min-w-0">
      <span
        className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[10px] font-bold ${
          highlight ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-600'
        }`}
      >
        {author.slice(0, 2).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] text-slate-800 leading-snug truncate">
          <span className="font-semibold">@{author}</span> {text}
        </p>
      </div>
      <span className="text-[11px] font-mono font-semibold text-slate-600 tabular-nums shrink-0">
        {likes.toLocaleString()}
      </span>
    </li>
  );
}

export function CommentCheckCard({
  record,
  isScanning,
  error,
  canScan,
  onScan,
}: CommentCheckCardProps) {
  return (
    <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <MessageCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <h3 className="text-sm font-display font-bold text-slate-900 truncate">Comment likes</h3>
        </div>
        <button
          type="button"
          disabled={isScanning || !canScan}
          onClick={onScan}
          className="shrink-0 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isScanning ? (
            <RefreshCw className="w-3 h-3 animate-spin" />
          ) : (
            <Heart className="w-3 h-3" />
          )}
          <span>{isScanning ? 'Reading…' : record ? 'Re-check' : 'Check comments'}</span>
        </button>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        {record?.mode === 'posts'
          ? `Likes on the comments under your last ${record?.commentSectionsRead || 8} posts.`
          : 'Comments you left across posts & reels (from Your Activity) and likes on each one.'}
      </p>

      {error && (
        <p role="alert" className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded-lg p-2.5 leading-relaxed">
          {error}
        </p>
      )}

      {isScanning && (
        <p className="text-[11px] text-slate-500">Reading comments you left and checking their likes… this takes a few seconds.</p>
      )}

      {!record && !isScanning && !error && (
        <p className="text-[11px] text-slate-500">
          No comment check yet. Reads the comments you left in Your Activity and checks how many likes each one got.
        </p>
      )}

      {record && (
        <div className="space-y-3.5">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-slate-50 border border-slate-100 px-2.5 py-2">
              <p className="text-lg font-display font-extrabold text-slate-900 tabular-nums leading-none">
                {record.ownCommentLikes.toLocaleString()}
              </p>
              <p className="text-[10px] text-slate-500 mt-1">likes on your comments</p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-100 px-2.5 py-2">
              <p className="text-lg font-display font-extrabold text-slate-900 tabular-nums leading-none">
                {record.ownComments}
              </p>
              <p className="text-[10px] text-slate-500 mt-1">comments found</p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-100 px-2.5 py-2">
              <p className="text-lg font-display font-extrabold text-slate-900 tabular-nums leading-none">
                {record.medianCommentLikes === null ? '—' : Math.round(record.medianCommentLikes)}
              </p>
              <p className="text-[10px] text-slate-500 mt-1">median comment likes</p>
            </div>
          </div>

          {record.ownTopComment && (
            <div className="rounded-xl border border-rose-100 bg-rose-50/60 px-3 py-2.5">
              <p className="text-[10px] font-semibold text-rose-700 uppercase tracking-wide">
                Your best comment · {record.ownTopComment.likes.toLocaleString()} likes
              </p>
              <p className="text-[11px] text-slate-700 leading-snug mt-0.5 line-clamp-2">
                “{record.ownTopComment.text}”
              </p>
            </div>
          )}

          <div>
            <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide mb-2">
              {record.mode === 'activity' ? 'Most-liked comments you left' : 'Most-liked comments read'}
            </p>
            <ul className="space-y-2">
              {record.topComments.map((comment, index) => (
                <CommentRow
                  key={`${comment.author}-${index}`}
                  author={comment.author}
                  text={comment.text}
                  likes={comment.likes}
                  highlight={comment.author.toLowerCase() === record.viewer.toLowerCase()}
                />
              ))}
            </ul>
          </div>

          <p className="text-[10px] text-slate-400">
            {record.commentsRead} comments from {record.postsRead} posts · read{' '}
            {new Date(record.scannedAt).toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </p>
        </div>
      )}
    </section>
  );
}
