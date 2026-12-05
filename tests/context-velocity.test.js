import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { fileURLToPath } from 'node:url';
import { getContextDelta, sessionKey } from '../src/context-state.ts';
import { renderLines } from '../src/render/index.ts';
import { mergeConfig } from '../src/config.ts';

// The fork's per-render context delta. The old fork also computed a tokens-per-minute velocity
// that nothing displayed; only the delta is carried.
const KEY = sessionKey({ transcript_path: '/tmp/session.jsonl' });

function makeDeps() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-vel-'));
  let now = 1000000;
  return {
    delta: (tokens, key = KEY) => getContextDelta(makeStdin(tokens), key, dataDir, now),
    dataDir,
    tick: (ms) => { now += ms; },
    cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }),
  };
}

function makeStdin(inputTokens) {
  return { context_window: { current_usage: { input_tokens: inputTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } };
}

test('getContextDelta returns null on first invocation', () => {
  const { delta, cleanup } = makeDeps();
  try {
    assert.equal(delta(10000), null);
  } finally { cleanup(); }
});

test('getContextDelta returns the growth since the previous render', () => {
  const { delta, tick, cleanup } = makeDeps();
  try {
    delta(10000);
    tick(1000);
    assert.equal(delta(12000), 2000);
    tick(35000); // any gap: the delta is per render, not per minute
    assert.equal(delta(22000), 10000);
  } finally { cleanup(); }
});

test('getContextDelta is null for zero tokens, no growth, or a shrink', () => {
  const { delta, cleanup } = makeDeps();
  try {
    assert.equal(delta(0), null);
    delta(10000);
    assert.equal(delta(10000), null);
    assert.equal(delta(4000), null);
    assert.equal(delta(4005), 5, 'the shrunk total is the new baseline');
  } finally { cleanup(); }
});

test('getContextDelta keeps sessions apart and writes only under the data dir', () => {
  const { delta, dataDir, cleanup } = makeDeps();
  try {
    const other = sessionKey({ session_id: 'other' });
    delta(10000);
    delta(50000, other);
    assert.equal(delta(11000), 1000);
    assert.equal(delta(1000, null), null);
    assert.deepEqual(fs.readdirSync(dataDir), ['context-delta']);
    assert.equal(fs.readdirSync(path.join(dataDir, 'context-delta')).length, 2);
  } finally { cleanup(); }
});

const plain = (s) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const ctx = (contextDelta, config = {}) => ({
  stdin: { model: { display_name: 'Opus' }, context_window: { context_window_size: 200000, used_percentage: 45, current_usage: { input_tokens: 90000 } } },
  transcript: { tools: [], agents: [], todos: [] },
  claudeMdCount: 0, rulesCount: 0, mcpCount: 0, hooksCount: 0,
  costTotals: null, outputSpeed: null, gitStatus: null, usageData: null, memoryUsage: null, extraLabel: null,
  config: mergeConfig(config),
  contextDelta,
});
const out = (d, cfg) => plain(renderLines(ctx(d, cfg), null, 0).join('\n'));

test('the delta shows after the context value only when showContextDelta is on', () => {
  assert.match(out(12345, { display: { showContextDelta: true } }), /Context \S+ 45% \+12k/);
  assert.match(out(12345, { lineLayout: 'compact', display: { showContextDelta: true } }), /\[Opus\] \S+ 45% \+12k/);
  assert.doesNotMatch(out(12345), /\+12k/, 'off by default');
  assert.doesNotMatch(out(null, { display: { showContextDelta: true } }), /45% \+/);
});

test('end to end: two renders of one session show the delta', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-vel-e2e-'));
  try {
    const configDir = path.join(home, '.claude');
    const pluginDir = path.join(configDir, 'plugins', 'claude-hud');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'config.json'), JSON.stringify({ display: { showContextDelta: true } }));
    const render = (tokens) => {
      const result = spawnSync(process.execPath, [fileURLToPath(new URL('../hud.mjs', import.meta.url))], {
        input: JSON.stringify({ session_id: 'e2e', model: { display_name: 'Opus' },
          context_window: { context_window_size: 200_000, current_usage: { input_tokens: tokens } } }),
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: configDir },
      });
      assert.equal(result.status, 0, result.stderr);
      return plain(result.stdout);
    };
    assert.doesNotMatch(render(40_000), /\+\d/);
    assert.match(render(52_000), /26% \+12k/);
    assert.equal(fs.readdirSync(path.join(pluginDir, 'data', 'context-delta')).filter((f) => f.endsWith('.json')).length, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
