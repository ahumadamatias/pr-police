import { describe, expect, it } from "vitest";

import { lineasDelDiff } from "../src/ai.js";
import { evaluar, leerCasos, resumir } from "../src/eval.js";
import { analizarYComentar, comentar, comoMarkdown } from "../src/report.js";
import type { Resultado } from "../src/tipos.js";
import { iaFalsa, REGLAS, repoCon, respuestas } from "./ayuda.js";

const resultado: Resultado = {
  nivel: "MEDIO", sinRevision: false, avisos: [], archivos: ["a"], base: "b", head: "1234567890", modelo: null,
  motivos: [{ nivel: "MEDIO", origen: "ia", texto: "mirá [esto](http://x)\n@todos" }],
};

type Comentario = { id: number; ajeno?: boolean; content: { raw: string } };

/** Simula Bitbucket: guarda los comentarios y rechaza editar los ajenos. */
function bitbucketFalso(comentarios: Comentario[]) {
  const llamadas: string[] = [];
  const falso = (async (url: string, init: RequestInit) => {
    const ruta = new URL(url).pathname.split("/pullrequests/")[1]!;
    llamadas.push(`${init.method} ${ruta}`);
    if (init.method === "GET") return Response.json(ruta === "7" ? { title: "t", description: "d" } : { values: comentarios });
    const { content } = JSON.parse(init.body as string);
    if (init.method === "POST") comentarios.push({ id: 99, content });
    else {
      const previo = comentarios.find((c) => ruta.endsWith(`/${c.id}`))!;
      if (previo.ajeno) return new Response("", { status: 403 });
      previo.content = content;
    }
    return Response.json({});
  }) as typeof fetch;
  return { destino: { workspace: "w", repo: "r", pr: "7", token: "t", fetch: falso }, llamadas, comentarios };
}

describe("comentario", () => {
  it("escapa el texto que viene del PR o de la IA", () => {
    const texto = comoMarkdown(resultado);
    expect(texto).not.toContain("[esto](");
    expect(texto).toContain("\\@todos");
  });

  it("publica uno nuevo la primera vez y después lo actualiza", async () => {
    const nuevo = bitbucketFalso([{ id: 1, content: { raw: "hola" } }]);
    await comentar(nuevo.destino, comoMarkdown(resultado));
    expect(nuevo.llamadas).toEqual(["GET 7/comments", "POST 7/comments"]);

    const previo = bitbucketFalso([{ id: 5, content: { raw: comoMarkdown(resultado) } }]);
    await comentar(previo.destino, comoMarkdown(resultado));
    expect(previo.llamadas).toEqual(["GET 7/comments", "PUT 7/comments/5"]);
  });

  const verde = () => ({ id: 5, content: { raw: comoMarkdown({ ...resultado, nivel: "BAJO", motivos: [] }) } });

  it("mientras analiza, no deja a la vista el resultado anterior", async () => {
    const b = bitbucketFalso([verde()]);
    await analizarYComentar(b.destino, "abcdef1234", async (pr) => {
      expect(pr).toEqual({ titulo: "t", descripcion: "d" });
      expect(b.comentarios[0]!.content.raw).toContain("Analizando");
      expect(b.comentarios[0]!.content.raw).not.toContain("✅");
      return resultado;
    });
    expect(b.comentarios.map((c) => c.content.raw)).toEqual([comoMarkdown(resultado)]);
  });

  it.each([
    ["reemplaza el resultado anterior", [verde()]],
    ["comenta aunque no hubiera nada", []],
  ])("si el análisis falla, %s y no muestra el detalle", async (_, previos) => {
    const b = bitbucketFalso(previos);
    const falla = analizarYComentar(b.destino, "abcdef1234", async () => Promise.reject(new Error("detalle interno")));
    await expect(falla).rejects.toThrow("detalle interno");
    expect(b.comentarios).toHaveLength(1);
    expect(b.comentarios[0]!.content.raw).toContain("No se pudo analizar: necesita revisión");
    expect(b.comentarios[0]!.content.raw).toContain("abcdef12");
    expect(b.comentarios[0]!.content.raw).not.toMatch(/✅|detalle interno/);
  });

  it("si otra persona copió el comentario, actualiza el propio", async () => {
    const b = bitbucketFalso([{ ...verde(), id: 1, ajeno: true }, verde()]);
    await comentar(b.destino, comoMarkdown(resultado));
    expect(b.llamadas).toEqual(["GET 7/comments", "PUT 7/comments/1", "PUT 7/comments/5"]);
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
