# Fork notes

Base: upstream [jarrodwatts/claude-hud](https://github.com/jarrodwatts/claude-hud) **v0.20.0**
(commit `9ad5b4e`), merged from v0.17.2 (commit `579dbbf`), which was taken whole. The fork carries four features on top, written in upstream's
structure: all logic in caged `src/`, every process start in `collector.mjs`, state only under the
data directory the render is handed.

## Features carried

| Feature | Config | Files | State |
|---|---|---|---|
| Launch-profile label: `claude`, `claude-ws`, `claude-bedrock` or `claude-gov` in the model badge, in place of the provider label | none (always on; `unknown` keeps upstream's label) | `src/backend.ts`, `src/main.ts` (`launchProfile`), `src/render/parts.ts` (`modelBadge`), `tests/backend.test.js` | none |
| Context-window correction: a Fable or Mythos model reporting less than 1,000,000 is corrected to 1M and its percentages recomputed; a no-op when the size is already right | none | `src/stdin.ts` (`normalizeContextWindow`), `src/main.ts` (`renderStdin`), `tests/normalize-context-window.test.js` | none |
| Compaction state: `compacting soon` at 85% context, `compacted -N%` for 8 s after a drop of 10+ points. Separate from upstream's `display.showCompactions` count | `display.showCompactionState`, default `true` | `src/context-state.ts` (`detectCompaction`), `src/render/context.ts` (`contextNotes`), `src/render/compact.ts`, i18n `label.compactionApproaching` / `label.compacted`, `tests/compaction-detector.test.js` | `data/compaction-state/<key>.json` |
| Per-render context delta: `+12k`, the tokens the context grew since the previous render | `display.showContextDelta`, default `false` | `src/context-state.ts` (`getContextDelta`), `src/render/context.ts` (`contextNotes`), `tests/context-velocity.test.js` | `data/context-delta/<key>.json` |

`<key>` is the sha256 of the transcript path, else of the session id. A session's first write
removes other sessions' state files older than seven days.

## Changes to owner files

`hud.mjs`: two names added to `PASSED_ENV`, the environment allowlist the cage receives:
`AWS_REGION` and `CLAUDE_HUD_PROFILE`.

`collector.mjs`: the repository's filter drivers are listed with `git config --list` and matched on
the `filter.` prefix here, in place of `git config --get-regexp`. Under a UTF-8 locale on macOS
git's regex does not match a key whose bytes are not valid UTF-8, so such a driver was never
listed, got no `-c` override, and ran. Upstream v0.20.0 still has this: its owner check holds
11/12 on macOS under `LANG=en_US.UTF-8` and 12/12 with no locale set (measured 2026-12-05). Keep
this change in every merge from upstream until upstream carries a fix.

Nothing else in `hud.mjs`, `collector.mjs` or `fence.mjs` differs from upstream. `ARCHITECTURE.md`'s diagram lists the two new `src/` files.

## Dropped from the old fork

`display.showMcpErrors`, `display.showQueryCost`, `display.showCostByAction`
(`costByActionThreshold`), per-query cost, cost by action, and the unused tokens-per-minute
velocity. Upstream ignores unknown config keys, so configs that still set them load without a
warning.

## Locales

The compaction-state feature adds two message keys, `label.compactionApproaching` and
`label.compacted`. A locale that upstream adds later does not have them, and the merge is then
clean in git but fails the type check and `tests/i18n.test.js`: add both keys to the new locale
(done for `pt-BR`, which arrived in v0.18.0).

## Golden output

Two triggers change upstream's golden output: the Bedrock-model-id cases now show
`| claude-bedrock`, and the 92% context cases show `compacting soon`.
