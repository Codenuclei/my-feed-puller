import { Hono } from 'hono';
import { context } from '@devvit/web/server';
import { syncMonitoredSubreddits } from '../core/monitor';

export const cron = new Hono();

cron.post('/sync-monitored', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  try {
    const summary = await syncMonitoredSubreddits(scopeSubreddit);
    return c.json({ status: 'ok', ...summary }, 200);
  } catch (error) {
    console.error('Scheduled monitor sync failed:', error);
    return c.json(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Sync failed',
      },
      500
    );
  }
});
