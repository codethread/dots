# Antidote must not share a generated loader between homes that share XDG_CACHE_HOME.
# Run: TMPDIR=$PWD/.wip zsh -f tests/zsh/antidote.zsh
set -eu
DOTFILES=${${(%):-%N}:A:h:h:h}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd /

# Shared by every home, as an inherited ZDOTDIR and XDG_CACHE_HOME would be.
mkdir -p "$tmp/zdotdir" "$tmp/cache"
ln -s "$DOTFILES/config/zsh/.zshrc" "$tmp/zdotdir/.zshrc"
print -r -- '~/probe' > "$tmp/zdotdir/.zsh_plugins.txt"

for name in normal temp; do
  mkdir -p "$tmp/$name/probe"
  print -r -- "typeset -g loaded=$name" > "$tmp/$name/probe/probe.plugin.zsh"
done
ln -s "$tmp/temp" "$tmp/temp-link" # like /tmp -> /private/tmp

# Which plugin does a fresh interactive shell load for this HOME?
loaded() {
  env -i PATH="$PATH" TERM=xterm-256color HOMEBREW_PREFIX="$HOMEBREW_PREFIX" \
    DOTFILES="$DOTFILES" ZDOTDIR="$tmp/zdotdir" XDG_CACHE_HOME="$tmp/cache" HOME="$1" \
    script -q /dev/null /bin/zsh -ic 'print -r -- "loaded=$loaded"' </dev/null
}
expect() {
  out=$(loaded "$1")
  [[ $out == *"loaded=$2"* ]] || { print -ru2 -- "FAIL: $1 should load $2, got: $out"; exit 1 }
  print -r -- "ok: $1 loaded $2"
}

expect "$tmp/normal" normal
expect "$tmp/temp-link" temp
mv "$tmp/temp" "$tmp/temp.gone"
expect "$tmp/normal" normal

# The loader lives under the supplied XDG cache, not beside the shared list.
[[ -n $(find "$tmp/cache" -name '*.zsh' -path '*antidote*') ]] || { print -ru2 -- 'FAIL: no loader under XDG_CACHE_HOME'; exit 1 }
