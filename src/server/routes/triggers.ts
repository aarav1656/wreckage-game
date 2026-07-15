import { Hono } from "hono";
import { context } from "@devvit/web/server";
import { createPost } from "../core/post";
import { ensureBuildingForDate, ensureTeaserForDate } from "../core/dailyBuilding";
import { isoDateUtc, tomorrowIsoUtc } from "../core/redis";

/** Local shapes — wreckage @devvit/web/shared type graph is incomplete in this install. */
type OnAppInstallRequest = { type?: string };
type TriggerResponse = { status: "success" | "error"; message: string };

export const triggers = new Hono();

triggers.post("/on-app-install", async (c) => {
  try {
    const post = await createPost();
    const input = (await c.req.json()) as OnAppInstallRequest;

    await Promise.all([ensureBuildingForDate(isoDateUtc()), ensureTeaserForDate(tomorrowIsoUtc())]);

    return c.json(
      {
        status: "success" as const,
        message: `Post created in subreddit ${context.subredditName} with id ${post.id} (trigger: ${input.type})`,
      } satisfies TriggerResponse,
      200
    );
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json(
      {
        status: "error" as const,
        message: "Failed to create post",
      } satisfies TriggerResponse,
      400
    );
  }
});
