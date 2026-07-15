import { Hono } from "hono";
import { context } from "@devvit/web/server";
import { createPost } from "../core/post";

/** Local shape — wreckage @devvit/web/shared type graph is incomplete in this install. */
type UiResponse = { navigateTo?: string; showToast?: string };

export const menu = new Hono();

menu.post("/post-create", async (c) => {
  try {
    const post = await createPost();

    return c.json(
      {
        navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${post.id}`,
      } satisfies UiResponse,
      200
    );
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json(
      {
        showToast: "Failed to create post",
      } satisfies UiResponse,
      400
    );
  }
});
