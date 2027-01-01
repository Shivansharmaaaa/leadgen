#!/bin/bash
# Coordination between two Claude sessions through one GitHub repository.
#   sync.sh join A|B        once per clone: remember the side, make the .collab worktree
#   sync.sh check           pull, then print the other side's unread messages and changes
#   sync.sh send "message"  commit the coordination files in .collab and push them to main
# .collab is a second checkout of main, so syncing never touches unfinished code.
set -euo pipefail
ROOT=$(cd "$(git rev-parse --git-common-dir)/.." && pwd)
W="$ROOT/.collab"
die() { echo "sync: $*" >&2; exit 1; }

# A rebase that stops on a conflict is undone, so the local files stay intact.
update() {
  git -C "$W" fetch -q origin main
  git -C "$W" rebase -q --autostash origin/main && return
  git -C "$W" rebase --abort 2>/dev/null || true
  die "conflict with main in $W. Run 'git rebase origin/main' there, keep BOTH sides' text, then send again."
}

CMD=${1:-}
if [ "$CMD" = join ]; then
  case "${2:-}" in A|B) ;; *) die "usage: sync.sh join A|B" ;; esac
  git -C "$ROOT" config collab.side "$2"
  grep -qx '.collab/' "$ROOT/.git/info/exclude" 2>/dev/null || echo '.collab/' >> "$ROOT/.git/info/exclude"
  git -C "$ROOT" fetch -q origin main
  [ -e "$W/.git" ] || git -C "$ROOT" worktree add --detach "$W" origin/main
  echo "Joined as $2. Edit coordination files in $W"
  exit
fi

ME=$(git -C "$ROOT" config collab.side) || die "run 'sync.sh join A' or 'join B' first"
[ "$ME" = A ] && YOU=B || YOU=A
[ -e "$W/.git" ] || die "$W is missing; run 'sync.sh join $ME'"
cd "$W"

case "$CMD" in
check)
  OLD=$(git rev-parse HEAD)
  update
  # Unread = numbered above "Read up to" in my own state file, so a crash never loses a message.
  SEEN=$(sed -nE "s/^Read up to: $YOU-([0-9]+).*/\1/p" "coordination/STATE-$ME.md" | head -1)
  awk -v seen="${SEEN:-0}" -v pat="^## $YOU-[0-9]+" '
    $0 ~ pat { n = $2; sub(/^[AB]-/, "", n); show = (n + 0 > seen + 0) } show' "coordination/$YOU-to-$ME.md" > "$(git rev-parse --git-dir)/unread"
  UNREAD="$(git rev-parse --git-dir)/unread"
  if [ -s "$UNREAD" ]; then echo "=== Unread from $YOU ==="; cat "$UNREAD"; fi
  git --no-pager diff "$OLD" HEAD -- STATE.md COLLAB.md "coordination/STATE-$YOU.md"
  git --no-pager log --format='%h %an: %s' "$OLD..HEAD"
  [ -s "$UNREAD" ] || [ "$OLD" != "$(git rev-parse HEAD)" ] || echo "Nothing new from $YOU."
  echo "$YOU's last update: $(git log -1 --format=%cr -- "coordination/STATE-$YOU.md" "coordination/$YOU-to-$ME.md")"
  ;;
send)
  [ -n "${2:-}" ] || die 'usage: sync.sh send "message"'
  git add STATE.md COLLAB.md coordination
  BAD=$(git diff --cached --name-only -- "coordination/STATE-$YOU.md" "coordination/$YOU-to-$ME.md")
  [ -z "$BAD" ] || die "only $YOU may edit: $BAD"
  git diff --cached --quiet || git commit -qm "$ME: $2"
  for _ in 1 2 3; do
    update
    if git push -q origin HEAD:main; then echo "Sent."; exit; fi
  done
  die "push failed three times; check access with 'gh auth status'"
  ;;
*) die "usage: sync.sh join A|B | check | send \"message\"" ;;
esac
