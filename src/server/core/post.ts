import { context, reddit } from "@devvit/web/server";

/** Human title only. Never templates like <% name %>. */
export const SIEGE_POST_TITLE = "SIEGE: raid a keep, then build yours so friends can raid you";

export const createPost = async () => {
  const subredditName = context.subredditName;
  if (!subredditName) {
    throw new Error("createPost: missing context.subredditName");
  }
  // Docs require subredditName + entry; missing these has produced blank/template titles.
  return await reddit.submitCustomPost({
    title: SIEGE_POST_TITLE,
    entry: "default",
    subredditName,
    textFallback: {
      text: "SIEGE: open this post to raid a keep. Build yours so friends can raid you overnight.",
    },
  });
};
