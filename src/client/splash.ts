/**
 * WRECKAGE splash card (spec §11). Static DOM, no Phaser (kept fast per
 * AGENTS.md). Industrial blueprint identity: rich bg.jpg cover + logo.png
 * brand mark, silhouette SVG from today's seeded building with crack lines,
 * streak flame, and charge callout. No template Snoo.
 */
import { requestExpandedMode } from "@devvit/web/client";
import { buildingSilhouetteOutline } from "../shared/buildingGen";
import type { InitResponse } from "../shared/contract";
import { api } from "./lib/net";
import { crestChipHtml, friendChallengeHtml, wireFriendChallenge } from "./lib/crestUi";

const svgHost = document.getElementById("silhouette");
const teaserEl = document.getElementById("teaser");
const statsEl = document.getElementById("stats");
const cta = document.getElementById("cta");
const streakEl = document.getElementById("streak");
const chargesLine = document.getElementById("charges-line");
const challengeEl = document.getElementById("challenge");
const crestHost = document.getElementById("crest-host");
const friendHost = document.getElementById("friend-host");

cta?.addEventListener("click", (e: MouseEvent) => {
  requestExpandedMode(e, "game");
});

function crackPaths(outline: { x: number; y: number }[], worldW: number, worldH: number): string {
  if (outline.length < 3) return "";
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of outline) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const cx = (minX + maxX) / 2;
  const h = Math.max(1, maxY - minY);
  // three branching crack polylines from upper mass toward ground
  const cracks: string[] = [];
  const seeds = [
    { x: cx - (maxX - minX) * 0.12, y: minY + h * 0.15 },
    { x: cx + (maxX - minX) * 0.08, y: minY + h * 0.22 },
    { x: cx, y: minY + h * 0.35 },
  ];
  seeds.forEach((s, i) => {
    const pts: string[] = [`${s.x},${s.y}`];
    let x = s.x;
    let y = s.y;
    const steps = 5 + i;
    for (let k = 0; k < steps; k++) {
      x += (i - 1) * 6 + (k % 2 === 0 ? 5 : -7);
      y += h * 0.12;
      x = Math.max(8, Math.min(worldW - 8, x));
      y = Math.min(worldH - 8, y);
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    cracks.push(
      `<polyline class="crack crack-${i}" points="${pts.join(" ")}" fill="none" stroke="#ffb347" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />`
    );
    // branch
    const bx = x + (i === 0 ? -14 : 14);
    const by = y - h * 0.08;
    cracks.push(
      `<polyline class="crack crack-branch" points="${x.toFixed(1)},${y.toFixed(1)} ${bx.toFixed(1)},${by.toFixed(1)}" fill="none" stroke="#c0392b" stroke-width="1.4" stroke-linecap="round" />`
    );
  });
  return cracks.join("\n");
}

function renderSilhouette(outline: { x: number; y: number }[], worldW: number, worldH: number): void {
  if (!svgHost) return;
  const points = outline.map((p) => `${p.x},${p.y}`).join(" ");
  const cracks = crackPaths(outline, worldW, worldH);
  svgHost.innerHTML = `
    <svg viewBox="0 0 ${worldW} ${worldH}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0f2c47"/>
          <stop offset="55%" stop-color="#0a1f33"/>
          <stop offset="100%" stop-color="#061420"/>
        </linearGradient>
        <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#1f5c82" stroke-width="0.6" opacity="0.55"/>
        </pattern>
        <filter id="glow">
          <feGaussianBlur stdDeviation="2.5" result="b"/>
          <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <rect x="0" y="0" width="${worldW}" height="${worldH}" fill="url(#sky)" />
      <rect x="0" y="0" width="${worldW}" height="${worldH}" fill="url(#grid)" />
      <polygon class="building-fill" points="${points}" fill="#5fd4f028" stroke="#5fd4f0" stroke-width="3" filter="url(#glow)" />
      <g class="cracks">${cracks}</g>
    </svg>
  `;
}

function flameForStreak(streak: number): string {
  if (streak <= 0) return "";
  if (streak >= 7) return "🔥🔥🔥";
  if (streak >= 3) return "🔥🔥";
  return "🔥";
}

function mountCrest(data: InitResponse): void {
  if (!crestHost || !data.crest) return;
  crestHost.innerHTML = crestChipHtml(data.crest);
  crestHost.hidden = false;
}

