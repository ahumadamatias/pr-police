import { parse } from "yaml";
import { z } from "zod";

import type { OpcionesIA } from "./ai.js";
import { clasificar } from "./clasificar.js";
import type { Repo } from "./git.js";
import { ErrorDeUso, NIVELES, type Nivel, type Resultado } from "./tipos.js";

const Casos = z
  .array(
    z.strictObject({
      /** Commit de merge o squash: se compara contra su primer padre. */
      commit: z.string().min(1),
      esperado: z.enum(NIVELES),
      titulo: z.string().optional(),
      descripcion: z.string().optional(),
      nota: z.string().optional(),
    }),
  )
  .min(1);

export type Caso = z.infer<typeof Casos>[number];
export type Evaluado = { caso: Caso; resultado: Resultado };

export function leerCasos(texto: string): Caso[] {
  const resultado = Casos.safeParse(parse(texto));
  if (!resultado.success) throw new ErrorDeUso(`El archivo de casos está mal armado: ${z.prettifyError(resultado.error)}`);
  return resultado.data;
}

export async function evaluar(repo: Repo, casos: Caso[], reglas: string, ia: OpcionesIA | null): Promise<Evaluado[]> {
  const evaluados: Evaluado[] = new Array(casos.length);
  let proximo = 0;
  const trabajar = async () => {
    while (proximo < casos.length) {
      const i = proximo++;
      const caso = casos[i]!;
      const { commit, titulo, descripcion } = caso;
      const resultado = await clasificar(repo, { base: `${commit}^1`, head: commit, reglas, titulo, descripcion, ia });
      evaluados[i] = { caso, resultado };
    }
  };
  await Promise.all(Array.from({ length: 4 }, trabajar));
  return evaluados;
}

export function resumir(evaluados: Evaluado[]): { texto: string; escapados: number } {
  const contar = (f: (e: Evaluado) => boolean) => evaluados.filter(f).length;
  const escapo = ({ caso, resultado }: Evaluado) => resultado.sinRevision && caso.esperado !== "BAJO";
  const escapados = contar(escapo);
  const total = evaluados.length;
  const fila = (e: Evaluado) => {
    const { caso, resultado } = e;
    const marca = escapo(e) ? "✗ SE ESCAPÓ" : caso.esperado === resultado.nivel ? "✓" : "~";
    return `${marca} ${caso.commit.slice(0, 10)} esperado ${corto(caso.esperado)}, dio ${corto(resultado.nivel)}${caso.nota ? ` · ${caso.nota}` : ""}`;
  };
  return {
    escapados,
    texto: [
      ...evaluados.map(fila),
      "",
      `Se escaparon (dijo "sin revisión" y hacía falta): ${escapados}   ← tiene que ser 0`,
      `Se mergean sin revisión: ${contar((e) => e.resultado.sinRevision)} de ${total}`,
      `Mismo nivel que el esperado: ${contar((e) => e.caso.esperado === e.resultado.nivel)} de ${total}`,
      `La IA falló en: ${contar((e) => e.resultado.avisos.some((a) => a.startsWith("Falló la IA")))} de ${total}`,
    ].join("\n"),
  };
}

const corto = (nivel: Nivel) => nivel.padEnd(5);
