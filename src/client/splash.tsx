import './index.css';

import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { context, requestExpandedMode } from '@devvit/web/client';
import type { FeedPostItem, FeedResponse, InitResponse } from '../shared/api';
import { formatCompactNumber, formatRelativeTime } from './utils/format';

type SplashState = {
  subreddit: string;
  posts: FeedPostItem[];
  loading: boolean;
  error: string | null;
};

const isInitResponse = (value: unknown): value is InitResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'init';

const isFeedResponse = (value: unknown): value is FeedResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'feed';

export const Splash = () => {
  const initialSub = context.subredditName ?? 'reddit';
  const [state, setState] = useState<SplashState>({
    subreddit: initialSub,
    posts: [],
    loading: true,
    error: null,
  });

  useEffect(() => {
    const loadPreview = async () => {
      try {
        const initRes = await fetch('/api/init');
        const initJson: unknown = await initRes.json();
        const targetSub = isInitResponse(initJson)
          ? initJson.config.defaultSubreddit
          : initialSub;
        const targetSort = isInitResponse(initJson)
          ? initJson.config.defaultSort
          : 'hot';

        const feedRes = await fetch(
          `/api/feed?subreddit=${encodeURIComponent(targetSub)}&sort=${encodeURIComponent(targetSort)}&limit=5`
        );
        const feedJson: unknown = await feedRes.json();
        if (!feedRes.ok || !isFeedResponse(feedJson)) {
          setState({
            subreddit: targetSub,
            posts: [],
            loading: false,
            error: 'Live preview unavailable right now.',
          });
          return;
        }

        setState({
          subreddit: feedJson.subreddit,
          posts: feedJson.posts.slice(0, 4),
          loading: false,
          error: null,
        });
      } catch {
        setState((prev) => ({
          ...prev,
          loading: false,
          error: 'Could not load feed preview.',
        }));
      }
    };

    void loadPreview();
  }, [initialSub]);

  return (
    <div className="flex flex-col justify-between min-h-screen bg-[#f6f8f9] dark:bg-[#0e1113] text-slate-900 dark:text-slate-100 p-4">
      <div className="space-y-3">
        <header className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#d93900] text-white font-bold text-sm">
              r/
            </span>
            <div className="min-w-0">
              <h1 className="text-sm font-bold truncate">
                Reddit API Feed Puller
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Live stream from r/{state.subreddit}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Devvit API
          </span>
        </header>

        <div className="space-y-2">
          {state.loading && (
            <div className="space-y-2">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="h-16 rounded-xl bg-white dark:bg-[#1a1f24] border border-slate-200 dark:border-slate-800 animate-pulse"
                />
              ))}
            </div>
          )}

          {!state.loading && state.error && (
            <div className="rounded-xl bg-white dark:bg-[#1a1f24] border border-slate-200 dark:border-slate-800 p-4 text-xs text-slate-600 dark:text-slate-300">
              {state.error} Open the Feed Explorer to pull live subreddit posts.
            </div>
          )}

          {!state.loading &&
            !state.error &&
            state.posts.map((post) => (
              <button
                key={post.id}
                type="button"
                onClick={(e) => requestExpandedMode(e.nativeEvent, 'game')}
                className="w-full text-left rounded-xl bg-white dark:bg-[#1a1f24] border border-slate-200 dark:border-slate-800 hover:border-[#d93900]/60 p-3 transition-colors cursor-pointer"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold line-clamp-2 text-slate-900 dark:text-slate-100">
                      {post.title}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>u/{post.authorName}</span>
                      <span>•</span>
                      <span>{formatRelativeTime(post.createdAt)}</span>
                      <span>•</span>
                      <span>{post.domain}</span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-xs font-bold text-[#d93900] dark:text-orange-400">
                      ▲ {formatCompactNumber(post.score)}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {formatCompactNumber(post.numberOfComments)} cmts
                    </div>
                  </div>
                </div>
              </button>
            ))}
        </div>
      </div>

      <div className="pt-3 flex items-center justify-between gap-3">
        <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
          Signed in as {context.username ?? 'guest'}
        </span>
        <button
          type="button"
          className="shrink-0 bg-[#d93900] hover:bg-[#b83000] text-white text-xs font-semibold px-4 py-2 rounded-full transition-colors cursor-pointer"
          onClick={(e) => requestExpandedMode(e.nativeEvent, 'game')}
        >
          Open Feed Explorer
        </button>
      </div>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Splash />
  </StrictMode>
);