function mountFriendChallenge(data: InitResponse): void {
  if (!friendHost) return;
  // Dare is most useful after a scored run, still available pre-play with a soft hook
  friendHost.innerHTML = friendChallengeHtml("their_username", data.attempted ? "DARE" : "INVITE");
  friendHost.hidden = false;
  const acc = data.myAccuracy;
  wireFriendChallenge(friendHost, {
    game: "WRECKAGE",
    challenger: data.username,
    useServer: true,
    hookFor: (target) =>
      acc != null
        ? `I dropped today's tower at ${acc}%. Can you beat me, u/${target}?`
        : `Today's tower is up in WRECKAGE. u/${target}, three charges. Beat my footprint.`,
  });
}

async function init(): Promise<void> {
  try {
    const data = await api.init();
    const outline = buildingSilhouetteOutline(data.building);
    renderSilhouette(outline, data.building.worldW, data.building.worldH);

    const shapeName =
      data.building.shapeVariant === "rect" ? "rectangular" : data.building.shapeVariant === "L" ? "L-shaped" : "T-shaped";

    if (teaserEl) {
      teaserEl.textContent = data.attempted
        ? `You hit ${data.myAccuracy}% today. ${data.attemptsToday} detonations so far.`
        : `Today: a ${shapeName} tower, ${data.building.floors} floors. Drop it in the target zone.`;
    }

    if (chargesLine) {
      chargesLine.textContent = "3 CHARGES · DROP IT INSIDE THE LINE";
    }

    if (challengeEl) {
      challengeEl.textContent = "3 CHARGES. ONE FOOTPRINT.";
    }

    const flame = flameForStreak(data.streak);
    if (streakEl) {
      if (data.streak > 0) {
        streakEl.innerHTML = `<span class="flame" aria-hidden="true">${flame}</span> <span class="streak-num">${data.streak}-DAY STREAK</span>`;
        streakEl.hidden = false;
      } else {
        streakEl.hidden = true;
      }
    }

    if (statsEl) {
      statsEl.textContent = `Best: ${data.bestAccuracyEver}%  ·  ${data.attemptsToday} detonations today`;
    }

    mountCrest(data);
    mountFriendChallenge(data);

    // FOMO / overnight spite from daily leaderboard
    void hydrateChallengeLine(data);
  } catch (err) {
    console.error("[splash] init failed:", err);
    if (teaserEl) {
      teaserEl.textContent = "Daily demolition. 3 charges. Drop the building inside the target footprint.";
    }
    if (chargesLine) {
      chargesLine.textContent = "3 CHARGES · DROP IT INSIDE THE LINE";
    }
    if (challengeEl) {
      challengeEl.textContent = "3 CHARGES. ONE FOOTPRINT.";
    }
  }
}

/**
 * Prefer overnight spite when the player already scored and someone ranks above them.
 * Else FOMO line from daily board when enough ranked players exist.
 */
async function hydrateChallengeLine(initData: InitResponse): Promise<void> {
  if (!challengeEl) return;
  try {
    const lb = await api.leaderboard("daily");
    const top = lb.top ?? [];
    const meName = initData.username.toLowerCase();

    // Overnight spite: attempted + accuracy, someone above you on the board
    if (initData.attempted && initData.myAccuracy != null && top.length > 0) {
      const myRank = lb.me?.rank ?? initData.myRank;
      let beater = top.find((r) => r.username.toLowerCase() !== meName && r.rank === (myRank ?? 0) - 1);
      if (!beater && myRank != null && myRank > 1) {
        const above = top
          .filter((r) => r.username.toLowerCase() !== meName && r.rank < myRank)
          .sort((a, b) => b.rank - a.rank);
        beater = above[0] ?? top.find((r) => r.username.toLowerCase() !== meName);
      }
      if (!beater && (myRank == null || myRank > 1)) {
        beater = top.find(
          (r) => r.username.toLowerCase() !== meName && r.accuracy > (initData.myAccuracy ?? 0)
        );
      }
      if (beater) {
        challengeEl.textContent = `u/${beater.username} is beating your score`;
        return;
      }
    }

    if (top.length < 5) {
      challengeEl.textContent = "3 CHARGES. ONE FOOTPRINT.";
      return;
    }
    const cracked = top.filter((r) => r.accuracy >= 80).length;
    const pct = Math.round((cracked / top.length) * 100);
    // Keep FOMO even when many crack it: show the hard side of the stat
    if (pct <= 40) {
      challengeEl.textContent = `Only ${pct}% of players cracked 80% today`;
    } else {
      const missPct = Math.max(1, 100 - pct);
      challengeEl.textContent = `${missPct}% still can't crack 80%. Can you?`;
    }
  } catch (err) {
    console.error("[splash] leaderboard challenge line failed:", err);
    challengeEl.textContent = "3 CHARGES. ONE FOOTPRINT.";
  }
}

void init();
