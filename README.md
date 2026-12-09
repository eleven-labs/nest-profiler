# nest-profiler

<p align="center">
  <a href="https://eleven-labs.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/eleven-labs-white.svg">
      <img alt="Powered &amp; maintained by Eleven Labs" src="assets/eleven-labs-dark.svg" width="180">
    </picture>
  </a>
</p>

<p align="center"><em>Powered &amp; maintained by <a href="https://eleven-labs.com">Eleven Labs</a></em></p>

<p align="center">
  <a href="https://github.com/eleven-labs/nest-profiler/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/eleven-labs/nest-profiler/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://github.com/eleven-labs/nest-profiler/actions/workflows/quality.yml"><img alt="Quality" src="https://github.com/eleven-labs/nest-profiler/actions/workflows/quality.yml/badge.svg" /></a>
  <a href="https://codecov.io/gh/eleven-labs/nest-profiler"><img alt="Coverage" src="https://codecov.io/gh/eleven-labs/nest-profiler/branch/main/graph/badge.svg" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
</p>

<p align="center">
  <a href="https://nest-profiler.eleven-labs.com"><img alt="Documentation" src="https://img.shields.io/badge/docs-nest--profiler.eleven--labs.com-e5225a" /></a>
  <img alt="Node &gt;= 22" src="https://img.shields.io/badge/node-%3E%3D22-3c873a" />
  <img alt="Built with NestJS" src="https://img.shields.io/badge/built%20with-NestJS-ea2845" />
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white" />
  <img alt="Code style: Prettier" src="https://img.shields.io/badge/code_style-prettier-ff69b4?logo=prettier&logoColor=white" />
</p>

<p align="center">
  <a href="https://conventionalcommits.org"><img alt="Conventional Commits" src="https://img.shields.io/badge/Conventional%20Commits-1.0.0-fe5196?logo=conventionalcommits&logoColor=white" /></a>
  <a href=".github/dependabot.yml"><img alt="Dependabot enabled" src="https://img.shields.io/badge/Dependabot-enabled-025E8C?logo=dependabot&logoColor=white" /></a>
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" /></a>
</p>

A request profiler for NestJS. Every HTTP request, GraphQL operation, consumed message and CLI command gets a unique token, and the `/_profiler` UI shows what it did: SQL and MongoDB queries, outgoing HTTP calls, cache hits and misses, logs, exceptions and performance spans. Slow queries and **N+1 patterns** are flagged automatically. Inspired by Symfony's Web Profiler.

The core package provides the profiler engine, storage and UI. Optional collector packages each add a dedicated panel as a self-contained NestJS module.

![Profiler UI — the sidebar of views and the HTTP list with its filters](docs/public/screenshots/profiler/profiles-list.png)

## Compatibility

| Profiler packages | NestJS 11 | NestJS 12 |
| ----------------- | --------- | --------- |
| 1.4.0 and later   | Yes       | Yes       |
| 1.0.0 to 1.3.x    | Yes       | No        |

- Node.js 22 or newer (22.12 or newer on NestJS 12, which ships its packages as ESM).
- CommonJS and ESM applications, on Express or Fastify.
- On NestJS 12, the MikroORM collector needs `@mikro-orm/nestjs` 7.1 or later and the RabbitMQ collector needs `@golevelup/nestjs-rabbitmq` 9.1 or later.

