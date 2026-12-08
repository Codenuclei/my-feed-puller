import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import {
  clampLimit,
  normalizeSubredditName,
  parseFeedSort,
  saveFeedConfig,
} from '../core/feed';

type ConfigureFeedFormValues = {
  defaultSubreddit?: string;
  defaultSort?: string | string[];
  defaultLimit?: number;
};

export const forms = new Hono();

forms.post('/configure-feed', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  const body = await c.req.json<ConfigureFeedFormValues>();

  const normalizedSub = normalizeSubredditName(body.defaultSubreddit ?? '');
  if (!normalizedSub) {
    return c.json<UiResponse>(
      {
        showToast: 'Invalid subreddit name. Use 2–21 alphanumeric/underscore chars.',
      },
      400
    );
  }

  const rawSort = Array.isArray(body.defaultSort)
    ? body.defaultSort[0]
    : body.defaultSort;

  const saved = await saveFeedConfig(scopeSubreddit, {
    defaultSubreddit: normalizedSub,
    defaultSort: parseFeedSort(rawSort),
    defaultLimit: clampLimit(body.defaultLimit, 20),
  });

  return c.json<UiResponse>(
    {
      showToast: `Default feed set to r/${saved.defaultSubreddit} (${saved.defaultSort}, ${saved.defaultLimit} posts)`,
    },
    200
  );
});
