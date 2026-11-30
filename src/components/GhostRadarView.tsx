import { useMemo, useState } from 'react';
import { Film, ExternalLink, Search, X } from 'lucide-react';
import type { FriendDossier, GhostMessage } from '../types/reel';
import { Avatar } from './Avatar';

interface GhostRadarViewProps {
  friends: FriendDossier[];
  selectedFriend: FriendDossier | null;
  onSelectFriend: (id: string) => void;
  onOpenSpectator: (friend: FriendDossier, reelIndex: number) => void;
}

export function GhostRadarView({
  friends,
  selectedFriend,
  onSelectFriend,
  onOpenSpectator,
}: GhostRadarViewProps) {
  const [reelsOnly, setReelsOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  if (!selectedFriend) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-600">
        Select or import a conversation to inspect its Ghost Radar timeline.
      </div>
    );
  }

  const reelMessages = selectedFriend.ghostMessages.filter((m) => m.isReel);
  const baseMessages = reelsOnly ? reelMessages : selectedFriend.ghostMessages;

  const visibleMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return baseMessages;
    return baseMessages.filter((m) => {
      return (
        m.textOrUrl.toLowerCase().includes(q) ||
        (m.caption && m.caption.toLowerCase().includes(q)) ||
        (m.creator && m.creator.toLowerCase().includes(q)) ||
        m.sender.toLowerCase().includes(q)
      );
    });
  }, [baseMessages, searchQuery]);

  const handleOpenReel = (msg: GhostMessage) => {
    const idx = reelMessages.findIndex((r) => r.id === msg.id);
    onOpenSpectator(selectedFriend, idx >= 0 ? idx : 0);
  };

  return (
    <div className="space-y-6">
      {/* Header & Friend Switcher */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <Avatar src={selectedFriend.avatar} name={selectedFriend.name} size="md" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <label htmlFor="ghost-friend-select" className="sr-only">
                Select friend conversation
              </label>
              <select
                id="ghost-friend-select"
                value={selectedFriend.id}
                onChange={(e) => onSelectFriend(e.target.value)}
                className="font-display font-bold text-base text-slate-900 bg-transparent border-none focus:outline-none cursor-pointer pr-2"
              >
                {friends.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({f.totalReels.toLocaleString()} reels)
                  </option>
                ))}
              </select>
            </div>
            <p className="text-xs text-slate-500">
              Read-only inspection · {selectedFriend.seenStatus} · {reelMessages.length} cached reel entries
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => setReelsOnly(false)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                !reelsOnly ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              All ({selectedFriend.ghostMessages.length})
            </button>
            <button
              type="button"
              onClick={() => setReelsOnly(true)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                reelsOnly ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Reels Only ({reelMessages.length})
            </button>
          </div>

          <button
            type="button"
            disabled={reelMessages.length === 0}
            onClick={() => onOpenSpectator(selectedFriend, 0)}
            className="px-4 py-2 rounded-xl brand-gradient text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 whitespace-nowrap"
          >
            <Film className="w-4 h-4" />
            <span>Open 9:16 Spectator</span>
          </button>
        </div>
      </section>

      {/* Search Input Bar */}
      <section className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter messages by caption, creator, keyword, or sender..."
          className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/25 focus:border-rose-500"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer p-1"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </section>

      {/* Message Stream */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100 text-xs text-slate-500">
          <span>
            Showing {visibleMessages.length} of {baseMessages.length} messages
            {searchQuery ? ` matching "${searchQuery}"` : ''}
          </span>
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-rose-600 hover:underline font-semibold cursor-pointer"
            >
              Clear search
            </button>
          )}
        </div>

        {visibleMessages.length === 0 ? (
          <div className="text-center py-12 space-y-2">
            <p className="text-sm font-semibold text-slate-800">
              No messages found matching your filter.
            </p>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                Reset Search
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
            {visibleMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.isMe ? 'items-end' : 'items-start'}`}
              >
                <div className="text-[11px] font-mono text-slate-400 mb-1 px-1">
                  {msg.sender} · {msg.time}
                </div>

                {msg.isReel ? (
                  <div
                    className={`max-w-md w-full sm:w-auto rounded-2xl p-4 border space-y-2 ${
                      msg.isMe
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-900 border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-xs font-mono font-semibold text-rose-400">
                        {msg.creator || 'Shared Reel'}
                      </span>
                      {msg.shortcode && (
                        <span className="text-[11px] font-mono opacity-65">#{msg.shortcode}</span>
                      )}
                    </div>
                    {msg.caption && (
                      <p className={`text-sm leading-relaxed ${msg.isMe ? 'text-slate-200' : 'text-slate-700'}`}>
                        {msg.caption}
                      </p>
                    )}
                    <div className="flex items-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => handleOpenReel(msg)}
                        className={`text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                          msg.isMe ? 'text-white hover:text-rose-300' : 'text-rose-600 hover:text-rose-700'
                        }`}
                      >
                        <Film className="w-3.5 h-3.5" />
                        <span>Inspect in 9:16 Spectator</span>
                      </button>

                      {msg.reelUrl && (
                        <a
                          href={msg.reelUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`text-xs inline-flex items-center gap-1 ${
                            msg.isMe ? 'text-slate-400 hover:text-white' : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          <span>Instagram</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    className={`max-w-md rounded-2xl px-4 py-2.5 text-sm ${
                      msg.isMe
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 text-slate-800'
                    }`}
                  >
                    {msg.textOrUrl}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
