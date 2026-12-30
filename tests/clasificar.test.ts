import { afterEach, describe, expect, it } from "vitest";

import { clasificar } from "../src/clasificar.js";
import { iaFalsa, repoCon, respuestas } from "./ayuda.js";

const limpiar: (() => void)[] = [];
afterEach(() => limpiar.splice(0).forEach((f) => f()));

async function correr(base: Parameters<typeof repoCon>[0], cambio: Parameters<typeof repoCon>[1], falsa = iaFalsa(respuestas())) {
  const { repo, borrar } = repoCon(base, cambio);
  limpiar.push(borrar);
  const resultado = await clasificar(repo, { base: "main", head: "pr", ia: falsa.ia });
  return { ...resultado, textos: resultado.motivos.map((m) => m.texto).join("\n"), pedidos: falsa.pedidos };
}

const PAGO = "<?php\nnamespace App\\Pagos;\nclass Pago {}\n";

describe("cuándo se puede mergear sin revisión", () => {
  it("sí, si no toca nada crítico y la IA no encuentra nada", async () => {
    const r = await correr({ "app/Pagos/Pago.php": PAGO, "README.md": "a\n" }, { "README.md": "b\n" });
    expect(r).toMatchObject({ nivel: "BAJO", sinRevision: true, motivos: [] });
  });

  it.each([
    ["modifica", { "app/Pagos/Pago.php": PAGO + "// x\n" }],
    ["agrega", { "app/Pagos/Nuevo.php": PAGO }],
    ["borra", { "app/Pagos/Pago.php": null }],
    ["saca de la carpeta", { "app/Pagos/Pago.php": null, "app/Otros/Pago.php": PAGO }],
    ["cambia las mayúsculas de", { "app/pagos/Otro.php": PAGO }],
    ["cambia las reglas", { "risk-paths.yml": "criticos: []\n" }],
    ["cambia el pipeline", { "bitbucket-pipelines.yml": "x: 1\n" }],
  ])("ALTO y sin llamar a la IA si %s un crítico", async (_, cambio) => {
    const r = await correr({ "app/Pagos/Pago.php": PAGO }, cambio);
    expect(r).toMatchObject({ nivel: "ALTO", sinRevision: false });
    expect(r.pedidos).toHaveLength(0);
  });

  it("MEDIO si la rama base no tiene reglas o están mal", async () => {
    const mal = await correr({ "risk-paths.yml": "criticos: []\n", "a.txt": "a\n" }, { "a.txt": "b\n" });
    expect(mal).toMatchObject({ nivel: "MEDIO", sinRevision: false });
  });

  it("MEDIO si no se consulta a la IA", async () => {
    const { repo, borrar } = repoCon({ "a.txt": "a\n" }, { "a.txt": "b\n" });
    limpiar.push(borrar);
    expect(await clasificar(repo, { base: "main", head: "pr", ia: null })).toMatchObject({ nivel: "MEDIO", sinRevision: false });
  });

  it("no manda secretos a la IA y pide revisión", async () => {
    const r = await correr({ "a.txt": "a\n" }, { "a.txt": "b\n", ".env.production": "CLAVE=supersecreta\n" });
    expect(r.nivel).toBe("MEDIO");
    expect(JSON.stringify(r.pedidos)).not.toContain("supersecreta");
    expect(r.pedidos).toHaveLength(1);
  });

  it.each([
    ["sin cambios", "A=1\nB=2\nCLAVE=supersecreta\n"],
    ["con el contenido cambiado", "otra=1\ncosa=2\ndistinta=3\nmas=4\nCLAVE: supersecreta\n"],
  ])("no manda a la IA un secreto que cambió de archivo %s", async (_, nuevo) => {
    const r = await correr({ ".env.production": "A=1\nB=2\nCLAVE=supersecreta\n" }, { ".env.production": null, "config/prod.txt": nuevo });
    expect(JSON.stringify(r.pedidos)).not.toContain("supersecreta");
    expect(r).toMatchObject({ nivel: "MEDIO", sinRevision: false });
  });

  it("no se puede esconder un cambio marcándolo como binario", async () => {
    const r = await correr({ "a.php": "<?php\n" }, { "a.php": "<?php evil();\n", ".gitattributes": "*.php -diff\n" });
    expect(r.nivel).toBe("MEDIO");
    expect(r.textos).toContain("a.php es binario");
  });

  it("MEDIO si el cambio es demasiado grande, sin recortarlo", async () => {
    const r = await correr({ "a.txt": "a\n" }, { "a.txt": "x".repeat(400_000) });
    expect(r.nivel).toBe("MEDIO");
    expect(r.pedidos).toHaveLength(0);
  });

  const TIPEO = "criticos:\n  - ruta: app/Pagos\n    motivo: mueve plata\n";

  it("MEDIO si una regla no coincide con nada", async () => {
    const r = await correr({ "risk-paths.yml": TIPEO, "app/Pagos/Pago.php": PAGO }, { "app/Pagos/Pago.php": PAGO + "// x\n" });
    expect(r).toMatchObject({ nivel: "MEDIO", sinRevision: false });
    expect(r.textos).toContain('"app/Pagos" no coincide');
  });

  it("con reglas de prueba solo avisa, para no tapar escapes en eval", async () => {
    const { repo, borrar } = repoCon({ "a.txt": "a\n" }, { "a.txt": "b\n" });
    limpiar.push(borrar);
    const r = await clasificar(repo, { base: "main", head: "pr", reglas: TIPEO, ia: iaFalsa(respuestas()).ia });
    expect(r.nivel).toBe("BAJO");
    expect(r.avisos.join()).toContain('"app/Pagos" no coincide');
  });

  it("borrar el último archivo de una regla no parece un error de tipeo", async () => {
    const r = await correr({}, { "app/Pagos/.gitkeep": null });
    expect(r.nivel).toBe("ALTO");
    expect(r.textos).not.toContain("no coincide");
  });
});

