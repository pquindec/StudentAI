# StudentAI

> Convierte tus clases en apuntes, exámenes y tarjetas de repaso con IA que funciona en tu propio ordenador.

Asistente de estudio para macOS (Apple Silicon). Graba o importa clases y documentos, los transcribe y genera apuntes, resúmenes, exámenes y flashcards **basados solo en tus fuentes**. La IA se ejecuta en local por defecto; la nube (Claude) es opcional y siempre con tu consentimiento. En la app aparece como «AI Study Assistant».

**Autor:** Paúl André Quinde Cruz · [LinkedIn](https://www.linkedin.com/in/paulquinde)

## Estado
- **Terminado (fases 2–10):** asignaturas e importación de documentos, grabación y transcripción local, apuntes y resúmenes, asistente con citas a tus fuentes (RAG), exámenes con corrección por IA, flashcards con repetición espaciada (FSRS), Claude opcional con consentimiento, examen en vivo en el aula desde el móvil y empaquetado (.dmg con actualizador).
- **En curso:** Fase 11, práctica de conversación en inglés por voz.
- Pendiente: la prueba del examen en vivo en un aula real. Aún no hay una versión publicada. Detalle en `TASKS.md` y `CHANGELOG.md`.

## Arquitectura en una línea
Tauri 2 (Rust) + React/TypeScript → proxy Rust → **FastAPI en Unix socket privado** → SQLite · whisper.cpp · Ollama. Detalle en `ARCHITECTURE.md`.

## Algunos datos medidos
- Una clase de 1 h se transcribe en unos 3 minutos en un MacBook Pro M5 (`BENCHMARKS.md`).
- Auditoría de seguridad propia (SAST, dependencias, DAST, fuzzing y prompt injection): 0 hallazgos críticos o altos; los medios y bajos se corrigieron con una prueba que los reproduce (`QA_REPORT.md`).

## Cómo se construyó
StudentAI lo he diseñado y dirigido yo, y gran parte del código se ha escrito con **Claude Code** (Anthropic), un asistente de programación con IA. Mi trabajo:
- Definir el producto, el alcance y el plan por fases, y aprobar cada fase antes de pasar a la siguiente (`TASKS.md`).
- Tomar las decisiones de arquitectura, privacidad y seguridad, registradas como ADR (`ARCHITECTURE.md`).
- Revisar cada entrega, probar la app con uso real y validar con pruebas automáticas, benchmarks y la auditoría de seguridad.

Las instrucciones permanentes que sigue Claude Code en este proyecto están en `CLAUDE.md`, y los commits generados con su ayuda lo indican con `Co-Authored-By`.

## Estructura
```
app/            Frontend React + Tauri (src-tauri/ = núcleo Rust)
backend/        API FastAPI (Python 3.13, uv)
bench/          Benchmarks de modelos (Fase 0.5)
scripts/        check.sh (todas las pruebas) · build-backend-runtime.sh (empaquetado)
```

## Empezar
Ver `INSTALLATION.md`. Resumen:
```bash
cd backend && uv sync            # backend
cd ../app && npm install         # frontend
npm run tauri dev                # abre la app
../scripts/check.sh              # lint + tipos + pruebas
```

## Documentación
| Archivo | Contenido |
|---|---|
| `ARCHITECTURE.md` | Decisiones (ADR), procesos, modelo de datos, flujos, memoria, riesgos |
| `BENCHMARKS.md` | Medidas reales de modelos en el Mac M5 24 GB |
| `TASKS.md` | Plan por fases y estado |
| `INSTALLATION.md` | Requisitos e instalación |
| `API_DOCUMENTATION.md` | Contrato UI ↔ backend |
| `DATABASE.md` | Reglas de la base de datos y migraciones |
| `SECURITY.md` · `THREAT_MODEL.md` | Controles de seguridad y amenazas |
| `QA_REPORT.md` | Informe de QA y seguridad |
| `TESTING.md` | Estrategia y comandos de prueba |
| `CHANGELOG.md` | Historial de cambios |
| `CLAUDE.md` · `PROJECT_CONTEXT.md` | Instrucciones y contexto para Claude Code |

## Licencia
© 2026 Paúl André Quinde Cruz. **Todos los derechos reservados.** El código se publica solo para consulta: no se permite usarlo, copiarlo, modificarlo, distribuirlo ni explotarlo comercialmente sin autorización previa y por escrito del autor. Ver `LICENSE`.
