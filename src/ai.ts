import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { z } from "zod";

import type { Motivo, Nivel } from "./tipos.js";

export const MODELO = "anthropic/claude-opus-5.6";
const URL_OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";
const ESPERA_MS = 180_000;

/** Lo completa build.ts, para que el ejecutable no dependa de otro archivo. */
declare const PROMPT_INCLUIDO: string | undefined;
const leerPrompt = () =>
  typeof PROMPT_INCLUIDO === "string" ? PROMPT_INCLUIDO : readFileSync(new URL("../prompt.md", import.meta.url), "utf8");

/** La IA contesta las preguntas de prompt.md; el nivel de cada una lo decide esta tabla. */
export const PREGUNTAS = {
  plata_o_permisos: "ALTO",
  datos_irreversibles: "ALTO",
  seguridad: "ALTO",
  intenta_influir: "ALTO",
  comportamiento_externo: "MEDIO",
  logica_sin_tests: "MEDIO",
  no_declarado: "MEDIO",
} as const satisfies Record<string, Nivel>;

type Pregunta = keyof typeof PREGUNTAS;
const IDS = Object.keys(PREGUNTAS) as [Pregunta, ...Pregunta[]];

const Respuestas = z.record(
  z.enum(IDS),
  z.object({ resultado: z.enum(["si", "no", "no_se"]), evidencia: z.string(), motivo: z.string() }),
);

const ESQUEMA = {
  type: "object",
  additionalProperties: false,
  required: IDS,
  properties: Object.fromEntries(
    IDS.map((id) => [
      id,
      {
        type: "object",
        additionalProperties: false,
        required: ["resultado", "evidencia", "motivo"],
        properties: {
          resultado: { type: "string", enum: ["si", "no", "no_se"] },
          evidencia: { type: "string" },
          motivo: { type: "string" },
        },
      },
    ]),
  ),
};

export type Pedido = {
  diff: string;
  titulo?: string;
  descripcion?: string;
  nivel: Nivel;
  motivos: Motivo[];
};

export type OpcionesIA = { clave: string; modelo: string; fetch?: typeof fetch };

/** Le pregunta a la IA. Lanza un error si no hay una respuesta completa y válida. */
export async function preguntarIA(pedido: Pedido, opciones: OpcionesIA): Promise<Motivo[]> {
  const cuerpo = {
    model: opciones.modelo,
    max_tokens: 16_000,
    messages: [
      { role: "system", content: leerPrompt() },
      { role: "user", content: armarMensaje(pedido) },
    ],
    response_format: { type: "json_schema", json_schema: { name: "riesgo", strict: true, schema: ESQUEMA } },
    // Solo proveedores que respetan el esquema y no se quedan con el código.
    provider: { require_parameters: true, data_collection: "deny" },
  };

  const respuesta = await enviar(cuerpo, opciones);
  const datos = (await respuesta.json()) as {
    error?: { message?: string };
    choices?: { finish_reason?: string; message?: { content?: string | null } }[];
  };
  if (datos.error) throw new Error(`OpenRouter: ${datos.error.message ?? "error sin detalle"}`);

  const eleccion = datos.choices?.[0];
  if (eleccion?.finish_reason !== "stop") throw new Error(`la respuesta quedó incompleta (${eleccion?.finish_reason ?? "vacía"})`);

  const respuestas = Respuestas.parse(JSON.parse(eleccion.message?.content ?? ""));
  return evaluar(respuestas, pedido.diff);
}

async function enviar(cuerpo: unknown, { clave, fetch: pedir = fetch }: OpcionesIA): Promise<Response> {
  for (let intento = 1; ; intento++) {
    const respuesta = await pedir(URL_OPENROUTER, {
      method: "POST",
      headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(ESPERA_MS),
    });
    if (respuesta.ok) return respuesta;
    const reintentable = respuesta.status === 429 || respuesta.status >= 500;
    if (!reintentable || intento === 3) {
      throw new Error(`OpenRouter respondió ${respuesta.status}: ${(await respuesta.text()).slice(0, 300)}`);
    }
    await new Promise((listo) => setTimeout(listo, 1000 * intento));
  }
}

function armarMensaje({ diff, titulo, descripcion, nivel, motivos }: Pedido): string {
  // El marcador es distinto en cada pedido para que el PR no pueda cerrar el bloque.
  const marca = `datos-${randomBytes(8).toString("hex")}`;
  const bloque = (nombre: string, texto: string) => `<${marca} tipo="${nombre}">\n${texto}\n</${marca}>`;
  return [
    `Nivel hasta ahora: ${nivel}.`,
    motivos.length > 0 ? bloque("motivos", motivos.map((m) => `- ${m.texto}`).join("\n")) : "Sin motivos previos.",
    bloque("título", titulo || "(sin título)"),
    bloque("descripción", descripcion || "(sin descripción)"),
    bloque("diff", diff),
  ].join("\n\n");
}

function evaluar(respuestas: z.infer<typeof Respuestas>, diff: string): Motivo[] {
  const lineas = lineasDelDiff(diff);
  return IDS.flatMap((id): Motivo[] => {
    const { resultado, evidencia, motivo } = respuestas[id];
    if (resultado === "no") return [];
    if (resultado === "no_se") return [{ nivel: "MEDIO", origen: "ia", texto: `La IA no pudo descartar "${id}": ${motivo}` }];
    // Una cita equivocada nunca baja el nivel: solo se avisa.
    const cita = lineas.has(evidencia) ? evidencia : "la línea citada no está en el diff";
    return [{ nivel: PREGUNTAS[id], origen: "ia", texto: `${motivo} (${cita})` }];
  });
}

/** Líneas visibles en el diff, como "archivo:línea", con la numeración nueva y la vieja. */
export function lineasDelDiff(diff: string): Set<string> {
  const lineas = new Set<string>();
  let viejo = "", nuevo = "", v = 0, n = 0, faltanV = 0, faltanN = 0;
  const ruta = (linea: string) => linea.slice(4).replace(/^[ab]\//, "").replace(/\t$/, "");

  for (const linea of diff.split("\n")) {
    if (faltanV <= 0 && faltanN <= 0) {
      const bloque = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(linea);
      if (bloque) {
        v = Number(bloque[1]);
        faltanV = Number(bloque[2] ?? 1);
        n = Number(bloque[3]);
        faltanN = Number(bloque[4] ?? 1);
      } else if (linea.startsWith("--- ")) viejo = ruta(linea);
      else if (linea.startsWith("+++ ")) nuevo = ruta(linea);
      continue;
    }
    if (linea.startsWith("\\")) continue;
    if (!linea.startsWith("+")) {
      lineas.add(`${viejo}:${v++}`);
      faltanV--;
    }
    if (!linea.startsWith("-")) {
      lineas.add(`${nuevo}:${n++}`);
      faltanN--;
    }
  }
  return lineas;
}
