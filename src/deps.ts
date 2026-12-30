import { posix } from "node:path";

import { parse } from "yaml";

import type { Cambio, Diff } from "./diff.js";
import type { Repo } from "./git.js";
import type { Critico, Reglas } from "./rules.js";

export type Dependencia = { cambiado: string; usadoPor: string; critico: Critico };

const ES_PHP = /\.php$/i;
const ES_TS = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;

/**
 * Busca qué archivos críticos usan, de forma directa, algo que cambió.
 * Alcanza con leer los críticos: no hace falta armar el grafo de todo el repo.
 */
export function buscarDependencias(repo: Repo, diff: Diff, reglas: Reglas): Dependencia[] {
  const archivos = repo.archivos(diff.hasta);
  const criticos = archivos.flatMap((ruta) => {
    const critico = ES_PHP.test(ruta) || ES_TS.test(ruta) ? reglas.buscar(ruta) : undefined;
    return critico ? [{ ruta, critico }] : [];
  });
  repo.precargar(diff.hasta, criticos.map((c) => c.ruta));

  const php = simbolosPhp(repo, diff);
  const ts = new ImportsTs(repo, diff, archivos);
  const encontradas: Dependencia[] = [];

  for (const { ruta, critico } of criticos) {
    const codigo = repo.leer(diff.hasta, ruta);
    if (codigo === null) continue;

    const usados = new Set<string>();
    if (ES_PHP.test(ruta)) {
      for (const nombre of nombresPhp(codigo)) for (const archivo of php.get(nombre) ?? []) usados.add(archivo);
    } else {
      for (const archivo of ts.usadosPor(ruta, codigo)) usados.add(archivo);
    }
    for (const cambiado of usados) if (cambiado !== ruta) encontradas.push({ cambiado, usadoPor: ruta, critico });
  }

  return encontradas;
}

/* ---------- PHP ---------- */

/** Clases y funciones que declaran los archivos cambiados, antes o después del cambio. */
function simbolosPhp(repo: Repo, diff: Diff): Map<string, Set<string>> {
  const simbolos = new Map<string, Set<string>>();
  const agregar = (commit: string, ruta: string, mostrar: string) => {
    if (!ES_PHP.test(ruta)) return;
    const codigo = repo.leer(commit, ruta);
    if (codigo === null) return;
    for (const nombre of declaradosPhp(codigo)) {
      const donde = simbolos.get(nombre) ?? new Set<string>();
      simbolos.set(nombre, donde.add(mostrar));
    }
  };

  for (const cambio of diff.cambios) {
    agregar(diff.desde, cambio.antes ?? cambio.ruta, cambio.ruta);
    agregar(diff.hasta, cambio.ruta, cambio.ruta);
  }
  return simbolos;
}

