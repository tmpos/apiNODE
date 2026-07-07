# TMPBase PHP to Node Parity

Este archivo mapea las funciones del PHP original contra el port Node SQLite.

## API REST cubierta

- `POST /api/license/validate`
- `POST /api/license/use`
- `POST /api/license/connect`
- `GET /api/license/info`
- `POST /api/license/info`
- `GET /licenses/info`
- `POST /licenses/info`
- `POST /api/project/create`
- `GET /api/:project/health`
- `DELETE /api/:project`
- `GET /api/:project/sync`
- `GET /api/:project/schema`
- `GET /api/:project/schema/tables`
- `GET /api/:project/schema/tables/:table`
- `POST /api/:project/schema/tables/batch`
- `GET /api/:project/:table`
- `POST /api/:project/:table`
- `DELETE /api/:project/:table`
- `GET /api/:project/:table/:uid`
- `PUT /api/:project/:table/:uid`
- `DELETE /api/:project/:table/:uid`
- `POST /api/:project/:table/bulk`
- `POST /api/:project/:table/upsert`
- `GET /api/:project/:table/export`
- `GET /api/:project/:table/sync`
- `GET /api/:project/:table/modified-since`
- `GET /api/:project/licenses`
- `POST /api/:project/licenses`
- `GET /api/:project/licenses/:uid`
- `PUT /api/:project/licenses/:uid`
- `DELETE /api/:project/licenses/:uid`
- `GET /api/:project/licenses/:uid/devices`
- `POST /api/:project/licenses/:uid/authorize-device`
- `POST /api/:project/licenses/:uid/status`
- `POST /api/:project/storage/upload`
- `GET /api/:project/storage/files`
- `GET /api/:project/storage/:uid`
- `DELETE /api/:project/storage/:uid`
- `GET /api/:project/backups`
- `POST /api/:project/backups`
- `DELETE /api/:project/backups/:uid`

## Panel web cubierto

- `/dashboard`
- `/projects`
- `/projects/:uid`
- `/projects/:uid/tables`
- `/projects/:uid/tables/:table`
- tabs principales: `tables`, `settings`, `backups`, `storage`, `webhooks`, `licenses`, `logs`, `metrics`
- tabs de tabla: `data`, `structure`, `api`, `settings`
- crear proyecto
- borrar proyecto
- regenerar keys
- crear tabla
- borrar todas las tablas
- crear/editar/borrar registros
- bulk delete
- crear/borrar campos
- truncar/borrar tabla
- importar CSV/JSON
- exportar CSV/JSON
- sync web
- factura HTML compatible con el fallback PHP

## Modelo de base de datos

- Igual que PHP: SQLite central en `storage/tmpbase.sqlite`.
- Igual que PHP: un SQLite por proyecto en `storage/projects/{uid}/database.sqlite`.
- Igual que PHP: backups con copia SQLite/VACUUM INTO.
- Igual que PHP: storage local en `storage/uploads`.

## Pendiente para paridad completa del panel PHP

- Login/instalador con sesiones como el PHP.
- MySQL Sync / DatabaseBridge completo.
- SQL Editor contra SQLite y conexiones externas.
- Diagrama visual de relaciones.
- Functions con sandbox seguro.
- Migraciones SQL por proyecto.
- Realtime Node WebSocket compatible con el servidor Ratchet original.