describe("la IA", () => {
  const base = { "a.txt": "a\n" };
  const cambio = { "a.txt": "b\n" };

  it("sube el nivel según la pregunta y cita la línea", async () => {
    const r = await correr(base, cambio, iaFalsa(respuestas({ seguridad: { resultado: "si", evidencia: "a.txt:1", motivo: "quita control" } })));
    expect(r.nivel).toBe("ALTO");
    expect(r.textos).toBe("quita control (a.txt:1)");
  });

  it("una cita inventada no baja el nivel", async () => {
    const r = await correr(base, cambio, iaFalsa(respuestas({ seguridad: { resultado: "si", evidencia: "z.txt:9", motivo: "x" } })));
    expect(r.nivel).toBe("ALTO");
    expect(r.textos).toContain("no está en el diff");
  });

  it("no_se pide revisión", async () => {
    const r = await correr(base, cambio, iaFalsa(respuestas({ seguridad: { resultado: "no_se", evidencia: "", motivo: "x" } })));
    expect(r.nivel).toBe("MEDIO");
  });

  it.each([
    ["no es JSON", iaFalsa("BAJO")],
    ["falta una pregunta", iaFalsa({ seguridad: { resultado: "no", evidencia: "", motivo: "" } })],
    ["quedó cortada", iaFalsa(respuestas(), { finish: "length" })],
    ["da error", iaFalsa(respuestas(), { status: 400 })],
  ])("si la respuesta %s, pide revisión", async (_, falsa) => {
    const r = await correr(base, cambio, falsa);
    expect(r).toMatchObject({ nivel: "MEDIO", sinRevision: false });
    expect(r.avisos.join()).toContain("Falló la IA");
  });

  it("solo usa proveedores que no guardan el código", async () => {
    const r = await correr(base, cambio);
    expect(r.pedidos[0].provider).toEqual({ require_parameters: true, data_collection: "deny" });
  });
});

