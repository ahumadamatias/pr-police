import { execFileSync } from "node:child_process";

import { ErrorDeUso } from "./tipos.js";

const MAX = 512 * 1024 * 1024;

/** Lee un repo siempre desde commits, nunca desde la carpeta de trabajo. */
export class Repo {
  private cache = new Map<string, string | null>();

  constructor(readonly ruta: string) {}

  git(args: string[], input?: string): Buffer {
    return execFileSync("git", ["-C", this.ruta, "-c", "core.quotePath=off", ...args], {
      input,
      maxBuffer: MAX,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }

  texto(args: string[]): string {
    return this.git(args).toString("utf8");
  }

  existe(ref: string): boolean {
    try {
      this.git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  }

  commit(ref: string): string {
    if (!this.existe(ref)) throw new ErrorDeUso(`No encuentro "${ref}" en ${this.ruta}.`);
    return this.texto(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
  }

  ancestroComun(a: string, b: string): string {
    try {
      return this.texto(["merge-base", a, b]).trim();
    } catch {
      throw new ErrorDeUso("No encuentro el punto en común con la rama base. Si el clon es parcial, usá `clone: depth: full`.");
    }
  }

  archivos(commit: string): string[] {
    return this.texto(["ls-tree", "-r", "-z", "--name-only", commit]).split("\0").filter(Boolean);
  }

  leer(commit: string, ruta: string): string | null {
    this.precargar(commit, [ruta]);
    return this.cache.get(`${commit}:${ruta}`) ?? null;
  }

  /** Lee muchos archivos con un solo proceso de git. */
  precargar(commit: string, rutas: string[]): void {
    const faltan = rutas.filter((ruta) => !this.cache.has(`${commit}:${ruta}`));
    // cat-file separa los pedidos por línea: un nombre con salto de línea no se puede pedir.
    for (const ruta of faltan.filter((r) => r.includes("\n"))) this.cache.set(`${commit}:${ruta}`, null);
    const pedibles = faltan.filter((r) => !r.includes("\n"));
    if (pedibles.length === 0) return;

    const salida = this.git(["cat-file", "--batch"], pedibles.map((ruta) => `${commit}:${ruta}\n`).join(""));
    let pos = 0;
    for (const ruta of pedibles) {
      const fin = salida.indexOf(10, pos);
      const cabecera = salida.toString("utf8", pos, fin);
      pos = fin + 1;
      const partes = /^[0-9a-f]+ (\w+) (\d+)$/.exec(cabecera);
      if (!partes) {
        this.cache.set(`${commit}:${ruta}`, null);
        continue;
      }
      const largo = Number(partes[2]);
      this.cache.set(`${commit}:${ruta}`, partes[1] === "blob" ? salida.toString("utf8", pos, pos + largo) : null);
      pos += largo + 1;
    }
  }
}
