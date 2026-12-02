---
'@eleven-labs/nest-profiler': patch
---

Profile the root route `/` on Express 5. The profiler middleware was registered on `*path`, which path-to-regexp 8 never matches against `/`, so requests to the root of an application got no profile and no `X-Debug-Token` header. It now uses `{*path}`. Fastify was not affected.
