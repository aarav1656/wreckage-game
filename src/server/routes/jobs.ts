/**
 * WRECKAGE — scheduler target (spec §10). Cron `"0 0 * * *"` (midnight UTC)
 * hits this endpoint: generates tomorrow's building + footprint + teaser
 * silhouette, and archives yesterday's daily leaderboard into a lightweight
 * history summary before that sorted set ages out.
 */
import { Hono } from "hono";
import { rotateBuilding } from "../core/dailyBuilding";
import type { RotateBuildingResponse } from "../../shared/contract";

export const jobs = new Hono();

jobs.post("/rotate-building", async (c) => {
  const result = await rotateBuilding();
  const body: RotateBuildingResponse = {
    ok: true,
    rotatedDate: result.rotatedDate,
    nextDate: result.nextDate,
    archivedParticipants: result.archivedParticipants,
  };
  return c.json(body);
});
