import { NIVELES, type Nivel, type Resultado } from "./tipos.js";

const TITULOS: Record<Nivel, string> = {
  BAJO: "✅ Se puede mergear sin revisión, si el CI está verde",
  MEDIO: "👀 Necesita revisión de 1 dev",
  ALTO: "🛑 Necesita revisión de 2 personas",
};

const FIRMA = "*pr-police*";

export function comoTexto(resultado: Resultado): string {
  return [
    TITULOS[resultado.nivel],
    `Riesgo ${resultado.nivel} · ${resultado.archivos.length} archivo(s) · ${resultado.head.slice(0, 8)}`,
    ...ordenados(resultado).map((m) => `  • [${m.nivel}] ${unaLinea(m.texto)}`),
    ...resultado.avisos.map((aviso) => `  ⚠ ${unaLinea(aviso)}`),
  ].join("\n");
}

export function comoMarkdown(resultado: Resultado): string {
  const motivos = ordenados(resultado).map((m) => `- **${m.nivel}** ${escapar(m.texto)}`);
  return [
    `**${TITULOS[resultado.nivel]}**`,
    motivos.length > 0 ? `Por qué:\n\n${motivos.join("\n")}` : "No toca nada crítico y la IA no encontró motivos para que lo mire una persona.",
    `${FIRMA} · riesgo ${resultado.nivel} · commit ${resultado.head.slice(0, 8)}`,
  ].join("\n\n");
}

function ordenados(resultado: Resultado) {
  return resultado.motivos.toSorted((a, b) => NIVELES.indexOf(b.nivel) - NIVELES.indexOf(a.nivel));
}

function unaLinea(texto: string): string {
  return texto.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

/** El texto viene del PR o de la IA: no puede armar links, imágenes ni menciones. */
function escapar(texto: string): string {
  return unaLinea(texto).replace(/[\\`*_{}[\]()<>#!|@~]/g, "\\$&");
}

export type Bitbucket = { workspace: string; repo: string; pr: string; token: string; fetch?: typeof fetch };

export async function leerPR(destino: Bitbucket): Promise<{ titulo: string; descripcion: string }> {
  const pr = (await llamar(destino, url(destino))) as { title?: string; description?: string };
  return { titulo: pr.title ?? "", descripcion: pr.description ?? "" };
}

type Comentario = { id: number; deleted?: boolean; content?: { raw?: string } };

/** Deja un solo comentario por PR: si ya hay uno, lo actualiza. */
export async function comentar(destino: Bitbucket, resultado: Resultado): Promise<void> {
  const cuerpo = { content: { raw: comoMarkdown(resultado) } };
  const comentarios = `${url(destino)}/comments`;

  let siguiente: string | undefined = `${comentarios}?pagelen=100`;
  while (siguiente) {
    const pagina = (await llamar(destino, siguiente)) as { values?: Comentario[]; next?: string };
    const previo = pagina.values?.find((c) => !c.deleted && c.content?.raw?.includes(`\n${FIRMA} · riesgo `));
    if (previo) {
      try {
        await llamar(destino, `${comentarios}/${previo.id}`, "PUT", cuerpo);
        return;
      } catch {
        break; // Era de otra persona que copió el texto: se publica uno nuevo.
      }
    }
    siguiente = pagina.next;
  }
  await llamar(destino, comentarios, "POST", cuerpo);
}

function url({ workspace, repo, pr }: Bitbucket): string {
  const partes = [workspace, repo, "pullrequests", pr].map(encodeURIComponent);
  return `https://api.bitbucket.org/2.0/repositories/${partes.join("/")}`;
}

async function llamar({ token, fetch: pedir = fetch }: Bitbucket, destino: string, method = "GET", cuerpo?: unknown): Promise<unknown> {
  if (new URL(destino).origin !== "https://api.bitbucket.org") throw new Error(`Bitbucket devolvió una dirección inesperada: ${destino}`);
  const respuesta = await pedir(destino, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (!respuesta.ok) throw new Error(`Bitbucket respondió ${respuesta.status}: ${(await respuesta.text()).slice(0, 300)}`);
  return respuesta.json();
}
