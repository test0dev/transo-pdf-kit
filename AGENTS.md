# Transo Plugin Standard & Agent Instructions

This repository (`test0dev/transo-plugin-template`) defines the unified standard for all Transo DeepSeek Harness (DSH) plugins.

## 1. Creating a New Plugin from This Template

When a user references `@transo-plugin-template` (in Gemini, Codex, or another coding agent) to create a new Transo plugin, follow these rules strictly:

1. **Preserve the template architecture and governance files**:
   - Keep `pnpm` as the sole package manager (`packageManager: "pnpm@..."` and `pnpm-lock.yaml`). Do not introduce `package-lock.json` or `yarn.lock`.
   - Keep `pnpm build` as the unified build command producing `lib/index.js` (and `lib/client.js` when the plugin has UI).
   - Keep `.githooks/pre-commit`, `scripts/setup-hooks.mjs`, `scripts/verify-plugin.mjs`, and this `AGENTS.md` (with Section 2 retained).
   - Keep the repository **open source**: Public GitHub repository, MIT (or approved OSI) `LICENSE` file, `license` field in `package.json`, and **never** set `"private": true`.
2. **Replace all template identifiers**:
   - `package.json`: set `name` (`@transo/transo-<slug>`), `version` (`"0.1.0"`), `description`, `homepage`, `repository.url`, and `dsh.client.inject`.
   - `cordis.patch.yml`: update plugin `id`, `name`, and `config`.
   - `src/shared/constants.ts`: update `PLUGIN_ID` and `PACKAGE_ID`.
   - `locale/en.json` and `locale/zh.json`: update `meta.title`, `meta.description`, and `meta.detail`.
   - `icon.svg`: provide the plugin icon (`<= 32 KiB`).
   - `README.md` / `README_en.md`: document installation, features, and development.
3. **Respect the DSH client bundle purity boundary**:
   - Keep shared browser runtime modules (`react`, `react-dom`, `@deepseek-ai/cordis`, DSH client platform modules) external in `tsdown.config.ts`.
   - Wrap `lib/client.js` with `window.__ModuleLoader__.load({ id: pkg.name, factory: (require) => { ... } })`.

## 2. Strict Rules for Every Update & Commit

Every Transo plugin repository derived from this template **must** enforce the following constraints on every commit and push to `main`:

1. **Package Manager & Build Command**:
   - Use **`pnpm`** exclusively (`pnpm install`, `pnpm build`, `pnpm typecheck`, `pnpm test`, `pnpm verify`).
   - Every plugin must expose `pnpm build` and output its host entry at `lib/index.js` (plus `lib/client.js` and any runtime assets under `lib/`).
2. **Open-Source Compliance**:
   - GitHub repository must remain **Public**.
   - `package.json` must **never** contain `"private": true`.
   - Keep a valid open-source `license` field and root `LICENSE` file.
3. **Mandatory Version Bump on Every Release/Code Update**:
   - Initial release version must start at `0.1.0`.
   - Every update containing code, build artifacts, config, locale, or skill changes **must** bump `version` in `package.json`:
     - Default increment: **`+0.0.1`** (patch, e.g. `0.1.0` -> `0.1.1`).
     - Or explicitly set a higher stable SemVer version (`X.Y.Z`, e.g. `0.2.0`, `1.0.0`) when the change warrants a minor or major bump.
   - Prerelease suffixes (`-alpha`, `-beta`, `-rc`) are forbidden in published versions.
   - Reusing or downgrading an existing version is strictly forbidden.
4. **Build Before Committing & Commit `lib/` Together**:
   - After the final edit, run `pnpm build`, `pnpm typecheck`, `pnpm test`, and `pnpm verify`.
   - If you edit any file after building, run `pnpm build` again before committing.
   - Stage and commit `lib/index.js` and all generated runtime artifacts under `lib/` together with the source changes and bumped `package.json`.
   - Never ignore `lib/` in `.gitignore`.
5. **Pre-Commit Hook Enforcement & Git-Install Safety**:
   - Run `pnpm hooks` once after cloning to activate `.githooks/pre-commit`.
   - **Never** add npm lifecycle scripts (`preinstall`, `install`, `postinstall`, `prepare`, `prepack`, `prepublish`) or `workspace:` dependencies in `package.json` — they force pnpm to run `npm install` during DSH Git plugin installation.
   - Do **not** bypass `.githooks/pre-commit` with `--no-verify`.
