/**
 * SnooCrest — Reddit identity as social proof, not a karma theme.
 */

export type RenownTier = "newcomer" | "regular" | "veteran" | "legend";

export interface SnooCrest {
  username: string;
  totalKarma: number;
  linkKarma: number;
  commentKarma: number;
  accountAgeYears: number;
  snoovatarUrl: string | null;
  renown: RenownTier;
  renownLabel: string;
}

export function renownFrom(totalKarma: number, accountAgeYears: number): RenownTier {
  if (totalKarma >= 100_000 || accountAgeYears >= 10) return "legend";
  if (totalKarma >= 10_000 || accountAgeYears >= 5) return "veteran";
  if (totalKarma >= 1_000 || accountAgeYears >= 1) return "regular";
  return "newcomer";
}

export function renownLabel(tier: RenownTier): string {
  switch (tier) {
    case "legend":
      return "Legend";
    case "veteran":
      return "Veteran";
    case "regular":
      return "Regular";
    default:
      return "Newcomer";
  }
}

export function formatRenownScore(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n < 1000) return String(Math.floor(n));
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k >= 10 ? Math.round(k) : Math.round(k * 10) / 10}k`;
  }
  const m = n / 1_000_000;
  return `${m >= 10 ? Math.round(m) : Math.round(m * 10) / 10}m`;
}

export function fallbackCrest(username: string): SnooCrest {
  return {
    username,
    totalKarma: 0,
    linkKarma: 0,
    commentKarma: 0,
    accountAgeYears: 0,
    snoovatarUrl: null,
    renown: "newcomer",
    renownLabel: "Newcomer",
  };
}

export function friendChallengeLine(opts: {
  game: string;
  challenger: string;
  target?: string;
  hook: string;
}): string {
  const who = opts.target ? `u/${opts.challenger} → u/${opts.target}` : `u/${opts.challenger}`;
  return `${who}: ${opts.hook} Play ${opts.game} on Reddit.`;
}
