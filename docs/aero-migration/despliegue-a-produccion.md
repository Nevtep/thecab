# Despliegue de la migración a Aero en producción

Guía para el PR `aero-migration` → `main`. Los pasos los ejecuta el usuario. Un merge a `main` despliega solo la web y los workers, así que los pasos 1 a 3 van **antes** de mergear.

## Pasos

1. **Backup** de la base de producción.
2. **Variables** (web y workers de Trigger):
   - Agregar `ENVIO_API_TOKEN`. Es obligatoria: sin ella falla la validación de entorno (`ENV_VALIDATION_ERROR`), no solo la carga de historial.
   - `MORALIS_API_KEY` y `TRIGGER_QUEUE_MORALIS_CONCURRENCY` ya no se usan; se pueden quitar después de confirmar que todo funciona.
   - Vercel, revisado el 2026-12-08 (solo nombres): `ENVIO_API_TOKEN` está en Production; `ENVIO_API_TOKEN` y `TRIGGER_SECRET_KEY` faltan en Preview. Las variables de los workers en Trigger.dev no se revisaron.
3. **Migraciones** 0016 a 0019, desde `apps/web`, con `DATABASE_URL` apuntando a producción:

   ```bash
   pnpm db:migrate
   ```

4. **Merge** del PR a `main`. Despliega solo: la web (Vercel) y los workers (app de Trigger.dev en GitHub). No hace falta `pnpm trigger:deploy`.
5. **Comprobar** que el check "Trigger.dev deployment (…:prod)" del commit en `main` y el despliegue de Vercel terminen bien.
6. **Volver a analizar** las wallets: lo guardado se calculó con la lógica anterior.
7. **Revisar** Overview, Pools, Deposits, Rewards, Governance y Activity con una wallet conocida.

## Cómo se despliega

Revisado el 2026-12-08: configuración del proyecto en Vercel, checks de GitHub y documentación de la integración (https://trigger.dev/docs/vercel-integration). El panel de Trigger.dev no se revisó.

- Vercel: rama de producción `main`, raíz `apps/web`, build `next build`. **No corre migraciones.**
- Trigger.dev: el último commit de `main` tiene un despliegue a `prod` hecho por su app de GitHub (versión 20260803.1).
- `TRIGGER_SECRET_KEY` y `TRIGGER_VERSION` en Vercel los administra la integración.
- La integración puede copiar variables de Vercel a Trigger.dev antes de cada build, pero **no las de tipo Sensitive**. `ENVIO_API_TOKEN` es Sensitive: hay que crearla a mano en Trigger.dev, entorno Production.

## Qué cambian las migraciones

| Migración | Efecto sobre datos |
| --- | --- |
| 0016 | Borra eventos de dominio duplicados (queda uno por transacción) y cambia su identidad. Son datos derivados |
| 0017 | Quita un valor por defecto; no toca filas |
| 0018 | Borra puntos de precio duplicados, reapunta las valuaciones y **copia** `price_points` a `engine_v2_price_points` |
| 0019 | Elimina la tabla `price_points`, ya copiada por la 0018 |

## Volver atrás

Las migraciones no tienen script inverso. Para volver a la versión anterior hay que restaurar el backup del paso 1 y volver a desplegar el `main` previo con sus variables.

Entre el paso 3 y el fin del despliegue la versión anterior de la web y de los workers corre contra el esquema nuevo y puede fallar: conviene hacerlo de corrido y sin análisis en curso.
