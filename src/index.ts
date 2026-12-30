#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";

import { MODELO, type OpcionesIA } from "./ai.js";
import { clasificar } from "./clasificar.js";
import { evaluar, leerCasos, resumir } from "./eval.js";
import { Repo } from "./git.js";
import { analizarYComentar, comoTexto, type Bitbucket } from "./report.js";
import { ErrorDeUso } from "./tipos.js";

/** La completa build.ts; sin compilar no hay versión. */
declare const VERSION: string | undefined;
const version = typeof VERSION === "string" ? `v${VERSION}` : "desarrollo";
const INSTALADOR = "https://raw.githubusercontent.com/ahumadamatias/pr-police/main/install.sh";

const AYUDA = `pr-police: dice si un PR se puede mergear sin que lo revise una persona

  pr-police check                 analiza los commits de la rama actual contra main
  pr-police eval <casos.yml>      corre PRs viejos y compara con el nivel esperado
  pr-police update [versión]      instala la última versión, o la que se pida

Opciones
  --repo <carpeta>     repo a analizar (por defecto, la carpeta actual)
  --base <rama>        contra qué comparar (por defecto, origin/main o main)
  --head <commit>      qué analizar (por defecto, HEAD)
  --reglas <archivo>   usa este risk-paths.yml en vez del de la rama base; obligatorio en eval
  --sin-ia             solo reglas y dependencias; nunca da "sin revisión"
  --modelo <id>        modelo de OpenRouter (por defecto, ${MODELO})
  --json <archivo>     guarda el resultado completo
  --comentar           publica el resultado en el PR de Bitbucket (para el pipeline)
  --version            muestra la versión instalada

Variables
  OPENROUTER_API_KEY           clave de OpenRouter
  PR_POLICE_MODELO             modelo, si no se pasa --modelo
  PR_POLICE_BITBUCKET_TOKEN    token con permiso para comentar PRs, para --comentar`;

async function main(): Promise<number> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: "string", default: "." },
      base: { type: "string" },
      head: { type: "string", default: "HEAD" },
      reglas: { type: "string" },
      modelo: { type: "string" },
      json: { type: "string" },
      "sin-ia": { type: "boolean", default: false },
      comentar: { type: "boolean", default: false },
      version: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [comando, archivo] = positionals;
  if (v.version) {
    console.log(version);
    return 0;
  }
  if (v.help || !comando) {
    console.log(AYUDA);
    return v.help ? 0 : 2;
  }

  if (comando === "update") return actualizar(archivo);

  const repo = abrir(v.repo);
  const leerIA = () => (v["sin-ia"] ? null : opcionesIA(v.modelo));
  const reglas = v.reglas === undefined ? undefined : readFileSync(v.reglas, "utf8");

  if (comando === "eval") {
    if (!archivo || reglas === undefined) throw new ErrorDeUso("Uso: pr-police eval <casos.yml> --reglas <risk-paths.yml>");
    const evaluados = await evaluar(repo, leerCasos(readFileSync(archivo, "utf8")), reglas, leerIA());
    if (v.json) writeFileSync(v.json, JSON.stringify(evaluados, null, 2) + "\n");
    const { texto, escapados } = resumir(evaluados);
    console.log(texto);
    return escapados > 0 ? 1 : 0;
  }

  if (comando !== "check") throw new ErrorDeUso(`No conozco el comando "${comando}". Probá con --help.`);
  // En el pipeline un archivo local sería el del propio PR, y podría cambiar sus reglas.
  if (v.comentar && reglas !== undefined) throw new ErrorDeUso("--reglas es solo para probar: no se puede usar con --comentar.");

  const destino = v.comentar ? bitbucket() : null;
  // Todo lo que puede fallar va acá adentro, para que con --comentar el error también llegue al PR.
  const analizar = async (pr: { titulo?: string; descripcion?: string }) =>
    clasificar(repo, { base: v.base ?? ramaBase(repo), head: v.head, reglas, ia: leerIA(), ...pr });
  const resultado = destino ? await analizarYComentar(destino, repo.commit(v.head), analizar) : await analizar({});

  if (v.json) writeFileSync(v.json, JSON.stringify(resultado, null, 2) + "\n");
  console.log(comoTexto(resultado));
  if (!destino && v.head === "HEAD" && repo.texto(["status", "--porcelain"]).trim() !== "") {
    console.log("  ⚠ Hay cambios sin commitear: no se analizaron.");
  }
  return 0;
}

function actualizar(pedida?: string): number {
  if (version === "desarrollo") throw new ErrorDeUso("update solo funciona en la versión instalada.");
  if (basename(process.execPath) !== "pr-police") throw new ErrorDeUso("update necesita que el ejecutable se llame pr-police.");
  const { status, error } = spawnSync("sh", ["-c", `set -e; s=$(curl -fsSL ${INSTALADOR}); printf '%s\\n' "$s" | sh`], {
    stdio: "inherit",
    env: { ...process.env, PR_POLICE_DIR: dirname(process.execPath), PR_POLICE_VERSION: pedida ?? "latest" },
  });
  if (error) throw error;
  return status ?? 2;
}

function abrir(ruta: string): Repo {
  try {
    return new Repo(new Repo(ruta).texto(["rev-parse", "--show-toplevel"]).replace(/\n$/, ""));
  } catch (error) {
    const { code, stderr } = error as { code?: string; stderr?: Buffer };
    if (code === "ENOENT") throw new ErrorDeUso("Hace falta tener git instalado.");
    throw new ErrorDeUso(`No puedo abrir ${ruta} como repo de git: ${stderr?.toString().trim() ?? "error desconocido"}`);
  }
}

function ramaBase(repo: Repo): string {
  const destino = process.env.BITBUCKET_PR_DESTINATION_BRANCH;
  if (destino) return `origin/${destino}`;
  const encontrada = ["origin/main", "main", "origin/master", "master"].find((rama) => repo.existe(rama));
  if (!encontrada) throw new ErrorDeUso("No encuentro main ni master. Pasá la rama con --base.");
  return encontrada;
}

function opcionesIA(modelo?: string): OpcionesIA {
  const clave = process.env.OPENROUTER_API_KEY;
  if (!clave) throw new ErrorDeUso("Falta OPENROUTER_API_KEY. Para probar sin IA, usá --sin-ia.");
  return { clave, modelo: modelo ?? (process.env.PR_POLICE_MODELO || MODELO) };
}

function bitbucket(): Bitbucket {
  const leer = (nombre: string) => {
    const valor = process.env[nombre];
    if (!valor) throw new ErrorDeUso(`Falta ${nombre}: --comentar se usa desde un pipeline de PR de Bitbucket.`);
    return valor;
  };
  return {
    workspace: leer("BITBUCKET_WORKSPACE"),
    repo: leer("BITBUCKET_REPO_SLUG"),
    pr: leer("BITBUCKET_PR_ID"),
    token: leer("PR_POLICE_BITBUCKET_TOKEN"),
  };
}

main().then(
  (codigo) => (process.exitCode = codigo),
  (error: unknown) => {
    const esperado = error instanceof ErrorDeUso || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
    console.error(esperado ? `pr-police: ${(error as Error).message}` : error);
    process.exitCode = 2;
  },
);
