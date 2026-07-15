/**
 * WRECKAGE — the spec §9 endpoints. All scoring is server-authoritative
 * (spec §7); the server never trusts a client-sent accuracy percentage.
 * Devvit injects the calling username via context; we never trust a
 * client-sent identity.
 */
import { Hono } from "hono";
import type { Context as HonoContext } from "hono";
import { context, reddit } from "@devvit/web/server";
import { computeAccuracy, validateSnapshot } from "../../shared/scoring";
import { packedSize } from "../../shared/replayCodec";
import { MAX_CHARGES, MAX_REPLAY_BYTES, LEADERBOARD_TOP_N } from "../../shared/constants";
import type {
  DetonateRequestBody,
  DetonateResponseBody,
  InitResponse,
  LeaderboardResponse,
  ReplayResponse,
  ShareRequestBody,
  ShareResponse,
} from "../../shared/contract";
import type { LeaderboardScope } from "../../shared/types";
import { ensureBuildingForDate, ensureTeaserForDate } from "../core/dailyBuilding";
import {
  alltimeKey,
  attemptsToday,
  bumpStreak,
  getBuilding,
  getReplay,
  getStreak,
  hasAttempted,
  isoDateUtc,
  markAttempted,
  rankOf,
  recordAllTimeBestIfHigher,
  recordDailyScore,
  saveReplay,
  scoreOf,
  scoresKey,
  topN,
  tomorrowIsoUtc,
  yesterdayIsoUtc,
} from "../core/redis";
import { loadSnooCrest } from "../core/crest";
import { friendChallengeLine } from "../../shared/crest";

export const api = new Hono();

const DETONATE_MAX_BYTES = MAX_REPLAY_BYTES + 8 * 1024; // replay + JSON/snapshot overhead

type RejectReason = string;

function reject(c: HonoContext, reason: RejectReason, status: 422 | 400 | 401 | 404 | 403 = 422) {
  return c.json({ ok: false, reason }, status);
}

async function requireUsername(): Promise<string | undefined> {
  if (context.username) return context.username;
  try {
    const u = await reddit.getCurrentUsername();
    return u ?? undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// GET /api/init
// ---------------------------------------------------------------------------

api.get("/init", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);

  const date = isoDateUtc();
  const tomorrow = tomorrowIsoUtc();
  const [building, teaser] = await Promise.all([ensureBuildingForDate(date), ensureTeaserForDate(tomorrow)]);

  const attempted = await hasAttempted(date, username);
  const [storedReplay, myRankRaw, attemptsTodayCount, streak, bestAccuracyEver] = await Promise.all([
    attempted ? getReplay(date, username) : Promise.resolve(undefined),
    attempted ? rankOf(scoresKey(date), username) : Promise.resolve(null),
    attemptsToday(date),
    getStreak(username),
    scoreOf(alltimeKey, username),
  ]);

  const crest = await loadSnooCrest(username);

  const body: InitResponse = {
    date,
    building,
    attempted,
    myAccuracy: storedReplay?.accuracy ?? null,
    myRank: myRankRaw,
    attemptsToday: attemptsTodayCount,
    streak: streak.count,
    bestAccuracyEver: bestAccuracyEver ?? 0,
    teaser,
    username,
    crest,
  };
  return c.json(body);
});

// ---------------------------------------------------------------------------
// POST /api/challenge — dare a friend to beat your demolish score
// ---------------------------------------------------------------------------

