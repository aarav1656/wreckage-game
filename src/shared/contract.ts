/**
 * WRECKAGE — client<->server API envelope. CONTRACT FILE (spec §9). Both
 * sides import from here; neither may redefine these shapes locally.
 */
import type {
  Building,
  BodySnapshot,
  Charge,
  LeaderboardRow,
  LeaderboardScope,
  PackedReplay,
  TeaserSilhouette,
} from "./types";

// ---------------------------------------------------------------------------
// GET /api/init
// ---------------------------------------------------------------------------

export interface InitResponse {
  date: string;
  building: Building;
  attempted: boolean;
  myAccuracy: number | null;
  myRank: number | null;
  attemptsToday: number;
  streak: number;
  bestAccuracyEver: number;
  teaser: TeaserSilhouette | null;
  username: string;
  /** Live Reddit identity (snoovatar + renown). */
  crest?: import("./crest").SnooCrest;
}

// ---------------------------------------------------------------------------
// POST /api/detonate
// ---------------------------------------------------------------------------

export interface DetonateRequestBody {
  date: string;
  charges: Charge[];
  finalSnapshot: BodySnapshot[];
  ticksElapsed: number;
  replay: PackedReplay;
}

export interface DetonateResponseBody {
  /** Best-of-day accuracy (what ranks you). */
  accuracy: number;
  rank: number;
  replayId: string;
  streak: number;
  attemptsToday: number;
  bestAccuracyEver: number;
  /** This run's raw accuracy (may be lower than best-of-day). */
  runAccuracy?: number;
  /** True when this run raised today's best. */
  improved?: boolean;
  previousBest?: number;
}

export type ApiErrorBody = {
  ok: false;
  reason: string;
};

// ---------------------------------------------------------------------------
// GET /api/leaderboard
// ---------------------------------------------------------------------------

export interface LeaderboardResponse {
  scope: LeaderboardScope;
  top: LeaderboardRow[];
  me: LeaderboardRow | null;
}

// ---------------------------------------------------------------------------
// GET /api/replay/:date/:userId
// ---------------------------------------------------------------------------

export interface ReplayResponse {
  date: string;
  username: string;
  building: Building;
  replay: PackedReplay;
  accuracy: number;
}

// ---------------------------------------------------------------------------
// POST /api/share — posts a comment linking a deep-link replay (spec §14)
// ---------------------------------------------------------------------------

export interface ShareRequestBody {
  date: string;
  replayId: string;
  accuracy: number;
}

export interface ShareResponse {
  ok: true;
  commentId: string;
}

// ---------------------------------------------------------------------------
// POST /api/challenge — dare a friend (comment + copy text)
// ---------------------------------------------------------------------------

export interface ChallengeRequestBody {
  targetUsername: string;
}

export interface ChallengeResponseBody {
  ok: true;
  me: import("./crest").SnooCrest;
  them: import("./crest").SnooCrest;
  text: string;
  myAccuracy: number | null;
  theirAccuracy: number | null;
  date: string;
  commentId: string | null;
}

// ---------------------------------------------------------------------------
// POST /internal/jobs/rotate-building
// ---------------------------------------------------------------------------

export interface RotateBuildingResponse {
  ok: true;
  rotatedDate: string;
  nextDate: string;
  archivedParticipants: number;
}
