# Seguridad — controles implementados

Amenazas y riesgos: `THREAT_MODEL.md`. Este archivo lista **solo lo que está implementado y probado**.

| Control | Dónde | Prueba |
|---|---|---|
| Backend sin puerto TCP: Unix socket con permisos `0600` en directorio `0700` | `backend/app/main.py` (`bind_private_socket`) | `test_process.py::test_socket_auth_and_permissions` |
| El backend se niega a usar un directorio ajeno para el socket | `core/config.py::prepare_dirs` | `test_refuses_foreign_socket_dir` |
| Token de sesión aleatorio (32 bytes de `/dev/urandom`) entregado por stdin, nunca por argumentos ni entorno | `src-tauri/src/backend.rs` | manual (`ps` no lo muestra) |
| Toda petición exige token; comparación en tiempo constante | `core/security.py` | `test_security.py` (6 casos) |
| `/docs` y `/openapi.json` desactivados en ejecución | `api/app.py` | `test_docs_disabled` |
| Errores sin trazas ni detalles internos | `api/app.py` | — |
| Backend termina si la app muere (EOF en stdin) | `main.py` | `test_exits_when_parent_closes_stdin` + prueba manual con `kill -9` |
| Proxy Rust: lista blanca de métodos, ruta `/api/v1/*` saneada, límites de tamaño | `src-tauri/src/proxy.rs`, `lib.rs` | `cargo test` (3 pruebas) |
| Capabilities mínimas: solo `core:event:default` y los 2 comandos propios | `capabilities/default.json`, `build.rs` | — |
| CSP estricta (sin scripts externos ni `eval`), `freezePrototype` | `tauri.conf.json` | — |
| Proceso backend con entorno limpio (`env_clear`) | `backend.rs` | — |
| Backend empaquetado con `python -I` (ignora variables `PYTHON*` y site del usuario) | `build-backend-runtime.sh` | prueba manual del `.app` |
| Datos, BD y copias con permisos `0700`/`0600` | `config.py`, `migrate.py` | `test_db_file_is_private` |
| Importar solo rutas elegidas por el usuario (selector nativo o soltar), de un solo uso y con caducidad | `src-tauri/src/grants.rs`, `lib.rs` | `cargo test` (grants) |
| Endpoints internos bloqueados para la UI (incl. `%xx` y `//`) y exigencia de cabecera del núcleo en el backend | `proxy.rs`, `routes/internal.py` | `cargo test`, `test_internal_requires_core_header` |
| Tipo real del archivo por *magic bytes*; extensión falsa, binario como texto, vacío → rechazo con mensaje | `pipelines/files.py` | `test_rejected_on_import` (6 casos) |
| Límites de tamaño por tipo, páginas de PDF, duración de audio, filas CSV; zip-bomb en DOCX | `core/limits.py`, `extractors.py` | `test_fails_during_processing` |
| Copia inmutable (`0400`) con nombre UUID: el nombre original nunca se usa como ruta | `files.py` | `test_original_name_never_used_as_path` |
| Extracción en subproceso aislado (`python -I`), timeout y límite de CPU | `extract/runner.py` | PDF corrupto → `failed` sin afectar al backend |
| El contenido importado se muestra como texto (React escapa), nunca como HTML | `SourceDetail.tsx` | — |
| Modelos descargados solo a petición, URL fija HTTPS, tamaño y SHA-256 verificados antes de usarlos | `stt/models.py` | `test_download_verifies_hash` |
| Protocolo `asset` limitado a `$APPDATA/sources/*/normalized.wav` (ni BD, ni originales, ni modelos) | `tauri.conf.json` | — |
| Grabaciones: carpetas con nombre UUID validado (recuperar/descartar no aceptan rutas), permisos `0700` | `recorder.rs` | `ids_are_uuid_only` |
| Sin procesos huérfanos: whisper/ffmpeg registrados y terminados al salir; huérfano de un `kill -9` eliminado al reanudar | `core/children.py`, `whisper_cpp.kill_stale` | prueba E2E manual (registrada en TESTING.md) |
| Solo el núcleo marca un audio como `recording` (campo del endpoint interno) | `routes/internal.py` | `test_recording_import_kind` |
| El LLM solo se contacta en `127.0.0.1` (se rechaza cualquier otro host); sin herramientas ni acceso a red | `llm/ollama.py` | `test_ollama_only_local_and_down` |
| Contenido importado delimitado como datos; se neutralizan `</fuente>` y los ids de fragmento falsos `[A1]` del texto | `generation/prompts.py` | `test_untrusted_content_cannot_escape_delimiters` |
| Citas verificadas: solo ids entregados al modelo en esa llamada; las inventadas se descartan y se cuentan; un punto sin cita válida no se guarda | `generation/docs.py` | `test_validate_drops_invented_citations` |
| Documentos y sus fuentes, siempre de la misma asignatura y del mismo propietario (servicio + trigger) | `services/documents.py`, `0004` | `test_documents_respect_subject_and_owner` |
| Asistente: el ámbito se aplica en SQL en ambas búsquedas (palabras y vectores), siempre con el propietario; un chunk no puede pertenecer a otra asignatura (trigger) | `rag/scope.py`, `0005` | `test_scope_subject_never_leaks`, `test_scope_never_crosses_users`, `test_scope_isolation_in_answers` |
| Asistente: fuentes delimitadas como datos, respuesta solo con citas verificadas; sin cita válida → «no encontrado» (nunca se muestra texto sin respaldo); sin fragmentos relevantes no se llama al modelo. Excepción deliberada (0.7.2, decidida por el usuario): las peticiones de **crear** sin respaldo en las fuentes se responden con conocimiento general del modelo local, sin citas y con aviso visible «sin respaldo en tus fuentes»; en ese caso no se envía ningún fragmento al modelo | `rag/answer.py` | `test_injected_instructions_stay_as_data`, `test_not_found_when_model_says_so_or_cites_nothing`, `test_create_with_general_knowledge_when_not_in_sources`, `test_questions_still_answer_only_from_sources` |
| Exámenes: cada pregunta guardada tiene al menos una cita que aparece literalmente en su segmento (offsets verificados); id de fragmento inventado o cita parafraseada → descartada | `generation/exam.py::find_quote`, `check_question` | `test_find_quote_is_literal`, `test_exam_end_to_end_with_literal_evidence` |
| Flashcards: cada tarjeta guardada tiene su cita literal en el segmento (offsets verificados); cita inventada → descartada; revisor separado; fuentes delimitadas como datos | `generation/cards.py::check_card`, `judge_messages` | `test_check_card_requires_literal_quote`, `test_card_prompt_treats_sources_as_data`, `test_deck_end_to_end` |
| Flashcards y estadísticas: todo filtrado por propietario de la asignatura (mazo, tarjeta, cola de repaso, estadísticas) | `services/flashcards.py`, `services/stats.py` | `test_edit_suspend_delete_and_isolation` |
| Exámenes: la API no devuelve la respuesta correcta ni la evidencia antes de comprobar o entregar (también en los escritos a mano; sus respuestas solo salen por `GET /exams/{id}/manual`, para el editor del dueño); la hora límite se impone en el backend | `routes/exams.py`, `services/exams.py` | `test_practice_attempt_hides_answers_until_checked`, `test_timed_attempt_closes_when_time_is_over` |
| Corrección por IA: la respuesta del estudiante va delimitada como datos (etiqueta neutralizada), salida con esquema (0 / 0,5 / 1) y marcada «Corregida por IA» | `generation/grading.py` | `test_student_answer_cannot_escape_delimiter`, `test_short_answers_are_graded_by_ai` |
| Consulta FTS construida solo con palabras entre comillas (sin operadores del usuario) | `rag/search.py::fts_query` | `test_fts_query_is_safe` |
| Vínculos solo dentro de la misma asignatura (servicio + trigger) | `services/sources.py`, `0002` | `test_links_must_be_same_subject` |
| Claude desactivado por defecto; ningún byte sale sin un consentimiento válido para esa tarea, vía y modelo | `services/cloud.py::authorize`, `services/engine.py` | `test_disabled_by_default_and_nothing_leaves_without_consent` |
| Consentimiento «una vez» ligado a un trabajo y a las fuentes/fragmentos mostrados; «sesión» ligado al arranque del backend; revocable | `services/cloud.py`, `services/cloud_preview.py` | `test_consent_only_covers_the_previewed_sources`, `test_session_consent_lasts_until_restart_and_can_be_revoked`, `test_chat_sends_exactly_the_previewed_fragments` |
| Límite mensual por vía comprobado antes de cada llamada; registro de envíos sin contenido | `services/cloud.py::Gate` | `test_monthly_limit_blocks_and_continues_locally` |
| Clave API solo en el Keychain; la API devuelve solo los 4 últimos caracteres | `core/secrets.py`, `routes/cloud.py` | `test_api_key_lives_in_keychain_not_in_db` |
| Plan de Claude: solo se ejecuta el binario oficial, sin herramientas, MCP ni ajustes, sin variables `ANTHROPIC_*`; nunca se leen sus credenciales; el prompt no puede ser un comando «/». De `claude auth status` solo se leen sesión, método y plan (nunca el correo ni la organización). Se ejecuta sin estadísticas de uso, informes de errores, encuestas ni autoactualización (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` y afines) | `llm/claude_code.py` | `test_plan_via_runs_claude_code_without_tools_or_credentials`, `test_prompt_never_starts_with_a_slash_command` |
| Límite del cuerpo de las peticiones también en el backend (además del proxy): 413 por encima de 16 MB, 411 sin `Content-Length` | `core/security.py::BodyLimitMiddleware` | `test_request_size_is_limited` |
| Cada trabajo de la cola pertenece al dueño de lo que procesa (fuente, apunte, mazo, examen, intento, mensaje); otro usuario no lo ve ni lo cancela | `routes/jobs.py` | `test_another_owner_cannot_reach_or_change_anything` |
| Neutralización de delimitadores resistente a Unicode: se normaliza (NFKC, sin caracteres invisibles) lo que sigue a cada `<` o `[` (y sus variantes de ancho completo o CJK) antes de compararlo | `generation/prompts.py::neutralize` | `tests/test_injection.py` |
| Corrección por IA: enunciado, rúbrica y evidencia tampoco pueden cerrar ni abrir `<respuesta_estudiante>` | `generation/grading.py` | `test_grading_prompt` |
| XML hostil en DOCX (XXE, entidades en expansión) nunca se resuelve | `extractors.py` (python-docx/lxml sin red ni entidades) | `test_hostile_xml_in_docx_is_never_expanded` |
| DAST propio: las 92 operaciones exigen token; con otro propietario, ninguna ruta lee ni modifica nada (hash de la BD idéntico); más de 2.000 entradas hostiles sin ningún 5xx ni traza | `tests/test_dast.py` | 4 pruebas |
| E2E en WebKit (el motor del WebView de macOS) con el backend real: flujos principales, consentimiento de Claude y sala en vivo | `app/e2e/` | 8 pruebas Playwright |
| Sala en vivo: servidor aparte, solo en la IP de la Wi-Fi (en el puerto 80 escucha en 0.0.0.0 porque macOS lo exige sin administrador, y descarta toda conexión que no llegue por esa IP) y solo mientras hay una sala abierta; solo rutas `/s/<CÓDIGO>/…` del participante; la API principal sigue en el Unix socket | `live/room.py` | `test_room_server_only_serves_the_room`, `test_graded_session_end_to_end`, `test_port_80_only_answers_on_the_wifi_ip` |
| Sala por internet (Cloudflare): solo si el usuario la activa tras un aviso, en cada sala; dirección aleatoria temporal; se cierra con la sala, al desactivarla o si el backend muere; `CF-Connecting-IP` solo se acepta con el túnel activo y desde la IP del propio Mac | `live/tunnel.py`, `live/room.py` | `test_tunnel_gives_phones_the_internet_address`, `test_rate_limits_use_the_real_phone_ip_only_through_the_tunnel`, `test_tunnel_failures_are_reported`, `test_cloudflared_dies_with_the_backend` |
| Sala: código de 8 caracteres aleatorio (`secrets`), token por dispositivo guardado como SHA-256, 600 peticiones/min por IP, bloqueo tras 30 códigos erróneos en 10 min, cuerpo ≤ 20 KB, ≤ 40 participantes, cola de conexiones 128 | `live/room.py`, `services/live.py` | `test_room_server_only_serves_the_room`, `test_twenty_phones_at_once` |
| Sala: las respuestas correctas y la corrección nunca salen del Mac antes de publicar; orden de preguntas y opciones distinto por persona; página con CSP `default-src 'none'` + nonce, sin recursos externos y solo `textContent` | `services/live.py::state_for`, `live/room.html` | `test_graded_session_end_to_end` |
| Concurso: la respuesta correcta y el reparto por opción solo salen (al teléfono y a la vista del proyector) con la pregunta cerrada; una respuesta por persona y pregunta, solo con la pregunta abierta; el tiempo se mide en el Mac (adelantar el reloj del teléfono no da puntos) | `services/quiz.py` | `test_quiz_round_trip`, `test_quiz_time_runs_out_and_needs_objective_questions` |
| Sala: detección de intentos HTTPS (TLS en el puerto HTTP) para avisar al profesor; CSV exportado sin fórmulas ejecutables | `live/room.py`, `app/src/lib/live.ts` | `test_netcheck.py`, `live.test.ts` |

Informe completo de la Fase 9 (SAST, SCA, DAST, fuzzing, prompt injection, rendimiento): `QA_REPORT.md`.

## Empaquetado y actualizaciones (Fase 10)
| Medida | Dónde | Comprobación |
|---|---|---|
| Actualizaciones firmadas (minisign/Ed25519): la clave privada nunca entra en el repositorio (`~/.tauri/`, 0600); la app solo instala archivos firmados con su clave pública | `tauri.conf.json` (`plugins.updater`), `src/updater.rs` | `scripts/smoke-bundle.py` (firma válida; un archivo alterado se rechaza) |
| Sin consultas automáticas: GitHub solo se contacta al pulsar «Buscar actualizaciones» | `components/Updates.tsx` | revisión |
| FFmpeg y whisper.cpp compilados desde el código fuente oficial verificado con SHA-256; FFmpeg LGPL sin red (`--disable-network`) ni bibliotecas externas; solo enlazan bibliotecas del sistema | `scripts/build-native-tools.sh` | el script falla si no; `smoke-bundle.py` |
| El backend empaquetado arranca con un entorno limpio (`env_clear`) y el PATH de la app primero (sus propias herramientas antes que Homebrew) | `src/backend.rs` | `smoke-bundle.py` |
| El asistente solo descarga modelos del catálogo (nunca un nombre arbitrario); el botón de Ollama abre una URL fija en Rust | `services/setup.py`, `lib.rs::open_ollama_download` | `test_setup.py` |
| Runtime reforzado con un único permiso: micrófono (`com.apple.security.device.audio-input`), con su texto de uso | `Entitlements.plist`, `Info.plist` | `smoke-bundle.py` |
| Firma *ad hoc*, sin notarización (uso personal; ARCHITECTURE §15). Descargada de internet, macOS pide «Abrir igualmente» la primera vez | `tauri.bundle.conf.json` | `codesign --verify --deep --strict` en `smoke-bundle.py` |

## Reportar un problema
Proyecto personal: abre una nota en `TASKS.md` con la etiqueta `[SEGURIDAD]`.
