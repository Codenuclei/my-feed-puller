import './index.css';

import type { FormEvent } from 'react';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { navigateTo, showToast } from '@devvit/web/client';
import type {
  FeedPostItem,
  FeedSort,
  FeedTimeframe,
  PostKindFilter,
  SearchSort,
} from '../shared/api';
import { useFeed } from './hooks/useFeed';
import { formatCompactNumber, formatRelativeTime } from './utils/format';

type AppMode = 'live' | 'search';

const SORT_OPTIONS: readonly { value: FeedSort; label: string }[] = [
  { value: 'hot', label: 'Hot' },
  { value: 'new', label: 'New' },
  { value: 'top', label: 'Top' },
  { value: 'rising', label: 'Rising' },
  { value: 'controversial', label: 'Controversial' },
  { value: 'best', label: 'Best' },
];

const SEARCH_SORTS: readonly { value: SearchSort; label: string }[] = [
  { value: 'relevance', label: 'Relevance' },
  { value: 'score', label: 'Top Score' },
  { value: 'new', label: 'Newest' },
  { value: 'comments', label: 'Comments' },
  { value: 'hot', label: 'Hot' },
];

const TIMEFRAME_OPTIONS: readonly { value: FeedTimeframe; label: string }[] = [
  { value: 'hour', label: 'Past Hour' },
  { value: 'day', label: '24 Hours' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
  { value: 'all', label: 'All Time' },
];

const HighlightedText = ({ text }: { text: string }) => {
  const parts = text.split(/(\[\[[^\]]+\]\])/g);
  return (
    <>
      {parts.map((part, idx) =>
        part.startsWith('[[') && part.endsWith(']]') ? (
          <mark
            key={idx}
            className="rounded bg-amber-300/60 dark:bg-amber-500/35 text-inherit px-0.5"
          >
            {part.slice(2, -2)}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        )
      )}
    </>
  );
};

