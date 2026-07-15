/**
 * WRECKAGE — client-side session state. A single mutable object handed
 * between scenes via `scene.start(key, data)` payloads AND read here for
 * anything that needs to survive a scene restart (e.g. Boot -> BuildingReveal
 * -> ChargePlacement -> Collapse -> Result all need the same `InitResponse`).
 */
import type { InitResponse } from "../../shared/contract";
import type { CollapseStyle } from "../../shared/collapseStyle";
import type { Charge, ReplayKeyframe } from "../../shared/types";

class Store {
  init: InitResponse | undefined;
  charges: Charge[] = [];
  /** When set, ChargePlacement draws this player's real charge ghost. */
  beatUsername: string | null = null;
  /** set by Collapse after detonate (or local fallback), read by Result */
  lastResult:
    | {
        accuracy: number;
        rank: number;
        replayId: string;
        streak: number;
        attemptsToday: number;
        bestAccuracyEver: number;
        runAccuracy?: number;
        improved?: boolean;
        previousBest?: number;
        /** True when score is local estimate (server submit failed). */
        localOnly?: boolean;
      }
    | undefined;
  /** captured during Collapse for the Result scrub bar, without a server round-trip */
  lastKeyframes: ReplayKeyframe[] = [];
  /** viral collapse style stamp from the latest run */
  lastCollapseStyle: CollapseStyle | undefined;
  /** settle duration of last collapse (ms), for share/style re-derive */
  lastSettleMs = 0;
  /**
   * Charge budget for this run (true levels on the same daily tower):
   * 3 = Rookie, 2 = Operator, 1 = Master. Default 3.
   */
  chargeBudget = 3;

  reset(): void {
    this.charges = [];
    this.lastResult = undefined;
    this.lastKeyframes = [];
    this.lastCollapseStyle = undefined;
    this.lastSettleMs = 0;
    this.chargeBudget = 3;
  }
}

export const store = new Store();
