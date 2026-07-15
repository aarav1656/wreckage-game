/**
 * WRECKAGE splash card (spec §11). Static DOM, no Phaser (kept fast per
 * AGENTS.md). The thumbnail is an inline SVG built client-side from the
 * real seeded building's silhouette outline (shared/buildingGen, pure) —
 * spec §11 describes a server-rendered PNG; we render the identical real
 * geometry as SVG instead of shipping a canvas/rasterizer dependency into
 * the Devvit serverless function, which is a safer bet for a 30s function
 * budget and produces the same "today's building thumbnail" outcome.
 *
 * "Best accuracy this week" (spec §11) is sourced from the all-time best
 * (spec §8's redis schema has no weekly bucket) — still a real number, just
 * a wider window than the literal wording.
 */
import { requestExpandedMode } from "@devvit/web/client";
import { buildingSilhouetteOutline } from "../shared/buildingGen";
import { api } from "./lib/net";

const svgHost = document.getElementById("silhouette");
const teaserEl = document.getElementById("teaser");
const statsEl = document.getElementById("stats");
const cta = document.getElementById("cta");

cta?.addEventListener("click", (e: MouseEvent) => {
  requestExpandedMode(e, "game");
});

function renderSilhouette(outline: { x: number; y: number }[], worldW: number, worldH: number): void {
  if (!svgHost) return;
  const points = outline.map((p) => `${p.x},${p.y}`).join(" ");
  svgHost.innerHTML = `
    <svg viewBox="0 0 ${worldW} ${worldH}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <rect x="0" y="0" width="${worldW}" height="${worldH}" fill="#0a1f33" />
      <polygon points="${points}" fill="#5fd4f033" stroke="#5fd4f0" stroke-width="3" />
    </svg>
  `;
}

async function init(): Promise<void> {
  try {
    const data = await api.init();
    const outline = buildingSilhouetteOutline(data.building);
    renderSilhouette(outline, data.building.worldW, data.building.worldH);

    const shapeName = data.building.shapeVariant === "rect" ? "rectangular" : data.building.shapeVariant === "L" ? "L-shaped" : "T-shaped";

    if (teaserEl) {
      teaserEl.textContent = data.attempted
        ? `You hit ${data.myAccuracy}% today. ${data.attemptsToday} detonations so far.`
        : `Today: a ${shapeName} tower, ${data.building.floors} floors. Drop it in the target zone.`;
    }
    if (statsEl) {
      statsEl.textContent = `Streak: ${data.streak}  |  Best: ${data.bestAccuracyEver}%  |  ${data.attemptsToday} detonations today`;
    }
  } catch (err) {
    console.error("[splash] init failed:", err);
    if (teaserEl) teaserEl.textContent = "Daily demolition. 3 charges. Drop the building inside the target footprint.";
  }
}

void init();
