# Maintainers guide

Everything needed to release, automate, and administer this monorepo. Day-to-day contributor guidance lives in [CONTRIBUTING.md](CONTRIBUTING.md); this file is for maintainers.

## Tooling at a glance

| Concern            | Tool                                         | Entry point                                        |
| ------------------ | -------------------------------------------- | -------------------------------------------------- |
| Task orchestration | Turborepo                                    | `turbo.json` (always via root `pnpm` scripts)      |
| Versioning/publish | Changesets                                   | `.changeset/config.json`, `scripts/changesets/*`   |
| Git hooks          | Husky + lint-staged + commitlint             | `.husky/`, `*.config.mjs`                          |
| Lint/format/types  | `@repo/*` presets                            | `packages/configs/*`                               |
| Package gates      | publint, `npm pack` dry-run, attw            | `pnpm publint` / `pnpm pack:dry-run` / `pnpm attw` |
| Example databases  | Docker Compose (Postgres + Mongo + RabbitMQ) | `pnpm docker:up` / `docker:down` / `docker:reset`  |
| Docs site          | Fumadocs (Next.js)                           | `docs/` — deployed by Vercel's Git integration     |

## Quality gates

Mandatory before delivery (also enforced in CI):

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

When a publishable package's manifest or public exports change, also run the publish gates:

```bash
pnpm publint        # manifest / exports correctness
pnpm pack:dry-run   # what actually ends up in the tarball
pnpm attw           # Are the Types Wrong? — type resolution across module systems
```

CI maps these to workflows: **CI** (`ci.yml`: check + a Node 24/26 test matrix, with an aggregate `CI` gate), **Quality** (`quality.yml`: publint + pack + attw + documented public exports, plus a skill-references sync job), **CodeQL** (`codeql.yml`, informational), plus **Validate commit messages** and **Semantic PR title** gates. The branch ruleset requires `CI`, `Package and docs quality checks`, `Validate commit messages`, and `Semantic PR title`.

## Releasing

Releases run in **CI** from `main` via `changesets/action` (`release.yml`).

### Stable

1. Merge PRs, each carrying a `pnpm changeset`.
2. The release workflow opens/updates a version PR titled `chore(release): version packages` (runs `pnpm version-packages`, i.e. `changeset version`).
3. Merging that PR publishes every bumped package with the `latest` dist-tag.

The suite is a Changesets `linked` group: **only the packages that actually changed are released**, and those released in the same run share one version. A package with no changeset keeps the version it had — no empty `No changes in this release` entry, no pointless publish.

The group still guarantees alignment where it matters. Every collector peer-depends on the core with a caret range, so a core `major` takes the whole suite out of range: the 13 collectors are released alongside it, land on the same new major, and get their peer rewritten. A core `patch` or `minor` stays in range and releases the core alone.

### Release token

The release workflow opens the version PR with the token of a GitHub App, not with `GITHUB_TOKEN`: GitHub starts no workflow on the events `GITHUB_TOKEN` causes, so a version PR opened with it never gets its required checks (`CI`, `Package and docs quality checks`, `Semantic PR title`…). The App's token is made for each run, scoped to this repository, and revoked when the job ends. The App also authors the version commit, the tags and the GitHub releases. npm does not use it: the publish authenticates through trusted publishing (OIDC).

One-time setup:

1. On GitHub, **eleven-labs → Settings → Developer settings → GitHub Apps → New GitHub App**. Turn the webhook off, and give it two repository permissions: **Contents: Read and write** and **Pull requests: Read and write**. Let it be installed on this account only.
2. On the App's page, note its **Client ID** (not its App ID), and generate a **private key**: a `.pem` file is downloaded.
3. **Install App**, on this repository only.
4. Give the repository the variable `RELEASE_APP_CLIENT_ID` and the secret `RELEASE_APP_PRIVATE_KEY`, the whole file, its `BEGIN` and `END` lines included. Then delete the file.

   ```bash
   gh variable set RELEASE_APP_CLIENT_ID --body <client-id>
   gh secret set RELEASE_APP_PRIVATE_KEY < release-app.private-key.pem
   ```

To replace the key, generate another one on the App's page, set the secret again, then delete the old key there.

The workflow has no other token to fall back to: without the variable, the secret or the App's installation, the release fails at `Create the release token`, before anything is published.

### Alpha / beta prereleases

Same pipeline, in prerelease mode:

```bash
pnpm changeset:pre:alpha     # or :beta — writes .changeset/pre.json
pnpm changeset               # describe the change(s)
git commit -am "chore: enter alpha prerelease"
git push                     # CI opens the version PR; merging publishes `alpha`/`beta`
```