const PostCard = ({
  post,
  highlightedTitle,
  snippet,
  relevanceScore,
  selected,
  onSelect,
  onOpenReddit,
  onCopyLink,
  onSwitchSubreddit,
}: {
  post: FeedPostItem;
  highlightedTitle?: string | undefined;
  snippet?: string | undefined;
  relevanceScore?: number | undefined;
  selected: boolean;
  onSelect: (post: FeedPostItem) => void;
  onOpenReddit: (permalink: string) => void;
  onCopyLink: (permalink: string) => void;
  onSwitchSubreddit: (subreddit: string) => void;
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <article
      className={`rounded-2xl border bg-white dark:bg-[#171b20] p-4 transition-colors ${
        selected
          ? 'border-[#d93900] ring-1 ring-[#d93900]/30'
          : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
      }`}
    >
      <div className="flex gap-3">
        <div className="flex flex-col items-center justify-start pt-0.5 min-w-[46px] shrink-0 rounded-xl bg-slate-100 dark:bg-[#222830] py-2 px-1.5">
          <span className="text-[11px] text-[#d93900] dark:text-orange-400 font-bold">
            ▲
          </span>
          <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
            {formatCompactNumber(post.score)}
          </span>
        </div>

        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={() => onSwitchSubreddit(post.subredditName)}
              className="font-semibold text-slate-700 dark:text-slate-200 hover:text-[#d93900] cursor-pointer"
            >
              r/{post.subredditName}
            </button>
            <span>•</span>
            <span>u/{post.authorName}</span>
            <span>•</span>
            <span>{formatRelativeTime(post.createdAt)}</span>
            <span>•</span>
            <span className="truncate max-w-[140px]">{post.domain}</span>
            {typeof relevanceScore === 'number' && relevanceScore > 0 && (
              <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                rank {relevanceScore}
              </span>
            )}
            {post.stickied && (
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                Pinned
              </span>
            )}
            {post.nsfw && (
              <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                NSFW
              </span>
            )}
            {post.spoiler && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                Spoiler
              </span>
            )}
            {post.locked && (
              <span className="rounded bg-slate-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                Locked
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => onSelect(post)}
            className="block w-full text-left cursor-pointer group"
          >
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white group-hover:text-[#d93900] dark:group-hover:text-orange-400 transition-colors leading-snug">
              <HighlightedText text={highlightedTitle ?? post.title} />
            </h2>
          </button>

          {post.flairText && (
            <span className="inline-block rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-300">
              {post.flairText}
            </span>
          )}

          {snippet ? (
            <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">
              <HighlightedText text={snippet} />
            </p>
          ) : (
            post.body &&
            post.body.trim().length > 0 && (
              <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-3 whitespace-pre-line">
                {post.body}
              </p>
            )
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => onSelect(post)}
              className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-[#222830] hover:bg-slate-200 dark:hover:bg-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
            >
              <span>{formatCompactNumber(post.numberOfComments)} comments</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenReddit(post.permalink)}
              className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-[#222830] hover:bg-slate-200 dark:hover:bg-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
            >
              Open on Reddit ↗
            </button>
            <button
              type="button"
              onClick={() => onCopyLink(post.permalink)}
              className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-[#222830] hover:bg-slate-200 dark:hover:bg-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
            >
              Copy link
            </button>
          </div>
        </div>

        {post.thumbnailUrl && !imgFailed && (
          <button
            type="button"
            onClick={() => onSelect(post)}
            className="hidden sm:block shrink-0 w-24 h-20 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 cursor-pointer"
          >
            <img
              src={post.thumbnailUrl}
              alt=""
              className="w-full h-full object-cover"
              onError={() => setImgFailed(true)}
            />
          </button>
        )}
      </div>
    </article>
  );
};

export const App = () => {
  const {
    queryState,
    state,
    centralQuery,
    centralState,
    commentsByPost,
    commentsLoadingPostId,
    commentsError,
    updateFeedQuery,
    loadMore,
    refreshFeed,
    togglePinSubreddit,
    loadComments,
    updateCentralQuery,
    runCentralSearch,
    fetchSuggestions,
    addMonitoredSubreddit,
    removeMonitoredSubreddit,
    syncMonitored,
  } = useFeed();

  const [mode, setMode] = useState<AppMode>('search');
  const [subredditInput, setSubredditInput] = useState('reddit');
  const [searchInput, setSearchInput] = useState('');
  const [centralSearchInput, setCentralSearchInput] = useState('');
  const [newMonitorInput, setNewMonitorInput] = useState('');
  const [selectedPost, setSelectedPost] = useState<FeedPostItem | null>(null);
  const [prevInitSub, setPrevInitSub] = useState<string | null>(null);
  const [initialSearchTriggered, setInitialSearchTriggered] = useState(false);

  if (state.initialized && prevInitSub === null) {
    setPrevInitSub(queryState.subreddit);
    setSubredditInput(queryState.subreddit);
  }

  if (state.initialized && !initialSearchTriggered) {
    setInitialSearchTriggered(true);
    void runCentralSearch(centralQuery);
  }

  const isPinned = state.pinnedSubreddits.some(
    (name) => name.toLowerCase() === queryState.subreddit.toLowerCase()
  );

  const handleSubredditSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = subredditInput.trim().replace(/^\/?r\//i, '');
    if (!cleaned) return;
    setSelectedPost(null);
    updateFeedQuery({
      subreddit: cleaned,
      sort: queryState.sort === 'best' ? 'hot' : queryState.sort,
    });
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSelectedPost(null);
    updateFeedQuery({ query: searchInput.trim() });
  };

  const handleCentralSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSelectedPost(null);
    updateCentralQuery({ query: centralSearchInput.trim() });
  };

  const handleAddMonitor = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newMonitorInput.trim().replace(/^\/?r\//i, '');
    if (!cleaned) return;
    setNewMonitorInput('');
    void addMonitoredSubreddit(cleaned).then((ok) => {
      showToast(
        ok
          ? `Added & synced r/${cleaned} to central monitor`
          : `Could not add r/${cleaned}`
      );
    });
  };

  const handleSwitchSubreddit = (name: string) => {
    if (mode === 'search') {
      updateCentralQuery({
        subreddit:
          centralQuery.subreddit.toLowerCase() === name.toLowerCase()
            ? ''
            : name,
      });
      return;
    }
    setSubredditInput(name);
    setSelectedPost(null);
    updateFeedQuery({
      subreddit: name,
      sort: queryState.sort === 'best' ? 'hot' : queryState.sort,
    });
  };

  const handleSelectPost = (post: FeedPostItem) => {
    setSelectedPost(post);
    void loadComments(post.id);
  };

  const handleOpenReddit = (permalink: string) => {
    const fullUrl = permalink.startsWith('http')
      ? permalink
      : `https://www.reddit.com${permalink}`;
    navigateTo(fullUrl);
  };

  const handleCopyLink = (permalink: string) => {
    const fullUrl = permalink.startsWith('http')
      ? permalink
      : `https://www.reddit.com${permalink}`;
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(fullUrl).then(
        () => showToast('Post link copied to clipboard'),
        () => showToast('Unable to copy link')
      );
    } else {
      showToast(fullUrl);
    }
  };

  const handleTogglePin = () => {
    void togglePinSubreddit(queryState.subreddit).then((updated) => {
      if (updated) {
        const pinnedNow = updated.some(
          (item) => item.toLowerCase() === queryState.subreddit.toLowerCase()
        );
        showToast(
          pinnedNow
            ? `Pinned r/${queryState.subreddit}`
            : `Unpinned r/${queryState.subreddit}`
        );
      }
    });
  };

  const showTimeframe =
    queryState.sort === 'top' ||
    queryState.sort === 'controversial' ||
    queryState.query.length > 0;

  const activeComments = selectedPost
    ? (commentsByPost[selectedPost.id] ?? [])
    : [];

  const searchResults = centralState.response?.results ?? [];

  return (
    <div className="min-h-screen bg-[#f4f6f8] dark:bg-[#0d1013] text-slate-900 dark:text-slate-100">
      <div className="max-w-5xl mx-auto px-3 sm:px-5 py-4 space-y-4">
        <header className="rounded-2xl bg-white dark:bg-[#171b20] border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-xl bg-[#d93900] text-white font-bold flex items-center justify-center text-sm shrink-0">
                r/
              </div>
              <div>
                <h1 className="text-base font-bold leading-tight">
                  Reddit Feed & Search Engine
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  u/{state.username} • {centralState.totalIndexedPosts} indexed
                  posts across {centralState.monitored.length} monitored subs
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-full bg-slate-100 dark:bg-[#222830] p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setMode('search');
                    setSelectedPost(null);
                    void runCentralSearch(centralQuery);
                  }}
                  className={`rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-colors ${
                    mode === 'search'
                      ? 'bg-[#d93900] text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Central Search
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('live');
                    setSelectedPost(null);
                  }}
                  className={`rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-colors ${
                    mode === 'live'
                      ? 'bg-[#d93900] text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Live Feed
                </button>
              </div>

              {mode === 'search' ? (
                <button
                  type="button"
                  onClick={() => {
                    void syncMonitored().then((res) => {
                      if (res) {
                        showToast(
                          `Synced ${res.results.length} subreddits in ${res.tookMs}ms`
                        );
                      }
                    });
                  }}
                  disabled={centralState.syncing}
                  className="rounded-full bg-slate-900 dark:bg-white text-white dark:text-slate-900 disabled:opacity-50 text-xs font-semibold px-3.5 py-1.5 cursor-pointer transition-opacity"
                >
                  {centralState.syncing ? 'Syncing...' : 'Sync Monitor'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={refreshFeed}
                  disabled={state.loading}
                  className="rounded-full bg-slate-900 dark:bg-white text-white dark:text-slate-900 disabled:opacity-50 text-xs font-semibold px-3.5 py-1.5 cursor-pointer transition-opacity"
                >
                  {state.loading ? 'Pulling...' : 'Refresh Feed'}
                </button>
              )}
            </div>
          </div>

          {mode === 'search' ? (
            <div className="space-y-3">
              <form
                onSubmit={handleCentralSearchSubmit}
                className="flex flex-wrap gap-2"
              >
                <div className="relative flex-1 min-w-[220px]">
                  <input
                    type="text"
                    value={centralSearchInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCentralSearchInput(val);
                      if (val.trim().length >= 2) {
                        void fetchSuggestions(val);
                      }
                    }}
                    placeholder='Search indexed feeds: "exact phrase", a OR b, -exclude, r/tech, min_score:100'
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#101418] px-3 py-2 text-xs focus:outline-none focus:border-[#d93900]"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-xl bg-[#d93900] hover:bg-[#b83000] text-white px-4 py-2 text-xs font-semibold cursor-pointer transition-colors shrink-0"
                >
                  Search Index
                </button>
                {(centralQuery.query ||
                  centralQuery.subreddit ||
                  centralQuery.domain) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCentralSearchInput('');
                      updateCentralQuery({
                        query: '',
                        subreddit: '',
                        domain: '',
                        minScore: '',
                        kind: 'all',
                      });
                    }}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Reset
                  </button>
                )}
              </form>

              {centralState.suggestions.length > 0 &&
                centralSearchInput.trim().length >= 2 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">
                      Suggestions:
                    </span>
                    {centralState.suggestions.slice(0, 6).map((s, idx) => (
                      <button
                        key={`${s.kind}-${s.text}-${idx}`}
                        type="button"
                        onClick={() => {
                          const nextText =
                            s.kind === 'title' ? s.text : s.text;
                          setCentralSearchInput(nextText);
                          updateCentralQuery({ query: nextText });
                        }}
                        className="rounded-full bg-slate-100 dark:bg-[#222830] hover:bg-slate-200 dark:hover:bg-slate-700 px-2.5 py-0.5 text-[11px] cursor-pointer truncate max-w-[220px]"
                      >
                        <span className="text-slate-400 mr-1">{s.kind}:</span>
                        {s.text}
                      </button>
                    ))}
                  </div>
                )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-1.5">
                  {SEARCH_SORTS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => updateCentralQuery({ sort: opt.value })}
                      className={`rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-colors ${
                        centralQuery.sort === opt.value
                          ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={centralQuery.kind}
                    onChange={(e) => {
                      const val = e.target.value;
                      const nextKind: PostKindFilter =
                        val === 'self' || val === 'link' ? val : 'all';
                      updateCentralQuery({ kind: nextKind });
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#101418] px-2 py-1 text-xs"
                  >
                    <option value="all">All types</option>
                    <option value="self">Text posts</option>
                    <option value="link">Links / Media</option>
                  </select>

                  <select
                    value={centralQuery.timeframe}
                    onChange={(e) => {
                      const nextTf = TIMEFRAME_OPTIONS.find(
                        (item) => item.value === e.target.value
                      )?.value;
                      if (nextTf) updateCentralQuery({ timeframe: nextTf });
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#101418] px-2 py-1 text-xs"
                  >
                    {TIMEFRAME_OPTIONS.map((tf) => (
                      <option key={tf.value} value={tf.value}>
                        {tf.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-400">
                    Monitored:
                  </span>
                  {centralState.monitored.map((sub) => {
                    const active =
                      centralQuery.subreddit.toLowerCase() ===
                      sub.name.toLowerCase();
                    return (
                      <span
                        key={sub.name}
                        className={`inline-flex items-center gap-1 rounded-full pl-2.5 pr-1.5 py-0.5 text-[11px] font-medium ${
                          active
                            ? 'bg-[#d93900] text-white'
                            : 'bg-slate-100 dark:bg-[#222830] text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSwitchSubreddit(sub.name)}
                          className="cursor-pointer"
                        >
                          r/{sub.name} ({sub.postCount})
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeMonitoredSubreddit(sub.name)}
                          className="opacity-60 hover:opacity-100 px-1 cursor-pointer"
                          title={`Remove r/${sub.name}`}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>

                <form onSubmit={handleAddMonitor} className="flex gap-1.5">
                  <input
                    type="text"
                    value={newMonitorInput}
                    onChange={(e) => setNewMonitorInput(e.target.value)}
                    placeholder="+ monitor r/..."
                    className="w-32 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#101418] px-2 py-1 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={centralState.syncing}
                    className="rounded-lg bg-slate-200 dark:bg-[#222830] hover:bg-slate-300 dark:hover:bg-slate-700 px-2.5 py-1 text-xs font-semibold cursor-pointer"
                  >
                    Add
                  </button>
                </form>
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <form onSubmit={handleSubredditSubmit} className="flex gap-2">
                  <div className="relative flex-1">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400">
                      r/
                    </span>
                    <input
                      type="text"
                      value={subredditInput}
                      onChange={(e) => setSubredditInput(e.target.value)}
                      placeholder="Enter subreddit (e.g. technology)"
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#101418] pl-7 pr-3 py-2 text-xs focus:outline-none focus:border-[#d93900]"
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-3.5 py-2 text-xs font-semibold cursor-pointer hover:opacity-90 transition-opacity shrink-0"
                  >
                    Pull
                  </button>
                  <button
                    type="button"
                    onClick={handleTogglePin}
                    className={`rounded-xl border px-3 py-2 text-xs font-semibold cursor-pointer transition-colors shrink-0 ${
                      isPinned
                        ? 'border-[#d93900] bg-[#d93900]/10 text-[#d93900] dark:text-orange-400'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {isPinned ? 'Pinned' : 'Pin'}
                  </button>
                </form>

                <form onSubmit={handleSearchSubmit} className="flex gap-2">
                  <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder={`Search posts inside r/${queryState.subreddit}...`}
                    className="flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#101418] px-3 py-2 text-xs focus:outline-none focus:border-[#d93900]"
                  />
                  {queryState.query && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchInput('');
                        updateFeedQuery({ query: '' });
                      }}
                      className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="submit"
                    className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-[#222830] hover:bg-slate-200 dark:hover:bg-slate-700 px-3.5 py-2 text-xs font-semibold cursor-pointer transition-colors shrink-0"
                  >
                    Search
                  </button>
                </form>
              </div>

              {state.pinnedSubreddits.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-400 mr-1">
                    Quick feeds:
                  </span>
                  {state.pinnedSubreddits.map((sub) => {
                    const active =
                      sub.toLowerCase() ===
                        queryState.subreddit.toLowerCase() &&
                      queryState.sort !== 'best';
                    return (
                      <button
                        key={sub}
                        type="button"
                        onClick={() => handleSwitchSubreddit(sub)}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#d93900] text-white'
                            : 'bg-slate-100 dark:bg-[#222830] text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        r/{sub}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-1.5">
                  {SORT_OPTIONS.map((opt) => {
                    const active = queryState.sort === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setSelectedPost(null);
                          updateFeedQuery({ sort: opt.value });
                        }}
                        className={`rounded-full px-3 py-1 text-xs font-semibold cursor-pointer transition-colors ${
                          active
                            ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {showTimeframe && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">Range:</span>
                    <select
                      value={queryState.timeframe}
                      onChange={(e) => {
                        const nextTimeframe = TIMEFRAME_OPTIONS.find(
                          (item) => item.value === e.target.value
                        )?.value;
                        if (nextTimeframe) {
                          setSelectedPost(null);
                          updateFeedQuery({ timeframe: nextTimeframe });
                        }
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#101418] px-2 py-1 text-xs focus:outline-none"
                    >
                      {TIMEFRAME_OPTIONS.map((tf) => (
                        <option key={tf.value} value={tf.value}>
                          {tf.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </>
          )}
        </header>

        {mode === 'search' && centralState.response && (
          <section className="rounded-2xl bg-white dark:bg-[#171b20] border border-slate-200 dark:border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">
                {centralState.response.totalMatches} matches
              </span>
              <span className="text-slate-400">
                out of {centralState.response.totalIndexedPosts} indexed posts
              </span>
              <span className="rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-[11px] font-semibold">
                {centralState.response.tookMs}ms
              </span>
              {centralState.response.fuzzyApplied && (
                <span className="rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5 text-[11px] font-semibold">
                  Fuzzy match
                </span>
              )}
            </div>

            {centralState.response.facets.domains.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400">Domains:</span>
                {centralState.response.facets.domains.slice(0, 4).map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    onClick={() =>
                      updateCentralQuery({
                        domain:
                          centralQuery.domain === d.value ? '' : d.value,
                      })
                    }
                    className={`rounded-full px-2 py-0.5 text-[11px] cursor-pointer ${
                      centralQuery.domain === d.value
                        ? 'bg-[#d93900] text-white'
                        : 'bg-slate-100 dark:bg-[#222830] text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {d.value} ({d.count})
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {mode === 'live' && state.subredditInfo && (
          <section className="rounded-2xl bg-white dark:bg-[#171b20] border border-slate-200 dark:border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold">
                  r/{state.subredditInfo.name}
                </h2>
                {state.subredditInfo.title && (
                  <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    — {state.subredditInfo.title}
                  </span>
                )}
              </div>
              {state.subredditInfo.description && (
                <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-1 mt-0.5">
                  {state.subredditInfo.description}
                </p>
              )}
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300 shrink-0">
              {typeof state.subredditInfo.subscribersCount === 'number' && (
                <span>
                  <strong>
                    {formatCompactNumber(state.subredditInfo.subscribersCount)}
                  </strong>{' '}
                  members
                </span>
              )}
              {typeof state.subredditInfo.activeCount === 'number' && (
                <span>
                  <strong>
                    {formatCompactNumber(state.subredditInfo.activeCount)}
                  </strong>{' '}
                  online
                </span>
              )}
            </div>
          </section>
        )}

        {(mode === 'live' ? state.error : centralState.error) && (
          <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-4 flex items-center justify-between gap-3">
            <p className="text-xs text-rose-700 dark:text-rose-300">
              {mode === 'live' ? state.error : centralState.error}
            </p>
            <button
              type="button"
              onClick={() =>
                mode === 'live'
                  ? refreshFeed()
                  : void runCentralSearch(centralQuery)
              }
              className="rounded-full bg-rose-600 text-white px-3 py-1 text-xs font-semibold cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        <div
          className={`grid gap-4 ${
            selectedPost ? 'grid-cols-1 lg:grid-cols-12' : 'grid-cols-1'
          }`}
        >
          <main
            className={`space-y-3 ${
              selectedPost ? 'lg:col-span-7' : 'col-span-1'
            }`}
          >
            {(mode === 'live' ? state.loading : centralState.loading) && (
              <div className="space-y-3">
                {[0, 1, 2, 3, 4].map((idx) => (
                  <div
                    key={idx}
                    className="h-28 rounded-2xl bg-white dark:bg-[#171b20] border border-slate-200 dark:border-slate-800 animate-pulse"
                  />
                ))}
              </div>
            )}

            {mode === 'search' &&
              !centralState.loading &&
              searchResults.map((item) => (
                <PostCard
                  key={item.post.id}
                  post={item.post}
                  highlightedTitle={item.highlightedTitle}
                  snippet={item.snippet}
                  relevanceScore={item.relevanceScore}
                  selected={selectedPost?.id === item.post.id}
                  onSelect={handleSelectPost}
                  onOpenReddit={handleOpenReddit}
                  onCopyLink={handleCopyLink}
                  onSwitchSubreddit={handleSwitchSubreddit}
                />
              ))}

            {mode === 'search' &&
              !centralState.loading &&
              searchResults.length === 0 && (
                <div className="rounded-2xl bg-white dark:bg-[#171b20] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
                  <p className="text-sm font-semibold">
                    No matching posts in central index
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Click Sync Monitor to pull fresh posts from monitored
                    subreddits or adjust your query filters.
                  </p>
                </div>
              )}

            {mode === 'live' &&
              !state.loading &&
              state.posts.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  selected={selectedPost?.id === post.id}
                  onSelect={handleSelectPost}
                  onOpenReddit={handleOpenReddit}
                  onCopyLink={handleCopyLink}
                  onSwitchSubreddit={handleSwitchSubreddit}
                />
              ))}

            {mode === 'live' &&
              !state.loading &&
              state.posts.length === 0 &&
              !state.error && (
                <div className="rounded-2xl bg-white dark:bg-[#171b20] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
                  <p className="text-sm font-semibold">No posts found</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Try another subreddit, sort mode, or clear the search
                    filter.
                  </p>
                </div>
              )}

            {mode === 'live' && !state.loading && state.hasMore && (
              <div className="flex justify-center pt-2 pb-4">
                <button
                  type="button"
                  onClick={loadMore}
                  disabled={state.loadingMore}
                  className="rounded-full bg-white dark:bg-[#171b20] border border-slate-300 dark:border-slate-700 hover:border-[#d93900] px-6 py-2 text-xs font-semibold cursor-pointer transition-colors disabled:opacity-50"
                >
                  {state.loadingMore ? 'Loading more...' : 'Load More Posts'}
                </button>
              </div>
            )}
          </main>

          {selectedPost && (
            <aside className="lg:col-span-5">
              <div className="sticky top-4 rounded-2xl bg-white dark:bg-[#171b20] border border-slate-200 dark:border-slate-800 p-4 space-y-4 max-h-[82vh] overflow-y-auto">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      r/{selectedPost.subredditName} • u/
                      {selectedPost.authorName} •{' '}
                      {formatRelativeTime(selectedPost.createdAt)}
                    </div>
                    <h2 className="text-base font-bold leading-snug">
                      {selectedPost.title}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedPost(null)}
                    className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                  >
                    Close
                  </button>
                </div>

                {selectedPost.previewImageUrl && (
                  <img
                    src={selectedPost.previewImageUrl}
                    alt={selectedPost.title}
                    className="w-full max-h-64 object-cover rounded-xl border border-slate-200 dark:border-slate-800"
                  />
                )}

                {selectedPost.body && selectedPost.body.trim().length > 0 && (
                  <div className="rounded-xl bg-slate-50 dark:bg-[#101418] p-3 text-xs leading-relaxed text-slate-700 dark:text-slate-200 whitespace-pre-wrap">
                    {selectedPost.body}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleOpenReddit(selectedPost.permalink)}
                    className="rounded-full bg-[#d93900] hover:bg-[#b83000] text-white px-3.5 py-1.5 text-xs font-semibold cursor-pointer transition-colors"
                  >
                    View Thread on Reddit ↗
                  </button>
                  {!selectedPost.isSelf && (
                    <button
                      type="button"
                      onClick={() => navigateTo(selectedPost.url)}
                      className="rounded-full border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-semibold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Open Source Link ↗
                    </button>
                  )}
                </div>

                <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Top Comments (
                      {formatCompactNumber(selectedPost.numberOfComments)})
                    </h3>
                    <button
                      type="button"
                      onClick={() => void loadComments(selectedPost.id, true)}
                      className="text-[11px] font-semibold text-[#d93900] cursor-pointer hover:underline"
                    >
                      Reload
                    </button>
                  </div>

                  {commentsLoadingPostId === selectedPost.id && (
                    <div className="space-y-2">
                      {[0, 1, 2].map((idx) => (
                        <div
                          key={idx}
                          className="h-14 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse"
                        />
                      ))}
                    </div>
                  )}

                  {commentsError && (
                    <p className="text-xs text-rose-500">{commentsError}</p>
                  )}

                  {commentsLoadingPostId !== selectedPost.id &&
                    activeComments.length === 0 &&
                    !commentsError && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No comments loaded yet.
                      </p>
                    )}

                  {commentsLoadingPostId !== selectedPost.id &&
                    activeComments.map((comment) => (
                      <div
                        key={comment.id}
                        className="rounded-xl bg-slate-50 dark:bg-[#101418] border border-slate-200/70 dark:border-slate-800 p-3 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="font-semibold text-slate-700 dark:text-slate-200">
                            u/{comment.authorName}
                            {comment.distinguishedBy
                              ? ` (${comment.distinguishedBy})`
                              : ''}
                          </span>
                          <span>
                            ▲ {formatCompactNumber(comment.score)} •{' '}
                            {formatRelativeTime(comment.createdAt)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words">
                          {comment.body}
                        </p>
                      </div>
                    ))}
                </div>
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