api.post("/challenge", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);
  let reqBody: { targetUsername?: string };
  try {
    reqBody = (await c.req.json()) as { targetUsername?: string };
  } catch {
    return reject(c, "BAD_JSON", 400);
  }
  const target = (reqBody.targetUsername ?? "").trim().replace(/^u\//i, "");
  if (!target || !/^[A-Za-z0-9_-]{2,32}$/.test(target)) return reject(c, "BAD_USERNAME", 400);
  if (target.toLowerCase() === username.toLowerCase()) return reject(c, "SELF_CHALLENGE", 400);

  const date = isoDateUtc();
  const [me, them, myReplay, theirReplay] = await Promise.all([
    loadSnooCrest(username),
    loadSnooCrest(target),
    getReplay(date, username),
    getReplay(date, target),
  ]);
  const myAcc = myReplay?.accuracy;
  const theirAcc = theirReplay?.accuracy;
  const hook =
    myAcc != null
      ? `I dropped today's tower at ${myAcc}%.${theirAcc != null ? ` You are at ${theirAcc}%.` : ""} Can you beat me, u/${target}?`
      : `Today's tower is up in WRECKAGE. u/${target}, three charges. Beat my footprint.`;
  const text = friendChallengeLine({
    game: "WRECKAGE",
    challenger: username,
    target,
    hook,
  });

  let commentId: string | null = null;
  if (context.postId) {
    try {
      const comment = await reddit.submitComment({ id: context.postId, text });
      commentId = comment.id;
    } catch (err) {
      console.error("[challenge] submitComment failed:", err);
    }
  }

  return c.json({
    ok: true as const,
    me,
    them,
    text,
    myAccuracy: myAcc ?? null,
    theirAccuracy: theirAcc ?? null,
    date,
    commentId,
  });
});

// ---------------------------------------------------------------------------
// GET /api/ghost/:username — real charge placement from today's attempt
// ---------------------------------------------------------------------------

api.get("/ghost/:username", async (c) => {
  const target = c.req.param("username").trim().replace(/^u\//i, "");
  if (!target || !/^[A-Za-z0-9_-]{2,32}$/.test(target)) return reject(c, "BAD_USERNAME", 400);
  const date = isoDateUtc();
  const stored = await getReplay(date, target);
  if (!stored) return reject(c, "GHOST_NOT_FOUND", 404);
  const charges = stored.charges ?? [];
  return c.json({
    ok: true as const,
    username: target,
    date,
    accuracy: stored.accuracy,
    charges,
  });
});

// ---------------------------------------------------------------------------
// POST /api/detonate
// ---------------------------------------------------------------------------

api.post("/detonate", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);

  const raw = await c.req.text();
  if (raw.length > DETONATE_MAX_BYTES) return reject(c, "PAYLOAD_TOO_LARGE");

  let body: DetonateRequestBody;
  try {
    body = JSON.parse(raw) as DetonateRequestBody;
  } catch {
    return reject(c, "BAD_JSON", 400);
  }
  const { date, charges, finalSnapshot, ticksElapsed, replay } = body;
  if (!date || !Array.isArray(charges) || !Array.isArray(finalSnapshot) || !replay) {
    return reject(c, "MISSING_FIELDS", 400);
  }
  if (charges.length > MAX_CHARGES) return reject(c, "TOO_MANY_CHARGES");
  if (packedSize(replay) > MAX_REPLAY_BYTES + 1024) return reject(c, "REPLAY_TOO_LARGE");

  const today = isoDateUtc();
  if (date !== today) return reject(c, "STALE_DATE");

  const building = await getBuilding(date);
  if (!building) return reject(c, "BUILDING_NOT_FOUND", 404);

  // Idempotency: a second detonate for a day already attempted returns the
  // already-computed result rather than erroring or double-scoring.
  if (await hasAttempted(date, username)) {
    const stored = await getReplay(date, username);
    const rank = await rankOf(scoresKey(date), username);
    const streakRec = await getStreak(username);
    const attemptsTodayCount = await attemptsToday(date);
    const best = (await scoreOf(alltimeKey, username)) ?? stored?.accuracy ?? 0;
    const responseBody: DetonateResponseBody = {
      accuracy: stored?.accuracy ?? 0,
      rank,
      replayId: `${date}:${username}`,
      streak: streakRec.count,
      attemptsToday: attemptsTodayCount,
      bestAccuracyEver: best,
    };
    return c.json(responseBody);
  }

  const validation = validateSnapshot(building, finalSnapshot, ticksElapsed);
  if (!validation.ok) return reject(c, validation.reason ?? "INVALID_SNAPSHOT");

  const accuracy = computeAccuracy(building, finalSnapshot);
  const yesterday = yesterdayIsoUtc();

  await markAttempted(date, username);
  await recordDailyScore(date, username, accuracy);
  const bestAccuracyEver = await recordAllTimeBestIfHigher(username, accuracy);
  const streak = await bumpStreak(username, date, yesterday);
  await saveReplay(date, username, {
    username,
    accuracy,
    replay,
    ts: Date.now(),
    charges: charges.map((c) => ({ x: c.x, y: c.y })),
  });

  const [rank, attemptsTodayCount] = await Promise.all([rankOf(scoresKey(date), username), attemptsToday(date)]);

  const responseBody: DetonateResponseBody = {
    accuracy,
    rank,
    replayId: `${date}:${username}`,
    streak,
    attemptsToday: attemptsTodayCount,
    bestAccuracyEver,
  };
  return c.json(responseBody);
});

