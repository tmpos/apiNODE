# TMPBase Node Port

Port de TMPBase PHP hacia Node.js manteniendo SQLite como almacenamiento principal.

## Arranque

```bash
cd node-port
copy .env.example .env
npm install
npm run dev
```

Dashboard:

- URL: `http://localhost:3000/dashboard`
- Usuario inicial: el valor de `DASHBOARD_EMAIL`
- Password inicial: el valor de `DASHBOARD_PASSWORD`

Si ya existe un usuario en `storage/tmpbase.sqlite`, el password de `.env` no sobrescribe ese usuario.

## Implementado

- Dashboard estilo TMPBase.
- Proyectos con SQLite aislado por proyecto.
- Licencia trial al crear proyecto.
- API keys public/secret.
- CRUD dinamico de tablas y registros.
- Import/export JSON y CSV.
- Licencias, dispositivos autorizados y bloqueados.
- Storage local con subida, listado, descarga y borrado.
- Limpieza de referencias al borrar archivos.
- Backups SQLite.
- Webhooks.
- Logs y metricas.
- Auth del dashboard con sesion y CSRF.
- Realtime por SSE con payload tipo Supabase: `GET /api/:project/realtime?apikey=PUBLIC_KEY`.
- SQL editor para SQLite.
- Migrations con `up_sql` y `down_sql`.
- Functions simples ejecutadas en sandbox VM.
- Database Bridge MySQL a SQLite usando `mysql2`.

## Endpoints nuevos tipo Supabase

- `GET /api/:project/realtime`
- `POST /api/:project/sql`
- `GET|POST /api/:project/migrations`
- `POST /api/:project/migrations/rollback`
- `GET|POST /api/:project/functions`
- `POST /api/:project/functions/:name/invoke`
- `GET|POST /api/:project/database/connections`
- `POST /api/:project/database/connections/:connection/test`
- `DELETE /api/:project/database/connections/:connection`
- `POST /api/:project/database/transfer`

## Realtime

El realtime no envia snapshot inicial ni historial. Solo emite cambios nuevos desde el momento en que el cliente se conecta. Por defecto responde solo metadata y `changes`.

```js
const events = new EventSource('http://localhost:3000/api/PROJECT_UID/realtime?apikey=PUBLIC_KEY');

events.addEventListener('postgres_changes', (event) => {
  const payload = JSON.parse(event.data);
  console.log(payload.eventType, payload.table, payload.changes);
});
```

Payload:

```json
{
  "event": "postgres_changes",
  "eventType": "UPDATE",
  "schema": "public",
  "table": "clientes",
  "commit_timestamp": "2026-07-05T20:10:00.000Z",
  "changes": {}
}
```

Filtros:

- `table=clientes`: solo cambios de una tabla.
- `event=INSERT|UPDATE|DELETE`: solo un tipo de cambio.
- `full=1`: incluye tambien `new` y `old` en el payload.

## Notas

- No necesitas Postgres.
- `mysql2` solo es necesario si usaras Database Bridge.
- Si cambias dependencias, ejecuta `npm install`.
- El realtime actual usa Server-Sent Events; funciona bien para dashboard/web y clientes HTTP. WebSocket puede agregarse encima si hace falta compatibilidad exacta con un cliente existente.
