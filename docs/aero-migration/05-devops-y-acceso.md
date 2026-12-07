# 05 · Chequeo de acceso (devops) — 2026-12-06

| Herramienta | Estado | Qué permite |
|---|---|---|
| GitHub (`gh`) | OK, cuenta `Nevtep`, repo `Nevtep/thecab`, rama por defecto `main`, remoto SSH | PRs, CI (`gh run`), issues |
| Vercel CLI 64.5 | Autenticado (`hackrapture-6844`), pero el worktree **no está linkeado** | Logs y deploys requieren `vercel link` o `--scope hackrapturegmailcoms-projects`; no verifiqué que ese scope contenga el proyecto de The Cab |
| Railway | **No lo usa el proyecto** (dato del usuario); se ignora | — |
| Trigger.dev | **CLI no instalada** en el worktree (`node_modules` vacío); `trigger.dev` está en devDependencies | `pnpm install` primero; luego `trigger deploy`/`dev`. Sin `TRIGGER_SECRET_KEY` no se pueden ver runs |
| Base de datos | Neon, conectada desde el proyecto de Vercel (dato del usuario). `psql` no está instalado | Consultas vía script con `DATABASE_URL` (drizzle) o instalar `psql` |
| `.env.local` | Existe en el repo principal con datos sensibles; **no lo leo** (el sistema bloqueó el acceso y no lo rodeo). Solo `.env.example` en el worktree | Claves: Moralis, Alchemy, Upstash, Trigger, DB |
| RPC / explorers | Blockscout vía el navegador del panel (curl directo da 403); Basescan/Alchemy no probados sin clave | ABIs y tx para F2-T0 |
| Deploy | Vercel y Trigger despliegan al hacer push a `main` (según el usuario) | No despliego nada sin pedido explícito |

## Qué falta para verificar logs, depurar y desplegar
1. `pnpm install` en el worktree.
2. Un `.env.local` con las claves de **dev** (el usuario las provee o autoriza leerlas de su entorno; no las pido por chat).
3. `vercel link` al proyecto correcto, o confirmar el scope.
5. Acceso de lectura a Trigger (secret key de dev o del proyecto) para ver runs.
