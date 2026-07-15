#!/bin/zsh
# One-shot: type-check + commit for friend-dare work. Safe to delete after.
set -euo pipefail
cd "$(dirname "$0")"
npm run type-check
git add \
  src/client/lib/crestUi.ts \
  src/client/lib/net.ts \
  src/client/scenes/Result.ts \
  src/client/splash.ts \
  src/client/splash.html \
  src/client/splash.css \
  src/client/game.css \
  src/shared/contract.ts
git commit -m "$(cat <<'EOF'
feat(wreckage): friend dare on Result and cleaner share CTAs

Restore crest chip + CHALLENGE A FRIEND form (POST /api/challenge) on Result
and splash. POST TO COMMENTS is the sole pulsing primary; DEMOLISH AGAIN is
secondary. Splash spite line when someone ranks above your score overnight.
EOF
)"
rm -f .wreckage-verify.sh
git status
git log -1 --oneline