const NAMESPACE = /^[ \t]*(?:<\?php\s+)?namespace\s+([\w\\]+)\s*[;{]/im;

function namespaceDe(codigo: string): string {
  return NAMESPACE.exec(codigo)?.[1] ?? "";
}

export function declaradosPhp(codigo: string): string[] {
  const espacio = namespaceDe(codigo);
  const completo = (nombre: string) => (espacio ? `${espacio}\\${nombre}` : nombre).toLowerCase();
  const clases = [...codigo.matchAll(/^[ \t]*(?:(?:<\?php|abstract|final|readonly)\s+)*(?:class|interface|trait|enum)\s+(\w+)/gim)];
  if (clases.length > 0) return clases.map((c) => completo(c[1]!));
  return [...codigo.matchAll(/^[ \t]*function\s+&?\s*(\w+)\s*\(/gim)].map((f) => completo(f[1]!));
}

/** Todos los nombres que menciona un archivo PHP, ya resueltos con su namespace y sus `use`. */
export function nombresPhp(original: string): Set<string> {
  const codigo = original.replaceAll("\\\\", "\\");
  const espacio = namespaceDe(codigo);
  const alias = new Map<string, string>();
  const nombres = new Set<string>();

  const importar = (texto: string, prefijo = "") => {
    const partes = /^\s*(?:(?:function|const)\s+)?\\?([\w\\]+)(?:\s+as\s+(\w+))?\s*$/i.exec(texto);
    if (!partes) return;
    const completo = prefijo + partes[1]!;
    nombres.add(completo.toLowerCase());
    alias.set((partes[2] ?? completo.split("\\").at(-1)!).toLowerCase(), completo);
  };

  for (const [, cuerpo] of codigo.matchAll(/^[ \t]*use\s+([^;()]+);/gim)) {
    const grupo = /^(?:(?:function|const)\s+)?\\?([\w\\]+\\)\s*\{([\s\S]*)\}\s*$/i.exec(cuerpo!);
    if (grupo) for (const parte of grupo[2]!.split(",")) importar(parte, grupo[1]!);
    else for (const parte of cuerpo!.split(",")) importar(parte);
  }

  // Quedan afuera variables, propiedades y métodos: `$order` no es la clase Order.
  for (const [token] of codigo.matchAll(/(?<![$\w\\]|->|::)\\?[a-z_]\w*(?:\\[a-z_]\w*)*/gi)) {
    if (token.startsWith("\\")) {
      nombres.add(token.slice(1).toLowerCase());
      continue;
    }
    nombres.add(token.toLowerCase());
    const [primero, ...resto] = token.split("\\");
    const importado = alias.get(primero!.toLowerCase());
    if (importado) nombres.add([importado, ...resto].join("\\").toLowerCase());
    else if (espacio) nombres.add(`${espacio}\\${token}`.toLowerCase());
  }
  return nombres;
}

/* ---------- TypeScript / Angular ---------- */

type Alias = { carpeta: string; patron: string; destinos: string[] };

class ImportsTs {
  private existentes: Set<string>;
  private cambiados = new Map<string, string>();
  private alias: Alias[];

  constructor(private repo: Repo, private diff: Diff, archivos: string[]) {
    this.existentes = new Set(archivos);
    for (const cambio of diff.cambios) for (const ruta of rutas(cambio)) {
      this.cambiados.set(ruta, cambio.ruta);
      this.existentes.add(ruta);
    }
    this.alias = archivos
      .filter((ruta) => /(^|\/)tsconfig[\w.-]*\.json$/.test(ruta))
      .flatMap((ruta) => leerAlias(ruta, repo.leer(diff.hasta, ruta)));
  }

  usadosPor(ruta: string, codigo: string): Set<string> {
    const usados = new Set<string>();
    const vistos = new Set<string>();
    const pendientes = this.resolverTodos(ruta, codigo, false);

    while (pendientes.length > 0) {
      const archivo = pendientes.pop()!;
      if (vistos.has(archivo)) continue;
      vistos.add(archivo);
      const cambiado = this.cambiados.get(archivo);
      if (cambiado) usados.add(cambiado);

      // Un index.ts que solo reexporta no cuenta como un paso: se mira a través de él.
      if (!ES_TS.test(archivo)) continue;
      const contenido = this.repo.leer(this.diff.hasta, archivo);
      if (contenido) pendientes.push(...this.resolverTodos(archivo, contenido, true));
    }
    return usados;
  }

  private resolverTodos(desde: string, codigo: string, soloReexportados: boolean): string[] {
    const patrones = soloReexportados
      ? [/\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*["'`]([^"'`\n]+)["'`]/g]
      : [
          /\bfrom\s*["'`]([^"'`\n]+)["'`]/g,
          /\b(?:import|require)\s*\(?\s*["'`]([^"'`\n]+)["'`]/g,
          // templateUrl, styleUrls y cualquier otra ruta relativa.
          /["'`](\.\.?\/[^"'`\n]+)["'`]/g,
        ];
    return patrones.flatMap((p) => [...codigo.matchAll(p)].flatMap((m) => this.resolver(desde, m[1]!)));
  }

  private resolver(desde: string, pedido: string): string[] {
    if (pedido.startsWith(".")) return this.archivo(posix.join(posix.dirname(desde), pedido));

    return this.alias.flatMap(({ carpeta, patron, destinos }) => {
      if (carpeta !== "." && !desde.startsWith(`${carpeta}/`)) return [];
      const [antes, despues] = patron.split("*") as [string, string | undefined];
      if (despues === undefined) return pedido === patron ? destinos.flatMap((d) => this.archivo(d)) : [];
      if (!pedido.startsWith(antes) || !pedido.endsWith(despues)) return [];
      const medio = pedido.slice(antes.length, pedido.length - despues.length);
      return destinos.flatMap((d) => this.archivo(d.replace("*", () => medio)));
    });
  }

  private archivo(ruta: string): string[] {
    const sinExtension = ruta.replace(/\.(m|c)?jsx?$/, "");
    const candidatos = [ruta, sinExtension, ruta + "/index"].flatMap((r) => [
      r, `${r}.ts`, `${r}.tsx`, `${r}.d.ts`, `${r}.mts`, `${r}.cts`, `${r}.js`, `${r}.jsx`, `${r}.mjs`, `${r}.cjs`, `${r}.json`,
    ]);
    return [...new Set(candidatos)].filter((c) => this.existentes.has(c));
  }
}

function rutas(cambio: Cambio): string[] {
  return cambio.antes ? [cambio.antes, cambio.ruta] : [cambio.ruta];
}

function leerAlias(ruta: string, texto: string | null): Alias[] {
  if (texto === null) return [];
  let opciones: { baseUrl?: unknown; paths?: unknown } | undefined;
  try {
    opciones = (parse(sinComentarios(texto)) as { compilerOptions?: typeof opciones } | null)?.compilerOptions;
  } catch {
    return [];
  }
  const carpeta = posix.dirname(ruta);
  const base = posix.join(carpeta, typeof opciones?.baseUrl === "string" ? opciones.baseUrl : ".");
  const alias: Alias[] = [];
  if (opciones?.paths && typeof opciones.paths === "object") {
    for (const [patron, destinos] of Object.entries(opciones.paths)) {
      if (!Array.isArray(destinos)) continue;
      alias.push({ carpeta, patron, destinos: destinos.filter((d) => typeof d === "string").map((d) => posix.join(base, d)) });
    }
  }
  // Con baseUrl también valen imports como "app/servicios/x".
  if (typeof opciones?.baseUrl === "string") alias.push({ carpeta, patron: "*", destinos: [posix.join(base, "*")] });
  return alias;
}

/** tsconfig acepta comentarios y comas finales; se respetan los textos entre comillas. */
function sinComentarios(texto: string): string {
  return texto
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, cadena?: string) => cadena ?? "")
    .replace(/\t/g, " ");
}