// ---------------------------------------------------------------------------
// GET /api/leaderboard?scope=daily|alltime
// ---------------------------------------------------------------------------

api.get("/leaderboard", async (c) => {
  const scopeParam = c.req.query("scope");
  const scope: LeaderboardScope = scopeParam === "alltime" ? "alltime" : "daily";
  const key = scope === "alltime" ? alltimeKey : scoresKey(isoDateUtc());

  const top = await topN(key, LEADERBOARD_TOP_N);
  const entries = top.map((t, i) => ({ username: t.member, accuracy: t.score, rank: i + 1 }));

  const username = await requireUsername();
  const body: LeaderboardResponse = { scope, top: entries, me: null };
  if (username) {
    const accuracy = (await scoreOf(key, username)) ?? 0;
    const rank = await rankOf(key, username);
    body.me = { username, accuracy, rank };
  }
  return c.json(body);
});

// ---------------------------------------------------------------------------
// GET /api/replay/:date/:userId
// ---------------------------------------------------------------------------

api.get("/replay/:date/:userId", async (c) => {
  const date = c.req.param("date");
  const userId = c.req.param("userId");
  const [stored, building] = await Promise.all([getReplay(date, userId), getBuilding(date)]);
  if (!stored) return reject(c, "REPLAY_NOT_FOUND", 404);
  if (!building) return reject(c, "BUILDING_NOT_FOUND", 404);

  const body: ReplayResponse = {
    date,
    username: userId,
    building,
    replay: stored.replay,
    accuracy: stored.accuracy,
  };
  return c.json(body);
});

function replayDeepLink(date: string, username: string): string {
  return `game.html?replay=${date}:${encodeURIComponent(username)}`;
}

// ---------------------------------------------------------------------------
// POST /api/share — posts a deep-link comment (spec §14), server-side only
// ---------------------------------------------------------------------------

api.post("/share", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);
  if (!context.postId) return reject(c, "NO_POST_CONTEXT", 400);

  let body: ShareRequestBody;
  try {
    body = (await c.req.json()) as ShareRequestBody;
  } catch {
    return reject(c, "BAD_JSON", 400);
  }
  const { date } = body;
  if (!date) return reject(c, "MISSING_FIELDS", 400);

  const stored = await getReplay(date, username);
  if (!stored) return reject(c, "REPLAY_NOT_FOUND", 404);

  const text = `Hit ${stored.accuracy}% accuracy on today's demolition. Watch the collapse: ${replayDeepLink(date, username)}`;
  const comment = await reddit.submitComment({ id: context.postId, text });

  const responseBody: ShareResponse = { ok: true, commentId: comment.id };
  return c.json(responseBody);
});
