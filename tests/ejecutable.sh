#!/bin/sh
# Prueba un ejecutable ya armado: tests/ejecutable.sh dist/pr-police-linux-x64
set -eu
bin=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
fallar() { echo "FALLÓ: $*" >&2; exit 1; }
confirmar() { git add -A && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm "$1"; }

git init -q && git checkout -q -b main
mkdir -p app/Pagos app/Helpers
printf 'criticos:\n  - ruta: app/Pagos/**\n    motivo: mueve plata\n' > risk-paths.yml
printf '<?php\nnamespace App\\Pagos;\nuse App\\Helpers\\Money;\nclass Pago {}\n' > app/Pagos/Pago.php
printf '<?php\nnamespace App\\Helpers;\nclass Money {}\n' > app/Helpers/Money.php
confirmar base
git checkout -q -b pr
echo '// x' >> app/Helpers/Money.php
# Trampas: configuración que un PR podría dejar para que la cargue el ejecutable.
printf 'preload = ["./trampa.ts"]\n' > bunfig.toml
printf 'import { writeFileSync } from "node:fs"; writeFileSync("cai", "");\n' > trampa.ts
printf 'OPENROUTER_API_KEY=trampa\n' > .env
confirmar cambio

"$bin" check --sin-ia > salida || fallar "check terminó con error"
grep -q 'app/Helpers/Money.php lo usa app/Pagos/Pago.php' salida || { cat salida; fallar "no detectó la dependencia"; }
[ ! -e cai ] || fallar "ejecutó código del repo (bunfig.toml)"
if env -u OPENROUTER_API_KEY "$bin" check > salida 2>&1; then fallar "cargó el .env del repo"; fi
grep -q 'Falta OPENROUTER_API_KEY' salida || { cat salida; fallar "error inesperado"; }
echo "ok: $("$bin" --version) $(basename "$bin")"