`pnpm release` resolves the dist-tag from `.changeset/pre.json`, so CI publishes under the matching tag automatically. Consumers install with `pnpm add @eleven-labs/nest-profiler@alpha`.

Each prerelease version moves the changesets it consumed into `.changeset/pre/`, where they wait for the stable release — they are not lost, and the version PR is expected to carry them.

Now that `1.0.0` is out, `latest` always points at the newest stable version: npm only moves `alpha`/`beta` for a prerelease publish and leaves `latest` alone, so a bare `npm install @eleven-labs/nest-profiler` keeps resolving to the stable line.

### Leaving prerelease mode

Leave prerelease mode before resuming stable releases. This is a rare, one-off step done manually from `main` by a maintainer:

```bash
pnpm changeset:pre:exit                  # flips .changeset/pre.json to "mode": "exit"
git commit -am "chore: exit prerelease mode"
git push                                  # CI's Release workflow then cuts the stable version PR
```

`changeset pre exit` does not delete `.changeset/pre.json`; it sets `"mode": "exit"`. The next `changeset version` (run by the Release workflow once the commit lands on `main`) produces stable versions from every changeset accumulated in `.changeset/pre/`, then removes both that folder and `pre.json`. Review that batch before merging the version PR: it is the changelog of the whole prerelease series.

### First publish of a new package

npm trusted publishing (OIDC) is declared per package on npmjs.com, and the package has to exist there before a trusted publisher can be attached to it. A new package is therefore created on npm by hand, with an empty `0.0.0`, and its first real version is published by CI like any other. `@eleven-labs/nest-profiler-pubsub` and `@eleven-labs/nest-profiler-storage` were bootstrapped that way.

1. Merge the PR that adds the package, with its changeset. Do not merge the version PR yet.
2. From an empty folder, outside the repository, write a minimal `package.json`: the package's `name`, `"version": "0.0.0"`, `license`, and the same `repository` as the real package. Stage it, then approve it with 2FA:

   ```bash
   npm login
   npm stage publish --access public    # prints the stage id; creates 0.0.0-stage on the registry
   npm stage approve <stage-id> --otp <code>
   ```

   The registry can take a few minutes to list the package after the approval.

3. Declare this repository and `release.yml` as the package's trusted publisher, with **direct `npm publish` allowed**: a trusted publisher created since September 2026 only allows `npm stage publish` by default, and `pnpm release` publishes directly. Also allow dist-tag management for a package pinned to its own dist-tag (see below).

   ```bash
   npm trust github <package> --file release.yml --repo eleven-labs/nest-profiler --allow-publish --otp <code>
   ```

   A new trusted publisher expires if no publish goes through it within 2 days: merge the version PR before then.

