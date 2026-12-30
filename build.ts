/**
 * Arma los ejecutables en dist/, con Node y las dependencias adentro.
 *   npm run build                      el de esta máquina
 *   npm run build -- linux-x64 ...     los que se pidan
 */
import { readFileSync } from "node:fs";

const DESTINOS = {
  "linux-x64": "bun-linux-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
  "linux-x64-musl": "bun-linux-x64-baseline-musl",
  "linux-arm64-musl": "bun-linux-arm64-musl",
  "darwin-x64": "bun-darwin-x64-baseline",
  "darwin-arm64": "bun-darwin-arm64",
} as const;

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
const pedidos = process.argv.slice(2);

for (const nombre of pedidos.length > 0 ? pedidos : [`${process.platform}-${process.arch}`]) {
  const target = DESTINOS[nombre as keyof typeof DESTINOS];
  if (!target) throw new Error(`No conozco "${nombre}". Opciones: ${Object.keys(DESTINOS).join(", ")}`);
  const outfile = `dist/pr-police-${nombre}`;
  await Bun.build({
    entrypoints: ["src/index.ts"],
    define: { PROMPT_INCLUIDO: JSON.stringify(readFileSync("prompt.md", "utf8")), VERSION: JSON.stringify(version) },
    compile: {
      target,
      outfile,
      // Se corre dentro del repo de un PR: nada de esa carpeta puede configurar ni ejecutar código acá.
      autoloadDotenv: false,
      autoloadBunfig: false,
      autoloadTsconfig: false,
      autoloadPackageJson: false,
    },
  });
  console.log(outfile);
}
