---
'sendwend': minor
---

`postgresJsStore` runs its queries as named prepared statements on a Hyperdrive connection string, as Cloudflare asks for postgres.js (with `prepare: false`, Hyperdrive's transaction pool can pin connections and hang queries). A query with parameters no longer costs a round trip to describe it every time it runs, and queries pipeline on the Worker's one connection: a new segment's first sweep over 18.8k profiles at 50 ms to the database went from 220 s (8 sweeps) to 128 s (5 sweeps), with the same memberships. Other connection strings keep unnamed statements, for poolers that do not carry named ones across connections (RDS Proxy, PgBouncer before 1.21); `prepare` on `postgresJsStore` and `postgresJsPool`, and a third argument to `postgresJsClient`, set it either way.