describe("dependencias PHP", () => {
  const helper = (cuerpo: string) => `<?php\nnamespace App\\Helpers;\nfinal class Money { ${cuerpo} }\n`;
  const critico = (codigo: string) => `<?php\nnamespace App\\Pagos;\n${codigo}\n`;

  it.each([
    ["use", "use App\\Helpers\\Money;"],
    ["use con alias", "use App\\Helpers\\Money as Plata;"],
    ["use agrupado", "use App\\Helpers\\{\n  Texto,\n  Money,\n};"],
    ["nombre completo", "class P { function a() { return new \\App\\Helpers\\Money; } }"],
    ["namespace importado", "use App\\Helpers;\nclass P { function a() { return Helpers\\Money::x(); } }"],
    ["texto", "class P { public $c = 'App\\\\Helpers\\\\Money'; }"],
  ])("detecta %s", async (_, codigo) => {
    const r = await correr({ "app/Helpers/Money.php": helper(""), "app/Pagos/P.php": critico(codigo) }, { "app/Helpers/Money.php": helper("// x\n") });
    expect(r.nivel).toBe("MEDIO");
    expect(r.textos).toContain("app/Helpers/Money.php lo usa app/Pagos/P.php");
  });

  it("detecta clases del mismo namespace, que no necesitan use", async () => {
    const tarifa = "<?php\nnamespace App\\Pagos;\nclass Tarifa {}\n";
    const r = await correr({ "lib/Tarifa.php": tarifa, "app/Pagos/P.php": critico("class P { function a(Tarifa $t) {} }") }, { "lib/Tarifa.php": tarifa + "// x\n" });
    expect(r.nivel).toBe("MEDIO");
  });

  it("detecta funciones globales", async () => {
    const r = await correr({ "app/helpers.php": "<?php\nfunction redondear($x) {}\n", "app/Pagos/P.php": critico("class P { function a() { return redondear(1); } }") }, { "app/helpers.php": "<?php\nfunction redondear($x) { return 1; }\n" });
    expect(r.nivel).toBe("MEDIO");
  });

  it("detecta una clase borrada que se sigue usando", async () => {
    const r = await correr({ "app/Helpers/Money.php": helper(""), "app/Pagos/P.php": critico("use App\\Helpers\\Money;") }, { "app/Helpers/Money.php": null });
    expect(r.nivel).toBe("MEDIO");
  });

  it("no confunde variables, métodos ni la dirección de la dependencia", async () => {
    const orden = (x: string) => `<?php\nclass Orden { ${x} }\n`;
    const r = await correr(
      { "app/Orden.php": orden(""), "app/Pagos/P.php": critico("class P { function a($orden) { return $orden->orden(); } }") },
      { "app/Orden.php": orden("use \\App\\Pagos\\P;") },
    );
    expect(r.nivel).toBe("BAJO");
  });
});

describe("dependencias Angular", () => {
  const pagos = "web/src/app/pagos/pagos.component.ts";
  const util = "web/src/app/shared/money.ts";

  it.each([
    ["ruta relativa", "import { m } from '../shared/money';", {}],
    ["import dinámico", "const x = import('../shared/money');", {}],
    ["extensión .js", "import { m } from '../shared/money.js';", {}],
    ["alias de tsconfig", "import { m } from '@shared/money';", {
      "web/tsconfig.json": '{\n  // alias\n  "compilerOptions": { "baseUrl": "./", "paths": { "@shared/*": ["src/app/shared/*"], }, },\n}',
    }],
    ["baseUrl", "import { m } from 'src/app/shared/money';", { "web/tsconfig.json": '{"compilerOptions":{"baseUrl":"."}}' }],
    ["index.ts que reexporta", "import { m } from '../shared';", { "web/src/app/shared/index.ts": "export * from './money';\n" }],
  ])("detecta %s", async (_, codigo, extra) => {
    const r = await correr({ [util]: "export const m = 1;\n", [pagos]: codigo + "\n", ...extra }, { [util]: "export const m = 2;\n" });
    expect(r.nivel).toBe("MEDIO");
    expect(r.textos).toContain(util);
  });

  it("detecta el template de un componente", async () => {
    const r = await correr({ "web/src/app/shared/t.html": "a\n", [pagos]: "@Component({ templateUrl: '../shared/t.html' })\n" }, { "web/src/app/shared/t.html": "b\n" });
    expect(r.nivel).toBe("MEDIO");
  });

  it("no sigue dependencias indirectas", async () => {
    const r = await correr(
      { [util]: "export const m = 1;\n", "web/src/app/shared/b.ts": "import { m } from './money';\n", [pagos]: "import '../shared/b';\n" },
      { [util]: "export const m = 2;\n" },
    );
    expect(r.nivel).toBe("BAJO");
  });
});
