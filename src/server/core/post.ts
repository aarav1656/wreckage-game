import { context, reddit } from "@devvit/web/server";

export const createPost = async () => {
  const subredditName = context.subredditName;
  if (!subredditName) throw new Error("createPost: missing context.subredditName");
  return await reddit.submitCustomPost({
    title: "WRECKAGE: drop today's tower inside the line",
    entry: "default",
    subredditName,
    textFallback: {
      text: "WRECKAGE: place charges, collapse the daily tower, climb the leaderboard.",
    },
  });
};
