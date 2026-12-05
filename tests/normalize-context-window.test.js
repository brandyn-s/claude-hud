import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeContextWindow, getContextUsage } from '../src/stdin.ts';

// Verbatim frame captured from a live Fable 5 session on 2026-08-19: ~473K real tokens beside
// context_window_size=200000, with used_percentage clamped to 100. Fable 5's window is 1M.
function measuredFableFrame() {
  return {
    model: { id: 'us.anthropic.claude-fable-5', display_name: 'Fable 5' },
    context_window: {
      used_percentage: 100,
      remaining_percentage: 0,
      current_usage: {
        input_tokens: 2,
        output_tokens: 3,
        cache_creation_input_tokens: 1977,
        cache_read_input_tokens: 471602,
      },
      context_window_size: 200000,
    },
  };
}

test('normalizeContextWindow lifts the measured under-reported Fable frame to 1M', () => {
  const input = measuredFableFrame();
  const stdin = normalizeContextWindow(input);

  assert.equal(stdin.context_window.context_window_size, 1_000_000);
  // 2 + 1977 + 471602 = 473581 -> 47% of 1M (output tokens are not context)
  assert.equal(stdin.context_window.used_percentage, 47);
  assert.equal(stdin.context_window.remaining_percentage, 53);
  assert.equal(getContextUsage(stdin).percent, 47);
  // The payload it was given is left as it was.
  assert.equal(input.context_window.context_window_size, 200000);
  assert.equal(input.context_window.used_percentage, 100);
});

test('normalizeContextWindow matches on display name when id is absent', () => {
  const frame = measuredFableFrame();
  delete frame.model.id;
  frame.model.display_name = 'Fable';
  assert.equal(normalizeContextWindow(frame).context_window.context_window_size, 1_000_000);
});

test('normalizeContextWindow matches Mythos and a GovCloud Fable id', () => {
  for (const model of [{ id: 'claude-mythos-5-2' }, { id: 'us-gov.anthropic.claude-fable-5-2-v1:0' }]) {
    const frame = { ...measuredFableFrame(), model };
    assert.equal(normalizeContextWindow(frame).context_window.context_window_size, 1_000_000, model.id);
  }
});

test('normalizeContextWindow leaves an already-correct 1M frame untouched', () => {
  const frame = measuredFableFrame();
  frame.context_window.context_window_size = 1_000_000;
  frame.context_window.used_percentage = 47;
  frame.context_window.remaining_percentage = 53;
  assert.equal(normalizeContextWindow(frame), frame);
  assert.equal(frame.context_window.used_percentage, 47);
});

test('normalizeContextWindow is a no-op for non-covered models', () => {
  const frame = measuredFableFrame();
  frame.model = { id: 'claude-haiku-4-5', display_name: 'Haiku 4.5' };
  const stdin = normalizeContextWindow(frame);
  // Haiku genuinely has a 200K window; the frame must pass through unchanged.
  assert.equal(stdin, frame);
  assert.equal(stdin.context_window.context_window_size, 200000);
  assert.equal(stdin.context_window.used_percentage, 100);
});

test('normalizeContextWindow is a no-op without a context_window', () => {
  const frame = { model: { id: 'claude-fable-5' } };
  assert.equal(normalizeContextWindow(frame), frame);
});

test('normalizeContextWindow corrects the size but keeps zero-usage frames zero', () => {
  const frame = measuredFableFrame();
  frame.context_window.current_usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  frame.context_window.used_percentage = 0;
  frame.context_window.remaining_percentage = 100;
  const stdin = normalizeContextWindow(frame);
  assert.equal(stdin.context_window.context_window_size, 1_000_000);
  // No token evidence: leave the native zero alone rather than synthesizing.
  assert.equal(stdin.context_window.used_percentage, 0);
});

test('end to end: the measured Fable frame renders 47%, not 100%', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'hud-ctxwin-'));
  try {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../hud.mjs', import.meta.url))], {
      input: JSON.stringify(measuredFableFrame()),
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') },
    });
    assert.equal(result.status, 0, result.stderr);
    const out = result.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
    assert.match(out, /Context \S+ 47%/);
    assert.doesNotMatch(out, /100%/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
