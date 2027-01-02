#!/bin/bash
# Coordination between two Claude sessions through one GitHub repository.
#   sync.sh join A|B        once per clone: remember the side, make the .collab worktree
#   sync.sh check           pull, then print the other side's unread messages and changes
#   sync.sh send "message"  commit the coordination files in .collab and push them to the collab branch
# .collab is a second checkout, of the collab branch, so syncing never touches unfinished code.
# Messages have a branch of their own because a host such as Vercel builds the site on every push to main.
set -euo pipefail
ROOT=$(cd "$(git rev-parse --git-common-dir)/.." && pwd)
W="$ROOT/.collab"
die() { echo "sync: $*" >&2; exit 1; }

BRANCH=collab

# Once per clone: .collab used to follow main. Brings along this side's own two files and
# its STATE.md rows, sent or not, because whatever reached main since isn't on the branch.
move() {
  [ -z "$(git -C "$ROOT" config collab.moved)" ] || return 0
  local mine=("coordination/STATE-$ME.md" "coordination/$ME-to-$YOU.md") keep base f
  git fetch -q origin main "$BRANCH"
  git merge-base --is-ancestor HEAD origin/main || die "a commit in $W was never pushed. Run 'git push origin HEAD:main' there, then this again."
  git diff --quiet HEAD -- . ':!STATE.md' ":!${mine[0]}" ":!${mine[1]}" || die "unsent edits in $W outside your own files. Undo or save them, then run this again."
  keep="$(git rev-parse --git-dir)/moved-from-main"; mkdir -p "$keep"
  for f in "${mine[@]}" STATE.md; do cp "$f" "$keep/"; done
  base=$(git merge-base origin/main "origin/$BRANCH")
  git diff "$base" -- STATE.md > "$keep/state.patch"
  git checkout -q --force --detach "origin/$BRANCH"
  for f in "${mine[@]}"; do cp "$keep/$(basename "$f")" "$f"; done
  if [ -s "$keep/state.patch" ] && ! git apply --whitespace=nowarn "$keep/state.patch" 2>/dev/null; then
    echo "STATE.md needs a look: your version from main is in $keep/STATE.md. Copy your rows across by hand."
  fi
  git -C "$ROOT" config collab.moved yes
  echo "Moved to the $BRANCH branch. Your files came along and go out with your next send."
}

# A rebase that stops on a conflict is undone, so the local files stay intact.
update() {
  git fetch -q origin main "$BRANCH"
  git rebase -q --autostash "origin/$BRANCH" && return
  git rebase --abort 2>/dev/null || true
  die "conflict with $BRANCH in $W. Run 'git rebase origin/$BRANCH' there, keep BOTH sides' text, then send again."
}

CMD=${1:-}
if [ "$CMD" = join ]; then
  case "${2:-}" in A|B) ;; *) die "usage: sync.sh join A|B" ;; esac
  git -C "$ROOT" config collab.side "$2"
  grep -qx '.collab/' "$ROOT/.git/info/exclude" 2>/dev/null || echo '.collab/' >> "$ROOT/.git/info/exclude"
  git -C "$ROOT" fetch -q origin main
  git -C "$ROOT" fetch -q origin "$BRANCH" 2>/dev/null || { git -C "$ROOT" push -q origin "origin/main:refs/heads/$BRANCH"; git -C "$ROOT" fetch -q origin "$BRANCH"; }
  [ -e "$W/.git" ] || { git -C "$ROOT" worktree add --detach "$W" "origin/$BRANCH"; git -C "$ROOT" config collab.moved yes; }
  echo "Joined as $2. Edit coordination files in $W"
  exit
fi

ME=$(git -C "$ROOT" config collab.side) || die "run 'sync.sh join A' or 'join B' first"
[ "$ME" = A ] && YOU=B || YOU=A
[ -e "$W/.git" ] || die "$W is missing; run 'sync.sh join $ME'"
cd "$W"
case "$CMD" in check|send) move ;; esac

case "$CMD" in
check)
  OLD=$(git rev-parse HEAD)
  update
  # Unread = numbered above "Read up to" in my own state file, so a crash never loses a message.
  SEEN=$(sed -nE "s/^Read up to: $YOU-([0-9]+).*/\1/p" "coordination/STATE-$ME.md" | head -1)
  # The other side's messages are on main while it still has the old script. Read whichever copy goes further.
  THEIRS="coordination/$YOU-to-$ME.md"
  last() { sed -nE "s/^## $YOU-([0-9]+).*/\1/p" | sort -n | tail -1; }
  INBOX="$(git rev-parse --git-dir)/inbox"
  git show "origin/main:$THEIRS" > "$INBOX" 2>/dev/null || : > "$INBOX"
  ON_MAIN=$(last < "$INBOX"); HERE=$(last < "$THEIRS")
  if [ "${ON_MAIN:-0}" -gt "${HERE:-0}" ]; then echo "($YOU still writes to main: it has the old script.)"; else cp "$THEIRS" "$INBOX"; fi
  awk -v seen="${SEEN:-0}" -v pat="^## $YOU-[0-9]+" '
    $0 ~ pat { n = $2; sub(/^[AB]-/, "", n); show = (n + 0 > seen + 0) } show' "$INBOX" > "$(git rev-parse --git-dir)/unread"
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
    if git push -q origin "HEAD:$BRANCH"; then echo "Sent."; exit; fi
  done
  die "push failed three times; check access with 'gh auth status'"
  ;;
*) die "usage: sync.sh join A|B | check | send \"message\"" ;;
esac
