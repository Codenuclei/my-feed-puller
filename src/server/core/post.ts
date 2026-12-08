import { context, reddit } from '@devvit/web/server';

export const createPost = async () => {
  const subredditName = context.subredditName ?? 'reddit';
  return await reddit.submitCustomPost({
    subredditName,
    title: `Live Feed Explorer — r/${subredditName}`,
    textFallback: {
      text: `Open this post in the Reddit app or modern Reddit to browse live subreddit feeds via the Devvit Reddit API.`,
    },
  });
};
