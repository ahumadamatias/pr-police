import type { Repo } from "./git.js";

export type Cambio = {
  ruta: string;
  /** Ruta anterior, si el archivo se movió. */
  antes?: string;
  tipo: "agregado" | "modificado" | "borrado" | "movido";
  /** Git no muestra su contenido en el diff. */
  binario: boolean;
};

export type Diff = { desde: string; hasta: string; cambios: Cambio[] };

// Un PR no puede esconder cambios configurando un diff propio en .gitattributes.
const SEGURO = ["--no-ext-diff", "--no-textconv", "--no-color"];

export function obtenerDiff(repo: Repo, base: string, head: string): Diff {
  const hasta = repo.commit(head);
  const desde = repo.ancestroComun(repo.commit(base), hasta);

  const binarios = new Set<string>();
  for (const linea of repo.texto(["diff", ...SEGURO, "--no-renames", "--numstat", "-z", desde, hasta]).split("\0")) {
    const partes = /^-\t-\t([\s\S]+)$/.exec(linea);
    if (partes) binarios.add(partes[1]!);
  }

  const campos = repo.texto(["diff", ...SEGURO, "-M", "--name-status", "-z", desde, hasta]).split("\0");
  const cambios: Cambio[] = [];
  for (let i = 0; i < campos.length && campos[i]; ) {
    const estado = campos[i++]!;
    if (estado.startsWith("R")) {
      const antes = campos[i++]!;
      const ruta = campos[i++]!;
      cambios.push({ ruta, antes, tipo: "movido", binario: binarios.has(ruta) });
      continue;
    }
    const ruta = campos[i++]!;
    const tipo = estado === "A" ? "agregado" : estado === "D" ? "borrado" : "modificado";
    cambios.push({ ruta, tipo, binario: binarios.has(ruta) });
  }

  return { desde, hasta, cambios };
}

export function textoDelDiff(repo: Repo, diff: Diff, excluir: string[]): string {
  const fuera = excluir.map((ruta) => `:(exclude,literal,top)${ruta}`);
  return repo.texto(["diff", ...SEGURO, "-M", diff.desde, diff.hasta, "--", ":(top)", ...fuera]);
}

/** Todas las rutas que tocó el cambio, incluidas las viejas de los archivos movidos. */
export function rutasTocadas(cambios: Cambio[]): string[] {
  return [...new Set(cambios.flatMap((c) => (c.antes ? [c.antes, c.ruta] : [c.ruta])))];
}