See [Getting started](https://nest-profiler.eleven-labs.com/docs/getting-started#requirements) and [Troubleshooting](https://nest-profiler.eleven-labs.com/docs/troubleshooting#err_require_esm-on-nestjs-12) for the details.

## Installation

Packages are published to the public **npm** registry, no authentication required. In an application created with `nest new`, one command sets the profiler up and wires the collectors matching your dependencies:

```bash
nest add @eleven-labs/nest-profiler
```

To set it up by hand, install it as a **dev dependency**: the profiler is a development tool, so production never installs it:

```bash
pnpm add -D @eleven-labs/nest-profiler nestjs-cls
```

Bundle it — with every collector you add — in one module, and load that module from a dev-only entrypoint (`main-dev.ts` booting an `AppDevModule` that imports `AppModule` and `ProfilingModule`); production keeps running `main.ts`, untouched:

```ts title="profiling/profiling.module.ts"
import { ProfilerModule } from '@eleven-labs/nest-profiler';
import { TypeOrmCollectorModule } from '@eleven-labs/nest-profiler-typeorm';

@Module({
  imports: [
    ProfilerModule.forRoot({ isGlobal: true }),
    TypeOrmCollectorModule.forRoot({ slowThreshold: 50 }),
  ],
})
export class ProfilingModule {}
```

The [Getting started](https://nest-profiler.eleven-labs.com/docs/getting-started) guide walks through the dev entrypoint and the build setup. Does your production code call the profiler — a service injecting `TracerService` for custom spans, say? Then install it as a regular dependency and gate it with [`ConditionalModule`](https://nest-profiler.eleven-labs.com/docs/packages/nest-profiler/configuration#when-production-code-calls-the-profiler-conditionalmodule) instead.

## Agent skills

Prefer to have your coding agent do the wiring? Installable [agent skills](skills/README.md) teach Claude Code, Cursor, Codex and others how to set up the profiler in your own app — introspecting the project, choosing an enable strategy, and adding the collectors that match your stack:

```bash
npx skills add eleven-labs/nest-profiler
```

Then ask your agent to _"set up nest-profiler in this app"_. See [`skills/`](skills/README.md) for the full list.

## Packages

Each package is a self-contained NestJS module with its own README:

- [`@eleven-labs/nest-profiler`](packages/nest-profiler/README.md) — Core (request, response, performance, CPU/memory, runtime metrics, logs, exceptions)
- [`@eleven-labs/nest-profiler-typeorm`](packages/nest-profiler-typeorm/README.md) — Database panel (TypeORM)
- [`@eleven-labs/nest-profiler-mikro-orm`](packages/nest-profiler-mikro-orm/README.md) — Database panel (MikroORM)
- [`@eleven-labs/nest-profiler-http`](packages/nest-profiler-http/README.md) — HTTP Client panel (opt-in axios / fetch adapters and phase timings, bring your own client)
- [`@eleven-labs/nest-profiler-cache`](packages/nest-profiler-cache/README.md) — Cache panel
- [`@eleven-labs/nest-profiler-auth`](packages/nest-profiler-auth/README.md) — Security panel
- [`@eleven-labs/nest-profiler-config`](packages/nest-profiler-config/README.md) — Config panel
- [`@eleven-labs/nest-profiler-routes`](packages/nest-profiler-routes/README.md) — Discover views, one per transport (REST + GraphQL / RabbitMQ / CLI)
- [`@eleven-labs/nest-profiler-mongoose`](packages/nest-profiler-mongoose/README.md) — Database (NoSQL) panel
- [`@eleven-labs/nest-profiler-validator`](packages/nest-profiler-validator/README.md) — Validator panel
- [`@eleven-labs/nest-profiler-graphql`](packages/nest-profiler-graphql/README.md) — GraphQL panel (Apollo / Mercurius / graphql-yoga)
- [`@eleven-labs/nest-profiler-commander`](packages/nest-profiler-commander/README.md) — Command panel (CLI / nest-commander)
- [`@eleven-labs/nest-profiler-rabbitmq`](packages/nest-profiler-rabbitmq/README.md) — RabbitMQ panel (messages consumed via `@RabbitSubscribe`)
- [`@eleven-labs/nest-profiler-pubsub`](packages/nest-profiler-pubsub/README.md) — Pub/Sub panel (messages published via `@google-cloud/pubsub`)
- [`@eleven-labs/nest-profiler-storage`](packages/nest-profiler-storage/README.md) — Storage panel (object-storage calls, whatever the provider: Google Cloud Storage, Amazon S3…)
- [`@eleven-labs/nest-profiler-event-emitter`](packages/nest-profiler-event-emitter/README.md) — Events panel (domain events dispatched via `@nestjs/event-emitter`)
- [`@eleven-labs/nest-profiler-ai`](packages/nest-profiler-ai/README.md) — AI panel (AI SDK calls, agents and tool runs; published under the `alpha` dist-tag)

Full guides, tutorials and the API reference live on the documentation site: [nest-profiler.eleven-labs.com](https://nest-profiler.eleven-labs.com).

### Panels at a glance

|                                                                        |                                                                        |                                                                        |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| ![Database panel](docs/public/screenshots/profiler/database.png)       | ![HTTP Client panel](docs/public/screenshots/profiler/http-client.png) | ![Cache panel](docs/public/screenshots/profiler/cache.png)             |
| **Database** (TypeORM)                                                 | **HTTP Client** (Axios)                                                | **Cache**                                                              |
| ![Security panel](docs/public/screenshots/profiler/security.png)       | ![Validator panel](docs/public/screenshots/profiler/validator.png)     | ![Performance panel](docs/public/screenshots/profiler/performance.png) |
| **Security** (JWT/Auth)                                                | **Validator** (class-validator)                                        | **Performance** (duration, CPU, memory, spans)                         |
| ![RabbitMQ panel](docs/public/screenshots/profiler/rabbitmq.png)       | ![MongoDB panel](docs/public/screenshots/profiler/mongodb.png)         | ![Command panel](docs/public/screenshots/profiler/command.png)         |
| **RabbitMQ** (@RabbitSubscribe)                                        | **MongoDB** (Mongoose)                                                 | **Command** (nest-commander)                                           |
| ![GraphQL panel](docs/public/screenshots/profiler/graphql-request.png) | ![Config panel](docs/public/screenshots/profiler/config.png)           | ![Discover panel](docs/public/screenshots/profiler/discover.png)       |
| **GraphQL** (Apollo/Mercurius/graphql-yoga)                            | **Config** (ConfigService)                                             | **Discover** (REST/GraphQL/RabbitMQ/CLI)                               |
| ![Runtime view](docs/public/screenshots/profiler/runtime.png)          | ![Schemas view](docs/public/screenshots/profiler/schema-typeorm.png)   |                                                                        |
| **Runtime** (memory, CPU, event loop, GC)                              | **Schemas** (TypeORM/MikroORM/Mongoose)                                |                                                                        |

## Architecture

The profiler is a thin pipeline wired into the standard NestJS request lifecycle,
designed so that **collectors stay decoupled from the core** and **disabling the
profiler costs almost nothing**.

### Two layers: active and inert

The profiler has two layers:

- **Active** — mounts the middleware, the global interceptor, the `/_profiler`
  controller, the collector registry and storage.
- **Inert** — registers _only_ `TracerService`, with none of its optional
  dependencies provided, so application code that injects it directly (`span()`,
  `captureError()`, `currentToken()`) keeps working with zero overhead. There is
  no separate no-op class: every method of the service is already documented as a
  no-op outside a profiled execution.

The **recommended** way to toggle the profiler is `ConditionalModule.registerWhen`
on the active module — it is never loaded when profiling is off. Log capture keeps
working regardless: `createProfilerLogger` is DI-free and a transparent pass-through
when off. Only if application code injects `TracerService` directly do you add
`ProfilerNoopModule` as the off-path fallback (the inert layer above). Turn the
profiler on in development and off in production. A top-level `enabled` flag is also
supported as an alternative, documented once in the
[Configuration guide](https://nest-profiler.eleven-labs.com/docs/packages/nest-profiler/configuration#enabling-and-disabling-the-profiler).

### Request lifecycle (HTTP)

```text
request
   │
   ▼
ProfilerMiddleware ── creates a Profile (unique token), stores it in the
   │                   request-scoped CLS context (nestjs-cls)
   ▼
route handler ──────── your code; collectors append entries into the active
   │                   Profile via CLS (SQL queries, HTTP calls, cache ops…)
   ▼
ProfilerInterceptor ── finalizes timing, runs CollectorRegistry.collectAll(),
   │                   lets context adapters enrich the Profile, persists it,
   │                   and injects the toolbar into HTML responses
   ▼
ProfilerStorageService → storage adapter (memory, file, or SQLite)
   │
   ▼
ProfilerController ─── serves the UI at /_profiler (list / detail / data),
                       protected by ProfilerGuard
```

The shared **CLS context** (`nestjs-cls`) is the backbone: the middleware puts
the `Profile` there, and everything downstream — collectors, the logger adapter,
`TracerService` — reads it back without threading the profile through method
signatures.

### Collectors

Each optional `@eleven-labs/nest-profiler-*` package is a self-contained NestJS
module that does two things:

1. **Patches its host library** (the TypeORM driver, the MikroORM logger, axios
   interceptors, the cache manager, `ValidationPipe`…) to append entries to the
   active profile. Patches are idempotent (`__profilerPatched`) so re-init never
   double-instruments.
2. **Exposes a panel** via a provider annotated with `@ProfilerCollector()`. The
   `CollectorRegistry` auto-discovers these through Nest's `DiscoveryService` —
   no manual registration — and calls each `collect()` to build its panel data.

This is the extension seam: a custom collector is just a provider implementing
`IProfilerCollector`. See [Custom collectors](packages/nest-profiler/docs/collectors.md#custom-collectors).

### Non-HTTP protocols

Protocols other than HTTP (GraphQL, gRPC, WebSockets…) are supported through
`IContextAdapter`: an adapter recovers and enriches the profile for its context
type, and the interceptor delegates to it automatically once it is registered from
your module's `onModuleInit` via `ProfilerCoreService.registerContextAdapter()`. See
[Custom protocol adapters](packages/nest-profiler/docs/context-adapters.md).

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the local setup, the repository layout, the common commands and the pull request checklist. Releases are described in [MAINTAINERS.md](MAINTAINERS.md).
