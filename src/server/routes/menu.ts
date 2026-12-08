import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { createPost } from '../core/post';
import { getFeedConfig } from '../core/feed';

export const menu = new Hono();

menu.post('/post-create', async (c) => {
  try {
    const post = await createPost();

    return c.json<UiResponse>(
      {
        navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${post.id}`,
      },
      200
    );
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json<UiResponse>(
      {
        showToast: 'Failed to create Feed Explorer post',
      },
      400
    );
  }
});

menu.post('/configure-feed', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  const current = await getFeedConfig(scopeSubreddit);

  return c.json<UiResponse>(
    {
      showForm: {
        name: 'configureFeedForm',
        form: {
          title: 'Configure Default Feed',
          description:
            'Choose which subreddit and sort mode load by default in Feed Explorer posts.',
          fields: [
            {
              name: 'defaultSubreddit',
              label: 'Default Subreddit (without r/)',
              type: 'string',
              defaultValue: current.defaultSubreddit,
              required: true,
            },
            {
              name: 'defaultSort',
              label: 'Default Sort Mode',
              type: 'select',
              options: [
                { label: 'Hot', value: 'hot' },
                { label: 'New', value: 'new' },
                { label: 'Top', value: 'top' },
                { label: 'Rising', value: 'rising' },
                { label: 'Controversial', value: 'controversial' },
              ],
              defaultValue: [current.defaultSort],
            },
            {
              name: 'defaultLimit',
              label: 'Posts per Fetch (5–50)',
              type: 'number',
              defaultValue: current.defaultLimit,
            },
          ],
        },
      },
    },
    200
  );
});
