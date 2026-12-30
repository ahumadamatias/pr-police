#!/bin/sh
# Instala o actualiza pr-police.
#   curl -fsSL https://raw.githubusercontent.com/ahumadamatias/pr-police/main/install.sh | sh
#
# PR_POLICE_VERSION   versión a instalar, como v0.1.0 (por defecto, la última)
# PR_POLICE_DIR       carpeta de destino (por defecto, ~/.local/bin)
set -eu

REPO=https://github.com/ahumadamatias/pr-police

fallar() { echo "pr-police: $*" >&2; exit 1; }

bajar() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -qO "$2" "$1"
  else fallar "hace falta curl o wget."; fi
}

suma() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else fallar "hace falta sha256sum o shasum."; fi
}

instalar() {
  version=${PR_POLICE_VERSION:-latest}
  carpeta=${PR_POLICE_DIR:-$HOME/.local/bin}

  case "$(uname -s)" in
    Linux) sistema=linux ;;
    Darwin) sistema=darwin ;;
    *) fallar "solo hay versiones para Linux y Mac. En Windows, usá WSL." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) cpu=x64 ;;
    arm64 | aarch64) cpu=arm64 ;;
    *) fallar "no hay una versión para $(uname -m)." ;;
  esac
  libc=
  if [ "$sistema" = linux ] && [ -e "/lib/ld-musl-$(uname -m).so.1" ]; then libc=-musl; fi
  archivo="pr-police-$sistema-$cpu$libc.gz"

  if [ "$version" = latest ]; then origen="$REPO/releases/latest/download"
  else origen="$REPO/releases/download/$version"; fi

  mkdir -p "$carpeta"
  # Dentro de la carpeta de destino, para que el reemplazo final sea instantáneo.
  tmp=$(mktemp -d "$carpeta/.pr-police.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' HUP INT TERM

  bajar "$origen/$archivo" "$tmp/$archivo" || fallar "no pude bajar $origen/$archivo"
  bajar "$origen/SHA256SUMS" "$tmp/SHA256SUMS" || fallar "no pude bajar $origen/SHA256SUMS"
  esperada=$(awk -v f="$archivo" '$2 == f { print $1 }' "$tmp/SHA256SUMS")
  [ -n "$esperada" ] && [ "$(suma "$tmp/$archivo")" = "$esperada" ] || fallar "la descarga llegó corrupta. Probá de nuevo."

  gzip -d "$tmp/$archivo"
  nuevo="$tmp/${archivo%.gz}"
  chmod 755 "$nuevo"
  if ! instalada=$("$nuevo" --version); then
    if [ -n "$libc" ]; then fallar "no arranca. En Alpine hace falta: apk add libstdc++ libgcc"; fi
    fallar "el ejecutable no arranca en este sistema."
  fi
  mv -f "$nuevo" "$carpeta/pr-police"

  echo "pr-police $instalada instalado en $carpeta/pr-police"
  command -v git >/dev/null 2>&1 || echo "Falta git: pr-police lo necesita para funcionar."
  case ":$PATH:" in
    *":$carpeta:"*) ;;
    *) echo "Agregá la carpeta a tu PATH: export PATH=\"$carpeta:\$PATH\"" ;;
  esac
}

# En una función, para que una descarga cortada no ejecute medio script.
instalar
