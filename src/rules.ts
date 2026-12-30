import picomatch from "picomatch";
import { parse } from "yaml";
import { z } from "zod";

import { ErrorDeUso } from "./tipos.js";

export const ARCHIVO_REGLAS = "risk-paths.yml";

const Esquema = z.strictObject({
  criticos: z.array(z.strictObject({ ruta: z.string().min(1), motivo: z.string().min(1) })).min(1),
});

export type Critico = { ruta: string; motivo: string };

/** Siempre críticos: quien los toca puede cambiar cómo se revisa todo lo demás. */
const FIJOS: Critico[] = [
  { ruta: `**/${ARCHIVO_REGLAS}`, motivo: "define qué es crítico" },
  { ruta: "bitbucket-pipelines.yml", motivo: "define el CI y cómo se corre pr-police" },
];

export class Reglas {
  private reglas: { critico: Critico; coincide: (ruta: string) => boolean; fija: boolean }[];

  constructor(criticos: Critico[]) {
    const armar = (fija: boolean) => (critico: Critico) => ({
      critico,
      fija,
      coincide: picomatch(critico.ruta, { dot: true, nocase: true }),
    });
    this.reglas = [...FIJOS.map(armar(true)), ...criticos.map(armar(false))];
  }

  static leer(texto: string): Reglas {
    let datos: unknown;
    try {
      datos = parse(texto);
    } catch (error) {
      throw new ErrorDeUso(`${ARCHIVO_REGLAS} no es YAML válido: ${(error as Error).message}`);
    }
    const resultado = Esquema.safeParse(datos);
    if (!resultado.success) throw new ErrorDeUso(`${ARCHIVO_REGLAS} está mal armado: ${z.prettifyError(resultado.error)}`);
    return new Reglas(resultado.data.criticos);
  }

  buscar(ruta: string): Critico | undefined {
    return this.reglas.find((regla) => regla.coincide(ruta))?.critico;
  }

  /** Reglas que no coinciden con ningún archivo: casi siempre es un error de tipeo. */
  sinUso(archivos: string[]): string[] {
    return this.reglas.filter((r) => !r.fija && !archivos.some((a) => r.coincide(a))).map((r) => r.critico.ruta);
  }
}
