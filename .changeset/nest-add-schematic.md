---
'@eleven-labs/nest-profiler': minor
---

Set up the profiler with `nest add @eleven-labs/nest-profiler`. In an application created with `nest new`, the command installs the profiler as a dev dependency with `nestjs-cls`, adds the dev entrypoint (`main-dev.ts`, `app.dev.module.ts`, `profiling/profiling.module.ts`), moves `main.ts` into a shared `bootstrap.ts`, keeps the dev files out of `tsconfig.build.json` and points `start:dev` at `main-dev`. It wires the collectors matching the application's dependencies, or those given with `--collectors`. A `main.ts` it cannot rewrite safely is left untouched, with the steps left to do.
