import { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, ExternalLink, Film, Loader2, Volume2, VolumeX, X } from 'lucide-react';
import type { FriendDossier } from '../types/reel';
import { androidResolveReelVideo, isAndroidApp } from '../lib/androidBridge';

interface SpectatorModalProps {
  friend: FriendDossier | null;
  initialIndex: number;
  onClose: () => void;
}

function extractShortcode(url?: string, fallback?: string): string {
  if (fallback) return fallback;
  const m = String(url || '').match(/instagram\.com\/(?:[^/?#]+\/)?(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
  return m ? m[1] : '';
}

export function SpectatorModal({ friend, initialIndex, onClose }: SpectatorModalProps) {
  const reels = friend ? friend.ghostMessages.filter((m) => m.isReel) : [];
  const [index, setIndex] = useState(initialIndex);
  const [muted, setMuted] = useState(true);
  const [videoFailed, setVideoFailed] = useState(false);
  const [resolvedVideo, setResolvedVideo] = useState<{ videoUrl: string; directUrl: string } | null>(null);
  const [useDirectFallback, setUseDirectFallback] = useState(false);
  const [isResolvingVideo, setIsResolvingVideo] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const isOpen = Boolean(friend);
  const safeIdx = reels.length > 0 ? ((index % reels.length) + reels.length) % reels.length : 0;
  const activeItem = reels[safeIdx];
  const activeShortcode = activeItem ? extractShortcode(activeItem.reelUrl || activeItem.textOrUrl, activeItem.shortcode) : '';

  useEffect(() => {
    setIndex(initialIndex);
    setVideoFailed(false);
    setResolvedVideo(null);
    setUseDirectFallback(false);
    setCopiedLink(false);
  }, [isOpen, friend?.id, initialIndex]);

  useEffect(() => {
    if (!friend || !activeItem) return;
    setVideoFailed(false);
    setResolvedVideo(null);
    setUseDirectFallback(false);

    if (activeItem.videoUrl || !isAndroidApp() || !activeShortcode) {
      setIsResolvingVideo(false);
      return;
    }

    let cancelled = false;
    setIsResolvingVideo(true);
    void androidResolveReelVideo(activeShortcode)
      .then((res) => {
        if (!cancelled && res) setResolvedVideo(res);
      })
      .finally(() => {
        if (!cancelled) setIsResolvingVideo(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, friend?.id, activeItem?.id, activeShortcode]);

  useEffect(() => {
    if (!friend) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && reels.length > 0) {
        setVideoFailed(false);
        setIndex((i) => (i + 1) % reels.length);
      }
      if (e.key === 'ArrowLeft' && reels.length > 0) {
        setVideoFailed(false);
        setIndex((i) => (i - 1 + reels.length) % reels.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [friend, reels.length, onClose]);

  if (!friend || reels.length === 0 || !activeItem) return null;

  const item = activeItem;
  const playableSrc = useDirectFallback
    ? resolvedVideo?.directUrl || ''
    : item.videoUrl || resolvedVideo?.videoUrl || '';

  const handleVideoError = () => {
    if (!useDirectFallback && resolvedVideo?.directUrl) {
      setUseDirectFallback(true);
      return;
    }
    if (item.videoUrl && !resolvedVideo && isAndroidApp() && activeShortcode && !isResolvingVideo) {
      setIsResolvingVideo(true);
      void androidResolveReelVideo(activeShortcode)
        .then((res) => {
          if (res) {
            setResolvedVideo(res);
            setUseDirectFallback(false);
          } else {
            setVideoFailed(true);
          }
        })
        .finally(() => setIsResolvingVideo(false));
      return;
    }
    setVideoFailed(true);
  };

  const openExternal = (url: string) => {
    const bridge = (window as any)?.AndroidReelWrapped;
    if (bridge?.openExternalUrl) {
      try {
        bridge.openExternalUrl(url);
        return;
      } catch {
        // fall through
      }
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleCopyLink = async () => {
    if (!item.reelUrl) return;
    try {
      await navigator.clipboard.writeText(item.reelUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`9:16 Reel Spectator for ${friend.name}`}
      className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[390px] bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-2xl flex flex-col">
        {/* Top Bar */}
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-800 text-white">
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate">{friend.name}</div>
            <div className="text-[11px] font-mono text-slate-400">
              Reel {safeIdx + 1} of {reels.length} · {item.time}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {item.reelUrl && (
              <button
                type="button"
                onClick={handleCopyLink}
                aria-label="Copy reel URL"
                title="Copy reel URL"
                className="p-2 rounded-xl bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                {copiedLink ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              </button>
            )}
            {playableSrc && !videoFailed && (
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'Unmute video' : 'Mute video'}
                className="p-2 rounded-xl bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close spectator"
              className="p-2 rounded-xl bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 9:16 Viewport */}
        <div className="relative aspect-[9/14] bg-slate-950 flex items-center justify-center p-6">
          {playableSrc && !videoFailed ? (
            <video
              key={`${item.id}-${playableSrc}`}
              src={playableSrc}
              controls
              autoPlay
              loop
              playsInline
              muted={muted}
              onError={handleVideoError}
              className="w-full h-full object-cover rounded-2xl"
            />
          ) : isResolvingVideo ? (
            <div className="w-full h-full rounded-2xl border border-slate-800 bg-slate-900/70 p-6 flex flex-col items-center justify-center gap-3 text-white text-center">
              <Loader2 className="w-8 h-8 text-rose-400 animate-spin" />
              <div className="text-xs font-semibold text-slate-200">Loading Reel video...</div>
              <div className="text-[11px] text-slate-400">{item.creator || activeShortcode}</div>
            </div>
          ) : (
            <div className="w-full h-full rounded-2xl border border-slate-800 bg-slate-900/70 p-6 flex flex-col justify-between text-white">
              <div className="flex items-center justify-between text-xs font-mono text-slate-400">
                <span>{item.isMe ? 'Sent by You' : `Sent by ${item.sender}`}</span>
                <span>{item.shortcode || 'Archive'}</span>
              </div>

              <div className="space-y-4 text-center my-auto">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-slate-800 flex items-center justify-center text-rose-400">
                  <Film className="w-7 h-7" />
                </div>
                <div className="space-y-1.5">
                  <div className="text-sm font-mono font-bold text-rose-400">
                    {item.creator || 'Instagram Reel'}
                  </div>
                  <p className="text-sm text-slate-200 leading-relaxed line-clamp-5">
                    {item.caption || item.textOrUrl}
                  </p>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {isAndroidApp()
                    ? 'Could not load the direct MP4 stream for this reel. You can still open it on Instagram below.'
                    : 'Direct video streams require an active Instagram session in the Android app. Archived exports store reel URLs and metadata locally.'}
                </p>
              </div>

              <div className="space-y-2">
                {item.reelUrl && (
                  <button
                    type="button"
                    onClick={() => openExternal(item.reelUrl!)}
                    className="w-full py-2.5 px-4 rounded-xl bg-white text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-2 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <span>Open Original Reel on Instagram</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Navigation Footer */}
        <div className="px-4 py-3 border-t border-slate-800 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setVideoFailed(false);
                setIndex((i) => (i - 1 + reels.length) % reels.length);
              }}
              className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setVideoFailed(false);
                setIndex((i) => (i + 1) % reels.length);
              }}
              className="flex-1 py-2.5 px-3 rounded-xl bg-white hover:bg-slate-100 text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <div className="text-center text-[10px] text-slate-500 font-mono">
            Use ← → arrow keys to navigate · Esc to close
          </div>
        </div>
      </div>
    </div>
  );
}
