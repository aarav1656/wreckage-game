/**
 * WRECKAGE — client API layer. Talks to the Hono server (spec §9) over
 * /api/*. All shapes reuse the frozen shared contract/domain types.
 */
import type {
  ChallengeRequestBody,
  ChallengeResponseBody,
  DetonateRequestBody,
  DetonateResponseBody,
  InitResponse,
  LeaderboardResponse,
  ReplayResponse,
  ShareRequestBody,
  ShareResponse,
} from "../../shared/contract";
import type { LeaderboardScope } from "../../shared/types";

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`${path} -> HTTP ${res.status} ${detail}`.trim());
  }
  return (await res.json()) as T;
}

export const api = {
  init(): Promise<InitResponse> {
    return jsonFetch<InitResponse>("/api/init");
  },
  detonate(body: DetonateRequestBody): Promise<DetonateResponseBody> {
    return jsonFetch<DetonateResponseBody>("/api/detonate", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  leaderboard(scope: LeaderboardScope): Promise<LeaderboardResponse> {
    return jsonFetch<LeaderboardResponse>(`/api/leaderboard?scope=${scope}`);
  },
  replay(date: string, userId: string): Promise<ReplayResponse> {
    return jsonFetch<ReplayResponse>(`/api/replay/${encodeURIComponent(date)}/${encodeURIComponent(userId)}`);
  },
  share(body: ShareRequestBody): Promise<ShareResponse> {
    return jsonFetch<ShareResponse>("/api/share", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  challenge(body: ChallengeRequestBody): Promise<ChallengeResponseBody> {
    return jsonFetch<ChallengeResponseBody>("/api/challenge", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  /** Real charge layout from a rival's completed detonation today. */
  ghost(username: string): Promise<{
    ok: true;
    username: string;
    date: string;
    accuracy: number;
    charges: Array<{ x: number; y: number }>;
  }> {
    return jsonFetch(`/api/ghost/${encodeURIComponent(username)}`);
  },
};
