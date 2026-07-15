/**
 * DOM helpers: crest chip + friend-challenge row for splash / Result overlays.
 */
import { formatRenownScore, friendChallengeLine, type SnooCrest } from "../../shared/crest";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function crestChipHtml(crest: SnooCrest): string {
  const face = crest.snoovatarUrl
    ? `<img class="crest-face" src="${esc(crest.snoovatarUrl)}" width="28" height="28" alt="" />`
    : `<span class="crest-face crest-face--fallback" aria-hidden="true">u/</span>`;
  const age =
    crest.accountAgeYears > 0 ? `<span class="crest-age">${crest.accountAgeYears}y</span>` : "";
  return `
    <div class="crest-chip crest-chip--${esc(crest.renown)}" title="Your Reddit renown">
      ${face}
      <div class="crest-meta">
        <span class="crest-user">u/${esc(crest.username)}</span>
        <span class="crest-renown">${esc(crest.renownLabel)} · ${formatRenownScore(crest.totalKarma)}${age ? " · " : ""}${age}</span>
      </div>
    </div>
  `;
}

export function friendChallengeHtml(placeholder: string, submitLabel = "DARE"): string {
  return `
    <form class="friend-challenge" data-friend-challenge>
      <label class="friend-challenge-label" for="friend-u">Challenge a friend</label>
      <div class="friend-challenge-row">
        <span class="friend-u-prefix">u/</span>
        <input id="friend-u" class="friend-u-input" name="friend" type="text" autocomplete="off" maxlength="32" placeholder="${esc(placeholder)}" />
        <button type="submit" class="friend-go">${esc(submitLabel)}</button>
      </div>
      <p class="friend-challenge-status" data-friend-status hidden></p>
    </form>
  `;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    console.error("[crestUi] clipboard failed:", err);
  }
  return false;
}

export function wireFriendChallenge(
  root: ParentNode,
  opts: {
    game: string;
    challenger: string;
    hookFor: (target: string) => string;
    /** Prefer server POST /api/challenge so the dare can land as a feed comment. */
    useServer?: boolean;
    onResolved?: (target: string, text: string, posted: boolean) => void;
  }
): void {
  const form = root.querySelector<HTMLFormElement>("[data-friend-challenge]");
  if (!form) return;
  const status = form.querySelector<HTMLElement>("[data-friend-status]");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = form.querySelector<HTMLInputElement>("input[name=friend]");
    const raw = (input?.value ?? "").trim().replace(/^u\//i, "");
    if (!raw || !/^[A-Za-z0-9_-]{2,32}$/.test(raw)) {
      if (status) {
        status.hidden = false;
        status.textContent = "Enter a real Reddit username";
      }
      return;
    }
    const localText = friendChallengeLine({
      game: opts.game,
      challenger: opts.challenger,
      target: raw,
      hook: opts.hookFor(raw),
    });
    void (async () => {
      let text = localText;
      let posted = false;
      if (opts.useServer !== false) {
        try {
          const res = await fetch("/api/challenge", {
            method: "POST",
            headers: { "Content-Type": "application/json", accept: "application/json" },
            body: JSON.stringify({ targetUsername: raw }),
          });
          if (res.ok) {
            const data = (await res.json()) as { text?: string; commentId?: string | null };
            if (data.text) text = data.text;
            posted = !!data.commentId;
          }
        } catch (err) {
          console.error("[crestUi] /api/challenge failed:", err);
        }
      }
      const ok = await copyText(text);
      if (status) {
        status.hidden = false;
        if (posted) {
          status.textContent = `Challenge posted + copied for u/${raw}.`;
        } else if (ok) {
          status.textContent = `Challenge for u/${raw} copied. Paste it in chat or a comment.`;
        } else {
          status.textContent = text;
        }
      }
      opts.onResolved?.(raw, text, posted);
    })();
  });
}
