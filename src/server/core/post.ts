import { reddit } from '@devvit/web/server';

export const createPost = async () => {
  return await reddit.submitCustomPost({
    title: 'SIEGE — a gem sits undefended. Can you raid the keep?',
  });
};