4. Merge the version PR. CI publishes the first real version with provenance, its git tag and its GitHub release.
5. Remove the bootstrap version once the real one is on the registry, within 72 hours of its publish (npm's unpublish window). `0.0.0-stage` stays, as on every package bootstrapped this way.

   ```bash
   npm unpublish <package>@0.0.0 --otp <code>
   ```

npm assigns `latest` on a package's first-ever publish, here the `0.0.0`. A stable release takes `latest` over when CI publishes it. A package pinned to a prerelease channel never moves `latest` by itself, so while such a package has no stable release, `pnpm release` promotes `latest` onto the version it just published, so that a bare `npm install` resolves to the newest prerelease; once a stable version exists it owns `latest` and the promotion stops. The promotion only runs when every published version is a prerelease: for a pinned package, it starts with the release that follows the removal of the `0.0.0`, unless `latest` is moved by hand with `npm dist-tag add <package>@<version> latest`.

### Packages pinned to their own dist-tag

A package whose manifest declares a non-`latest` `publishConfig.tag` is pinned to that channel and stays there, release after release, while the rest of the suite ships stable. Today that is `@eleven-labs/nest-profiler-ai`, pinned to `alpha`.

Such a package goes through the ordinary flow — `pnpm changeset` lists it, it gets a changelog, a git tag and a GitHub release — with two channel-specific steps:

- `pnpm version-packages` (`scripts/changesets/version.ts`) runs `changeset version`, then puts the pinned package back on its prerelease line. Changesets, whose prerelease mode is repo-wide and off here, would version `1.0.0-alpha.0` plus a `minor` as a stable `1.0.0`; the script rewrites that to `1.0.0-alpha.1`, in the manifest and in the changelog entry. A bump that reaches a new base version starts that base's own series, e.g. `2.0.0-alpha.0`.
- `pnpm release` (`scripts/changesets/publish.ts`) publishes it under its own dist-tag. `changeset publish` applies one dist-tag to the whole run, so an alpha caught in a stable release would otherwise land on `latest` and take over the stable line. The script therefore runs `changeset publish-plan`, retags the pinned package's entry in the plan, then `changeset pack` and `changeset publish --from-pack-dir`: a single publish pass that ships every package under its own tag, creates the git tags and reports them through `CHANGESETS_OUTPUT`, the NDJSON stream `changesets/action` reads to push them and cut GitHub releases — a prerelease version is flagged as a pre-release there.
- The `latest` promotion described above runs on CI with `npm dist-tag add`, not `pnpm`: npm >= 11.21.0 authenticates `dist-tag` through trusted publishing ([npm/cli#10038](https://github.com/npm/cli/pull/10038)), pnpm only does it for publish. It needs dist-tag management allowed on the package's trusted publisher on npmjs.com. The promotion is best-effort: if it fails, the release does not fail over it — it prints a GitHub Actions warning naming the exact command, which a maintainer can run from an authenticated shell:

  ```bash
  npm dist-tag add <package>@<version> latest
  ```

  The promotion also runs for packages that were already published, so the next release retries it once the trusted publisher setting is fixed.

A pinned package is deliberately outside the `linked` group: it keeps its own version line and is never dragged along by a suite-wide release. Graduating it is a one-off manual step — drop `publishConfig.tag`, set the stable version by hand, and add it to `linked` if it should follow the suite from then on.

### Versioning policy

Breaking changes ship as a **major** with a `BREAKING:` note in the changeset body. In alpha/beta (prerelease) mode a major never moves the base version — every run only bumps the `-alpha.N` / `-beta.N` counter — so breaking changes flow freely; the major only materializes when you leave prerelease mode and cut the stable version. Review the `chore(release): version packages` PR before merging it: that diff is the deliberate gate on what actually ships.

**A core major needs a changeset per collector.** Write them in the same PR, one `major` changeset each, saying what the collector now requires. Left to itself Changesets still lands every collector on the new major — the `linked` group and the out-of-range peer see to that — but it titles the section from the _reason_ it bumped them, a dependency update, so the entry reads `### Patch Changes` / `Updated dependencies` under a `## 2.0.0` heading. The version is right, the note says nothing, and the heading contradicts it. A peer requirement moving to a new major is a breaking change for consumers and deserves to be written as one.

## Repository automation

### Labels (declarative, auto-synced)

- Edit `.github/labels.yml`, open a PR. On merge to `main`, `repo-config.yml` syncs them via `ghaction-github-labeler`.
- Manual run: **Actions → Repository config → Run workflow**. Tick **prune-labels** to delete labels not declared in `labels.yml` (off by default).
- Milestones are created and closed by hand in the GitHub UI — a declarative sync could only ever re-create the ones a maintainer had just deleted.

### PR auto-labelling

`pr-labeler.yml` (+ `.github/labeler.yml`) applies `scope:*` and `package:*` labels from the changed paths. Adding a package only requires a new mapping in `labeler.yml` and a new label in `labels.yml` — no template edits.

### Dependabot

`dependabot.yml` opens one grouped PR per week for npm minor/patch updates, released at least a week ago, and one for GitHub Actions minor/patch updates; `dependabot-auto-merge.yml` auto-approves and squash-merges them. npm majors are not proposed: they are upgrades made by hand (a new NestJS major is watched by `nestjs-next.yml`, below). GitHub Actions majors arrive as individual PRs, reviewed by hand. When one dependency breaks a grouped PR, comment `@dependabot ignore <name>` on it rather than adding a group.

npm uses `versioning-strategy: increase-if-necessary`: a bump that still satisfies the declared range only touches the lockfile. Dependabot PRs therefore need no changeset and trigger no release — consumers already receive in-range versions of a package's `dependencies` (only `ejs` in the core today) on their next install, since the lockfile is not published. Add a changeset by hand (usually `patch`) only when a published package's range moves: a major of a runtime dependency, or raising its floor to exclude a vulnerable version. Peer ranges are never bumped by Dependabot; widening one (a new NestJS major, say) is a deliberate change with its own changeset.

### Next NestJS major

`nestjs-next.yml` runs every Monday (and on demand). It looks for a `@nestjs/core` release above the lockfile's major, prerelease included, and when there is one it typechecks and tests the packages against it, with `pnpm nestjs:use <version>` pinning the framework packages. A scheduled run notifies by email when it fails. Its summary lists the packages whose `@nestjs/core` peer range does not accept the new major yet. While the run stays green on the prereleases, widen the peer ranges (with a changeset) when the stable release comes out. Locally: `pnpm nestjs:use 13.0.0-alpha.1 && pnpm install --no-frozen-lockfile`.

## Docs deployment

`docs/` is a standalone Fumadocs (Next.js) app deployed by **Vercel's Git integration** — there is no workflow in this repo. It releases independently of the packages. Validate locally with `pnpm docs:build`.
