import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { PREGUNTAS } from "../src/ai.js";
import { Repo } from "../src/git.js";

export const REGLAS = `criticos:
  - ruta: app/Pagos/**
    motivo: mueve plata
  - ruta: web/src/app/pagos/**
    motivo: pantalla de pagos
`;

type Archivos = Record<string, string | Buffer | null>;

/** Crea un repo con una base en main y un cambio en la rama pr. */
export function repoCon(base: Archivos, cambio: Archivos) {
  const ruta = mkdtempSync(join(tmpdir(), "pr-police-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", ruta, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    }).toString();
  const escribir = (archivos: Archivos) => {
    for (const [nombre, contenido] of Object.entries(archivos)) {
      const destino = join(ruta, nombre);
      if (contenido === null) rmSync(destino);
      else {
        mkdirSync(dirname(destino), { recursive: true });
        writeFileSync(destino, contenido);
      }
    }
    git("add", "-A");
  };
  git("init", "-q", "-b", "main");
  // Un archivo por regla, para que todas coincidan con algo.
  escribir({ "risk-paths.yml": REGLAS, "app/Pagos/.gitkeep": "", "web/src/app/pagos/.gitkeep": "", ...base });
  git("commit", "-qm", "base");
  git("checkout", "-qb", "pr");
  escribir(cambio);
  git("commit", "-qm", "cambio");
  return { repo: new Repo(ruta), ruta, git, borrar: () => rmSync(ruta, { recursive: true, force: true }) };
}

type Respuesta = { resultado: string; evidencia: string; motivo: string };

export function respuestas(cambios: Partial<Record<keyof typeof PREGUNTAS, Respuesta>> = {}) {
  const todas = Object.keys(PREGUNTAS).map((id) => [id, { resultado: "no", evidencia: "", motivo: "nada" }]);
  return { ...Object.fromEntries(todas), ...cambios };
}

/** Simula OpenRouter y guarda lo que se le mandó. */
export function iaFalsa(contenido: unknown, { finish = "stop", status = 200 } = {}) {
  const pedidos: any[] = [];
  const falso = (async (_url: unknown, init: RequestInit) => {
    pedidos.push(JSON.parse(init.body as string));
    const content = typeof contenido === "string" ? contenido : JSON.stringify(contenido);
    return new Response(JSON.stringify({ choices: [{ finish_reason: finish, message: { content } }] }), { status });
  }) as typeof fetch;
  return { ia: { clave: "k", modelo: "m", fetch: falso }, pedidos };
}
