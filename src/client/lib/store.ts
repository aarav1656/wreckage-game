/**
 * WRECKAGE — client-side session state. A single mutable object handed
 * between scenes via `scene.start(key, data)` payloads AND read here for
 * anything that needs to survive a scene restart (e.g. Boot -> BuildingReveal
 * -> ChargePlacement -> Collapse -> Result all need the same `InitResponse`).
 */
import type { InitResponse } from "../../shared/contract";
import type { Charge, ReplayKeyframe } from "../../shared/types";

class Store {
  init: InitResponse | undefined;
  charges: Charge[] = [];
  /** set by Collapse right before POSTing /api/detonate, read by Result */
  lastResult:
    | {
        accuracy: number;
        rank: number;
        replayId: string;
        streak: number;
        attemptsToday: number;
        bestAccuracyEver: number;
      }
    | undefined;
  /** captured during Collapse for the Result scrub bar, without a server round-trip */
  lastKeyframes: ReplayKeyframe[] = [];

  reset(): void {
    this.charges = [];
    this.lastResult = undefined;
    this.lastKeyframes = [];
  }
}

export const store = new Store();
