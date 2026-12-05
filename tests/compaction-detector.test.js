import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { fileURLToPath } from 'node:url';
import { detectCompaction, sessionKey } from '../src/context-state.ts';
import { renderLines } from '../src/render/index.ts';
import { mergeConfig } from '../src/config.ts';

const KEY = sessionKey({ transcript_path: '/tmp/session.jsonl' });

function makeDeps() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-compact-'));
  let now = 1000000;
  return {
    detect: (percent, key = KEY) => detectCompaction(percent, key, dataDir, now),
    dataDir,
    tick: (ms) => { now += ms; },
    cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }),
  };
}

test('detectCompaction returns null on first invocation', () => {
  const { detect, cleanup } = makeDeps();
  try {
    assert.equal(detect(50), null);
  } finally { cleanup(); }
});

test('detectCompaction returns approaching when >= 85%', () => {
  const { detect, tick, cleanup } = makeDeps();
  try {
    detect(80);
    tick(300);
    assert.deepEqual(detect(87), { state: 'approaching' });
  } finally { cleanup(); }
});

test('detectCompaction returns compacted on >= 10% drop', () => {
  const { detect, tick, cleanup } = makeDeps();
  try {
    detect(80);
    tick(300);
    assert.deepEqual(detect(65), { state: 'compacted', delta: 15 });
  } finally { cleanup(); }
});

test('detectCompaction does NOT fire on /clear (drop below 10%)', () => {
  const { detect, tick, cleanup } = makeDeps();
  try {
    detect(60);
    tick(300);
    assert.equal(detect(5), null); // 55-point drop, but it lands below the floor
  } finally { cleanup(); }
});

test('detectCompaction indicator expires after 8s', () => {
  const { detect, tick, cleanup } = makeDeps();
  try {
    detect(80);
    tick(300);
    detect(65);
    tick(8100);
    assert.equal(detect(65), null);
  } finally { cleanup(); }
});

test('detectCompaction carries forward recent event', () => {
  const { detect, tick, cleanup } = makeDeps();
  try {
    detect(80);
    tick(300);
    detect(65);
    tick(3000);
    assert.deepEqual(detect(66), { state: 'compacted', delta: 15 });
  } finally { cleanup(); }
});

test('detectCompaction keeps sessions apart and writes only under the data dir', () => {
  const { detect, dataDir, tick, cleanup } = makeDeps();
  try {
    const other = sessionKey({ transcript_path: '/tmp/other.jsonl' });
    detect(80);
    detect(20, other);
    tick(300);
    assert.equal(detect(78), null, 'the other session at 20% is not a drop for this one');
    const files = fs.readdirSync(path.join(dataDir, 'compaction-state')).sort();
    assert.deepEqual(files, [`${KEY}.json`, `${other}.json`].sort());
    assert.deepEqual(fs.readdirSync(dataDir), ['compaction-state']);
  } finally { cleanup(); }
});

test('without a session key only the approaching warning shows, and nothing is written', () => {
  const { detect, dataDir, cleanup } = makeDeps();
  try {
    assert.equal(sessionKey({}), null);
    assert.equal(sessionKey({ session_id: 12345, transcript_path: { not: 'a path' } }), null);
    assert.deepEqual(detect(90, null), { state: 'approaching' });
    assert.equal(detect(50, null), null);
    assert.deepEqual(fs.readdirSync(dataDir), []);
  } finally { cleanup(); }
});

test('a new session removes other sessions\' state older than seven days', () => {
  const { detect, dataDir, cleanup } = makeDeps();
  try {
    const dir = path.join(dataDir, 'compaction-state');
    fs.mkdirSync(dir);
    const stale = path.join(dir, 'stale.json');
    const fresh = path.join(dir, 'fresh.json');
    fs.writeFileSync(stale, '{}');
    fs.writeFileSync(fresh, '{}');
    const old = new Date(1000000 - 8 * 24 * 60 * 60 * 1000);
    fs.utimesSync(stale, old, old);
    const recent = new Date(1000000 - 60 * 1000);
    fs.utimesSync(fresh, recent, recent);
    detect(50);
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(fresh), true);
  } finally { cleanup(); }
});

// --- rendering --------------------------------------------------------------------

const plain = (s) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const ctx = (compaction, config = {}) => ({
  stdin: { model: { display_name: 'Opus' }, context_window: { context_window_size: 200000, used_percentage: 45, current_usage: { input_tokens: 90000 } } },
  transcript: { tools: [], agents: [], todos: [] },
  claudeMdCount: 0, rulesCount: 0, mcpCount: 0, hooksCount: 0,
  costTotals: null, outputSpeed: null, gitStatus: null, usageData: null, memoryUsage: null, extraLabel: null,
  config: mergeConfig(config),
  compaction,
});

test('the context line shows the note in both layouts, and the key turns it off', () => {
  const expanded = (c, cfg) => plain(renderLines(ctx(c, cfg), null, 0).join('\n'));
  assert.match(expanded({ state: 'approaching' }), /Context \S+ 45% compacting soon/);
  assert.match(expanded({ state: 'compacted', delta: 15 }), /Context \S+ 45% compacted -15%/);
  assert.match(expanded({ state: 'compacted', delta: 15 }, { lineLayout: 'compact' }), /\[Opus\] \S+ 45% compacted -15%/);
  assert.doesNotMatch(expanded({ state: 'approaching' }, { display: { showCompactionState: false } }), /compacting/);
  assert.doesNotMatch(expanded(null), /compact/);
});

// --- end to end: state persists between real renders, under the HUD's data dir ------

test('end to end: two renders of one session show the drop, state lives in data/', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-compact-e2e-'));
  try {
    const configDir = path.join(home, '.claude');
    const render = (percent) => {
      const result = spawnSync(process.execPath, [fileURLToPath(new URL('../hud.mjs', import.meta.url))], {
        input: JSON.stringify({ session_id: 'e2e', model: { display_name: 'Opus' },
          context_window: { used_percentage: percent, context_window_size: 200_000, current_usage: { input_tokens: percent * 2000 } } }),
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: configDir },
      });
      assert.equal(result.status, 0, result.stderr);
      return plain(result.stdout);
    };
    assert.match(render(88), /88% compacting soon/);
    assert.match(render(40), /40% compacted -48%/);
    const stateDir = path.join(configDir, 'plugins', 'claude-hud', 'data', 'compaction-state');
    assert.equal(fs.readdirSync(stateDir).filter((f) => f.endsWith('.json')).length, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
