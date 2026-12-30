import { describe, expect, it } from "vitest";

import { lineasDelDiff } from "../src/ai.js";
import { evaluar, leerCasos, resumir } from "../src/eval.js";
import { comentar, comoMarkdown } from "../src/report.js";
import type { Resultado } from "../src/tipos.js";
import { iaFalsa, REGLAS, repoCon, respuestas } from "./ayuda.js";

const resultado: Resultado = {
  nivel: "MEDIO", sinRevision: false, avisos: [], archivos: ["a"], base: "b", head: "1234567890", modelo: null,
  motivos: [{ nivel: "MEDIO", origen: "ia", texto: "mirá [esto](http://x)\n@todos" }],
};

function bitbucketFalso(comentarios: unknown[]) {
  const llamadas: string[] = [];
  const falso = (async (url: string, init: RequestInit) => {
    llamadas.push(`${init.method} ${new URL(url).pathname.split("/pullrequests/")[1]}`);
    return new Response(JSON.stringify(init.method === "GET" ? { values: comentarios } : {}));
  }) as typeof fetch;
  return { destino: { workspace: "w", repo: "r", pr: "7", token: "t", fetch: falso }, llamadas };
}

describe("comentario", () => {
  it("escapa el texto que viene del PR o de la IA", () => {
    const texto = comoMarkdown(resultado);
    expect(texto).not.toContain("[esto](");
    expect(texto).toContain("\\@todos");
  });

  it("publica uno nuevo la primera vez y después lo actualiza", async () => {
    const nuevo = bitbucketFalso([{ id: 1, content: { raw: "hola" } }]);
    await comentar(nuevo.destino, resultado);
    expect(nuevo.llamadas).toEqual(["GET 7/comments", "POST 7/comments"]);

    const previo = bitbucketFalso([{ id: 5, content: { raw: comoMarkdown(resultado) } }]);
    await comentar(previo.destino, resultado);
    expect(previo.llamadas).toEqual(["GET 7/comments", "PUT 7/comments/5"]);
  });
});

it("numera las líneas del diff, aunque el contenido parezca una cabecera", () => {
  const diff = "--- a/x.sql\n+++ b/x.sql\n@@ -1,2 +1,2 @@\n--- viejo\n+++ nuevo\n igual\n";
  expect([...lineasDelDiff(diff)]).toEqual(["x.sql:1", "x.sql:2"]);
});

it("eval cuenta los PRs que se escaparon", async () => {
  const { repo, git, borrar } = repoCon({ "a.txt": "a\n" }, { "a.txt": "b\n" });
  try {
    const casos = leerCasos(`- commit: ${git("rev-parse", "pr").trim()}\n  esperado: ALTO\n`);
    const evaluados = await evaluar(repo, casos, REGLAS, iaFalsa(respuestas()).ia);
    expect(resumir(evaluados).escapados).toBe(1);
  } finally {
    borrar();
  }
});
