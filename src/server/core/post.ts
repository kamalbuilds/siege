import { reddit } from '@devvit/web/server';

export const createPost = async () => {
  return await reddit.submitCustomPost({
    title: "SIEGE: raid a keep, then build yours so friends can raid you",
  });
};
