import { preguntarIA, type OpcionesIA } from "./ai.js";
import { buscarDependencias } from "./deps.js";
import { obtenerDiff, rutasTocadas, textoDelDiff } from "./diff.js";
import type { Repo } from "./git.js";
import { ARCHIVO_REGLAS, Reglas } from "./rules.js";
import { ErrorDeUso, masAlto, type Motivo, type Resultado } from "./tipos.js";

/** Más que esto no entra en una revisión confiable: lo mira una persona. */
const MAX_DIFF = 300_000;

const IMAGEN_O_FUENTE = /\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot)$/i;
const CON_SECRETOS = /(^|\/)(\.env(\..+)?|\.npmrc|auth\.json|id_(rsa|ed25519|ecdsa)|[^/]+\.(pem|key|p12|pfx|jks|keystore))$/i;
const ENV_DE_EJEMPLO = /\.(example|sample|dist)$/i;

export type Opciones = {
  base: string;
  head: string;
  /** Reglas de un archivo local, solo para probar. Por defecto se leen de la rama base. */
  reglas?: string;
  titulo?: string;
  descripcion?: string;
  /** null: no se consulta a la IA, así que nunca sale "sin revisión". */
  ia: OpcionesIA | null;
};

export async function clasificar(repo: Repo, opciones: Opciones): Promise<Resultado> {
  const diff = obtenerDiff(repo, opciones.base, opciones.head);
  if (diff.cambios.length === 0) throw new ErrorDeUso(`No hay cambios entre ${opciones.base} y ${opciones.head}.`);

  const tocadas = rutasTocadas(diff.cambios);
  const motivos: Motivo[] = [];
  const avisos: string[] = [];
  let modelo: string | null = null;
  const terminar = (): Resultado => {
    const nivel = masAlto(motivos.map((m) => m.nivel));
    return {
      nivel,
      sinRevision: nivel === "BAJO",
      motivos,
      avisos,
      archivos: diff.cambios.map((c) => c.ruta),
      base: diff.desde,
      head: diff.hasta,
      modelo,
    };
  };

  // 1. ¿Toca archivos críticos?
  let reglas = new Reglas([]);
  try {
    const base = repo.commit(opciones.base);
    const texto = opciones.reglas ?? repo.leer(base, ARCHIVO_REGLAS);
    if (texto === null) throw new ErrorDeUso(`No hay ${ARCHIVO_REGLAS} en ${opciones.base}`);
    reglas = Reglas.leer(texto);
    // Con la base también, para que borrar el último archivo de una ruta no parezca un error de tipeo.
    for (const ruta of reglas.sinUso([...repo.archivos(base), ...repo.archivos(diff.hasta)])) {
      const texto = `La regla "${ruta}" no coincide con ningún archivo: puede no estar protegiendo nada`;
      // Las reglas de prueba se corren sobre commits viejos: si subieran el nivel, eval taparía PRs que se escaparon.
      if (opciones.reglas === undefined) motivos.push({ nivel: "MEDIO", origen: "reglas", texto });
      else avisos.push(texto);
    }
  } catch (error) {
    if (!(error instanceof ErrorDeUso)) throw error;
    motivos.push({ nivel: "MEDIO", origen: "reglas", texto: error.message });
  }

  for (const ruta of tocadas) {
    const critico = reglas.buscar(ruta);
    if (critico) motivos.push({ nivel: "ALTO", origen: "reglas", texto: `Toca ${ruta}: ${critico.motivo}` });
  }
  if (masAlto(motivos.map((m) => m.nivel)) === "ALTO") return terminar();

  // 2. ¿Un archivo crítico usa lo que cambió?
  const porCambiado = Map.groupBy(buscarDependencias(repo, diff, reglas), (d) => d.cambiado);
  for (const [cambiado, deps] of porCambiado) {
    const { usadoPor, critico } = deps[0]!;
    const otros = deps.length > 1 ? ` y ${deps.length - 1} más` : "";
    motivos.push({ nivel: "MEDIO", origen: "dependencias", texto: `${cambiado} lo usa ${usadoPor}${otros}: ${critico.motivo}` });
  }

  // Lo que la IA no va a poder ver lo mira una persona.
  const esSecreto = (ruta: string) => CON_SECRETOS.test(ruta) && !ENV_DE_EJEMPLO.test(ruta);
  const secretos = tocadas.filter(esSecreto);
  for (const ruta of secretos) {
    motivos.push({ nivel: "MEDIO", origen: "seguridad", texto: `${ruta} puede tener secretos: no se le mandó a la IA` });
  }
  for (const cambio of diff.cambios) {
    if (cambio.binario && !IMAGEN_O_FUENTE.test(cambio.ruta)) {
      motivos.push({ nivel: "MEDIO", origen: "seguridad", texto: `${cambio.ruta} es binario: no se puede ver qué cambió` });
    }
  }

  // 3. La IA revisa el cambio. Solo agrega motivos, así que nunca puede bajar el nivel.
  if (!opciones.ia) {
    motivos.push({ nivel: "MEDIO", origen: "ia", texto: "No se consultó a la IA" });
    return terminar();
  }
  // Lo que había en un archivo con secretos puede estar ahora en cualquier otro: no alcanza con excluirlo.
  if (diff.cambios.some((c) => (c.tipo === "borrado" || c.tipo === "movido") && rutasTocadas([c]).some(esSecreto))) {
    motivos.push({ nivel: "MEDIO", origen: "seguridad", texto: "Se borró o movió un archivo con secretos: no se consultó a la IA" });
    return terminar();
  }
  const texto = textoDelDiff(repo, diff, secretos);
  if (texto.length > MAX_DIFF) {
    motivos.push({ nivel: "MEDIO", origen: "ia", texto: "El cambio es demasiado grande para que lo revise la IA" });
    return terminar();
  }
  if (texto.trim() === "") return terminar();

  modelo = opciones.ia.modelo;
  try {
    motivos.push(
      ...(await preguntarIA(
        {
          diff: texto,
          titulo: opciones.titulo,
          descripcion: opciones.descripcion,
          nivel: masAlto(motivos.map((m) => m.nivel)),
          motivos,
        },
        opciones.ia,
      )),
    );
  } catch (error) {
    motivos.push({ nivel: "MEDIO", origen: "ia", texto: "La IA no pudo revisar el cambio" });
    avisos.push(`Falló la IA: ${(error as Error).message}`);
  }
  return terminar();
}
