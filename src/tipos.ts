export const NIVELES = ["BAJO", "MEDIO", "ALTO"] as const;
export type Nivel = (typeof NIVELES)[number];

export type Motivo = {
  nivel: Nivel;
  origen: "reglas" | "dependencias" | "ia" | "seguridad";
  texto: string;
};

export type Resultado = {
  nivel: Nivel;
  /** El único "sí" del programa: solo es true con nivel BAJO. */
  sinRevision: boolean;
  motivos: Motivo[];
  avisos: string[];
  archivos: string[];
  base: string;
  head: string;
  modelo: string | null;
};

export function masAlto(niveles: Nivel[]): Nivel {
  return niveles.reduce<Nivel>((a, b) => (NIVELES.indexOf(b) > NIVELES.indexOf(a) ? b : a), "BAJO");
}

/** Error que se le muestra a la persona sin stack trace. */
export class ErrorDeUso extends Error {}
