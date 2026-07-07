# TMPBase Node Professional Roadmap

Estado actual: el port Node replica el modelo principal del PHP con SQLite central y SQLite por proyecto. Ya existe dashboard, API dinamica, licencias, storage local, backups SQLite, webhooks basicos, import/export, logs y metricas simples.

Actualizacion aplicada:

- Dashboard protegido con login, sesiones SQLite y CSRF en formularios POST.
- Realtime por SSE para eventos de registros.
- SQL editor para SQLite con bloqueo de operaciones peligrosas.
- Migraciones `up_sql` / `down_sql`.
- Functions simples en sandbox VM.
- Database Bridge MySQL a SQLite usando `mysql2`.
- Storage con limite de subida, limpieza de directorios y limpieza de referencias al borrar archivos.
- Rate limit por API key.

## Brechas criticas para nivel profesional

### 1. Seguridad del panel

- Implementar instalador real.
- Implementar login/logout con sesiones.
- Proteger todas las rutas web administrativas.
- Agregar CSRF a formularios.
- Agregar roles de usuario.
- Hash de password con `bcrypt` o `argon2`.
- Bloqueo/rate-limit para login.

### 2. API keys y permisos

- Mantener modos actuales: `public_read`, `private`, `secret_only`, `blocked`.
- Agregar scopes por key: read, write, delete, schema, storage, licenses.
- Guardar hashes de keys, no keys en texto plano.
- Rotacion de keys con historial/revocacion.
- Rate limit real por key/IP.

### 3. Realtime

- Portar servidor WebSocket del PHP a Node.
- Mantener protocolo actual:
  - `subscribe`
  - `unsubscribe`
  - eventos `record.created`, `record.updated`, `record.deleted`, etc.
- Autenticar por public/secret key.
- Canales por proyecto y tabla.
- Reconexion/heartbeat.
- Opcional: bridge hacia Supabase Realtime/Broadcast si se configura Supabase.

### 4. Storage profesional

- Completar limpieza de referencias al borrar imagenes.
- Generar thumbnails.
- Validar MIME real y extension.
- Limitar tamano por tipo.
- Bucket/local driver intercambiable:
  - local filesystem
  - Supabase Storage
  - S3 compatible
- URLs firmadas opcionales.

### 5. SQL Editor

- Portar editor SQL contra SQLite del proyecto.
- Detectar read-only vs write.
- Requerir confirmacion para writes.
- Limitar resultado a 200 filas.
- Registrar hash del SQL en logs.
- Agregar timeout.

### 6. MySQL Sync / Database Bridge

- Portar conexiones externas MySQL.
- Cifrar passwords con key local.
- Probar conexion.
- Listar tablas MySQL.
- Transferir:
  - SQLite -> MySQL
  - MySQL -> SQLite
- Modos:
  - append
  - upsert
  - replace

### 7. Functions

- No usar `eval` directo como PHP.
- Ejecutar funciones en sandbox:
  - `vm2` o worker aislado
  - timeout
  - memoria limitada
  - sin acceso libre a filesystem/red
- Eventos:
  - record.created
  - record.updated
  - record.deleted
  - table.created
  - table.deleted

### 8. Migraciones

- Portar migraciones por proyecto.
- Leer `storage/migrations/*.up.sql` y `*.down.sql`.
- Tabla `_migrations`.
- Batches.
- Rollback.

### 9. Backups

- Ya existe backup SQLite basico.
- Falta:
  - backup central `tmpbase.sqlite`
  - backup de uploads
  - backup completo por proyecto
  - restore seguro con backup preventivo
  - descarga global
  - retencion automatica

### 10. Observabilidad

- Logs estructurados.
- Request IDs.
- Error logs.
- Metricas por proyecto:
  - API calls
  - storage usage
  - records created/updated/deleted
  - webhook failures
- Health checks:
  - database
  - storage
  - realtime

### 11. Limpieza tecnica

- Eliminar servicios Postgres no activos o moverlos a `src/services/postgres/`.
- Separar HTML views en templates o componentes.
- Agregar tests contractuales comparando PHP vs Node.
- Agregar OpenAPI/Swagger.
- Agregar Dockerfile Node.
- Agregar script de migracion desde el PHP existente.

## Funcionalidades tipo Supabase a agregar

- Auth de usuarios finales por proyecto.
- JWT por proyecto.
- Row-level policies equivalentes a RLS, implementadas en capa API.
- Storage buckets por proyecto.
- Realtime por tabla.
- Edge/functions equivalentes con sandbox.
- REST dinamico con filtros avanzados.
- API docs generadas por schema.
- Webhooks con retry y cola.

## Prioridad recomendada

1. Seguridad del panel: auth, sesiones, CSRF.
2. Limpiar servicios no activos y estabilizar SQLite.
3. Realtime Node.
4. SQL Editor SQLite.
5. MySQL Sync.
6. Storage profesional con thumbnails y limpieza de referencias.
7. Functions sandbox.
8. Migraciones.
9. OpenAPI + tests contractuales.
