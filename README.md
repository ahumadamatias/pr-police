# pr-police

Responde una pregunta: **¿este PR se puede mergear sin que lo revise una persona?**

| Resultado | Qué hace falta |
|---|---|
| BAJO | Se puede mergear sin revisión, si el CI está verde |
| MEDIO | Revisa 1 dev |
| ALTO | Revisan 2 personas |

1. ¿Toca algo de `risk-paths.yml`? → ALTO, y termina ahí.
2. ¿Un archivo crítico usa de forma directa lo que cambió? → mínimo MEDIO.
3. La IA contesta las preguntas de `prompt.md`. Solo puede subir el nivel.

Ante cualquier duda (falla la IA, faltan las reglas o alguna no coincide con ningún archivo, hay un binario, el diff es enorme) pide revisión.

## Instalar

```sh
curl -fsSL https://raw.githubusercontent.com/ahumadamatias/pr-police/main/install.sh | sh
```

Queda en `~/.local/bin/pr-police`. Solo necesita git; funciona en Linux y Mac (en Alpine, además, `apk add curl libstdc++ libgcc`).

```sh
pr-police update              # última versión
pr-police update v0.1.0       # una en particular
rm ~/.local/bin/pr-police     # desinstalar
```

## Uso

```sh
pr-police check --sin-ia                              # solo reglas y dependencias, gratis
pr-police check                                       # completo, necesita OPENROUTER_API_KEY
pr-police check --sin-ia --reglas ./risk-paths.yml    # probar reglas que todavía no están en main
```

Analiza commits, no los cambios sin commitear. `pr-police --help` muestra todas las opciones.

## risk-paths.yml

Va en la raíz de cada proyecto y se lee desde la rama base, así un PR no puede cambiar sus propias reglas. Ese archivo y `bitbucket-pipelines.yml` siempre son críticos.

```yaml
criticos:
  - ruta: app/Services/Pagos/**
    motivo: mueve plata
  - ruta: database/migrations/**
    motivo: cambia la base de datos
```

## Medir si se le puede creer

`eval` corre commits ya mergeados y compara con el nivel que les pondrías vos. Termina con error si dijo "sin revisión" en alguno que la necesitaba.

```yaml
# casos.yml
- commit: 4f2a91c
  esperado: ALTO
  titulo: Cambia el redondeo de comisiones
  nota: terminó en revert
```

```sh
pr-police eval casos.yml --reglas risk-paths.yml --repo ../mi-proyecto
```

## Bitbucket Pipelines

Solo comenta: no bloquea el merge. El resultado vale para el commit que dice el comentario: si no es el último del PR, el pipeline no llegó a correr. Necesita dos variables seguras: `OPENROUTER_API_KEY` y `PR_POLICE_BITBUCKET_TOKEN` (token de acceso del repo con permiso de escritura en PRs).

```yaml
pipelines:
  pull-requests:
    '**':
      - step:
          name: pr-police
          clone:
            depth: full
          script:
            - git fetch origin "+refs/heads/$BITBUCKET_PR_DESTINATION_BRANCH:refs/remotes/origin/$BITBUCKET_PR_DESTINATION_BRANCH"
            - curl -fsSL https://raw.githubusercontent.com/ahumadamatias/pr-police/v0.1.1/install.sh | PR_POLICE_VERSION=v0.1.1 sh
            - ~/.local/bin/pr-police check --comentar --json resultado.json || true
          artifacts:
            - resultado.json
```

La versión va fija para que una nueva no cambie los resultados sin aviso. Sirve cualquier imagen que tenga git y curl.

## Qué no detecta

- Bugs: riesgo bajo no significa que el código esté bien.
- Dependencias indirectas, ni las de Laravel por eventos, configuración, rutas, vistas o facades. Si algo así es crítico, va en `risk-paths.yml`.

## Desarrollo

```sh
npm install
npm test
npm run dev -- check --sin-ia --repo ../mi-proyecto
npm run build                 # ejecutable de esta máquina, en dist/
```

Para publicar: `npm version patch && git push --follow-tags`. GitHub Actions prueba los ejecutables y crea la versión.
