import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectBackendProfile, backendProfileLabel } from '../src/backend.ts';
import { cageEnv } from '../hud.mjs';
import { modelBadge } from '../src/render/parts.ts';
import { mergeConfig } from '../src/config.ts';

// Env fixtures mirror what each launcher leaves visible to the statusline
// SUBPROCESS — critically, ANTHROPIC_API_KEY / AWS_BEARER_TOKEN_BEDROCK are
// SCRUBBED (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1), so they are absent here on
// purpose. Detection must not depend on them.
const GOV_ENV = { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-gov-west-1' };
const BEDROCK_ENV = { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-2' };
const CLEAN_ENV = {}; // subscription / workspace: no bedrock, creds scrubbed

const GOV_STDIN = { model: { id: 'us-gov.anthropic.claude-opus-4-8', display_name: 'Opus 4.8' } };
const BEDROCK_STDIN = { model: { id: 'us.anthropic.claude-opus-4-8', display_name: 'Opus 4.8' } };
const FIRSTPARTY_STDIN = { model: { id: 'claude-sonnet-5', display_name: 'Sonnet 5' } };

// --- the four profiles, detected from realistic scrubbed env ------------------

test('detectBackendProfile: claude-gov from gov region', () => {
  assert.equal(detectBackendProfile(GOV_STDIN, { env: GOV_ENV }), 'claude-gov');
});

test('detectBackendProfile: claude-bedrock from commercial region', () => {
  assert.equal(detectBackendProfile(BEDROCK_STDIN, { env: BEDROCK_ENV }), 'claude-bedrock');
});

test('detectBackendProfile: claude (subscription) when OAuth subscription present', () => {
  assert.equal(
    detectBackendProfile(FIRSTPARTY_STDIN, { env: CLEAN_ENV, hasSubscription: true }),
    'claude',
  );
});

test('detectBackendProfile: claude-ws when a visible API key and no subscription', () => {
  // Positive API-key signal (rare — usually scrubbed — but authoritative when present).
  assert.equal(
    detectBackendProfile(FIRSTPARTY_STDIN, { env: CLEAN_ENV, hasSubscription: false, hasApiKey: true }),
    'claude-ws',
  );
});

test('detectBackendProfile: unknown when non-bedrock with neither subscription nor visible key', () => {
  // Ambiguous — could be a subscription session whose usage API hasn't loaded,
  // or a scrubbed workspace key. Must NOT guess claude-ws; return unknown so the
  // caller falls back to the established plan/provider label.
  assert.equal(
    detectBackendProfile(FIRSTPARTY_STDIN, { env: CLEAN_ENV, hasSubscription: false }),
    'unknown',
  );
});

// --- robustness: the reason we don't trust credentials ------------------------

test('detectBackendProfile: gov detected even with credentials scrubbed (no bearer token in env)', () => {
  // Exactly the captured real env: USE_BEDROCK=1, gov region, NO AWS_BEARER_TOKEN_BEDROCK.
  assert.equal(detectBackendProfile(GOV_STDIN, { env: GOV_ENV, hasSubscription: false }), 'claude-gov');
});

test('detectBackendProfile: gov detected from us-gov. model id even if region is absent', () => {
  // Defense in depth — stdin model id is never scrubbed, so it backs up AWS_REGION.
  assert.equal(
    detectBackendProfile(GOV_STDIN, { env: { CLAUDE_CODE_USE_BEDROCK: '1' } }),
    'claude-gov',
  );
});

test('detectBackendProfile: bedrock detected from model id even without the USE_BEDROCK flag', () => {
  assert.equal(detectBackendProfile(BEDROCK_STDIN, { env: {} }), 'claude-bedrock');
});

// --- explicit override wins ---------------------------------------------------

test('detectBackendProfile: CLAUDE_HUD_PROFILE override wins over inferred signals', () => {
  // Even with gov signals, an explicit override is honored.
  assert.equal(
    detectBackendProfile(GOV_STDIN, { env: { ...GOV_ENV, CLAUDE_HUD_PROFILE: 'claude-ws' } }),
    'claude-ws',
  );
});

test('detectBackendProfile: unknown/garbage CLAUDE_HUD_PROFILE is ignored, falls through to inference', () => {
  assert.equal(
    detectBackendProfile(GOV_STDIN, { env: { ...GOV_ENV, CLAUDE_HUD_PROFILE: 'nonsense' } }),
    'claude-gov',
  );
});

// --- unknown fallback ---------------------------------------------------------

test('detectBackendProfile: unknown when nothing identifies the backend', () => {
  // Not bedrock, no subscription signal, no visible key, no model id → unknown,
  // so the render layer falls back to its established plan/provider label.
  assert.equal(detectBackendProfile({}, { env: {} }), 'unknown');
});

// --- labels are the verbatim profile name ------------------------------------

test('backendProfileLabel: returns the verbatim launcher name', () => {
  assert.equal(backendProfileLabel('claude'), 'claude');
  assert.equal(backendProfileLabel('claude-ws'), 'claude-ws');
  assert.equal(backendProfileLabel('claude-bedrock'), 'claude-bedrock');
  assert.equal(backendProfileLabel('claude-gov'), 'claude-gov');
});

test('backendProfileLabel: unknown yields null so callers fall back', () => {
  assert.equal(backendProfileLabel('unknown'), null);
});

// --- rendering: the label replaces the provider label, and unknown keeps it ---------

const plain = (s) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const frame = (stdin, backendProfile) => ({ stdin, transcript: { tools: [], agents: [], todos: [] }, config: mergeConfig({}), backendProfile });

test('modelBadge shows the profile in place of the provider label', () => {
  assert.equal(plain(modelBadge(frame(GOV_STDIN, 'claude-gov'))), '[Opus 4.8 | claude-gov]');
  assert.equal(plain(modelBadge(frame(FIRSTPARTY_STDIN, 'claude'))), '[Sonnet 5 | claude]');
  assert.equal(plain(modelBadge(frame(FIRSTPARTY_STDIN, 'unknown'))), '[Sonnet 5]');
  assert.equal(plain(modelBadge(frame(FIRSTPARTY_STDIN, undefined))), '[Sonnet 5]');
});

// --- the cage: the two names the profile needs reach logic, nothing else new ------

test('cageEnv passes AWS_REGION and CLAUDE_HUD_PROFILE, and still no secrets', () => {
  const caged = cageEnv({ AWS_REGION: 'us-gov-west-1', CLAUDE_HUD_PROFILE: 'claude-gov', CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_SECRET_ACCESS_KEY: 'fake', AWS_SESSION_TOKEN: 'fake', AWS_BEARER_TOKEN_BEDROCK: 'fake', AWS_PROFILE: 'p' });
  assert.deepEqual(caged, { PATH: '', AWS_REGION: 'us-gov-west-1', CLAUDE_HUD_PROFILE: 'claude-gov', CLAUDE_CODE_USE_BEDROCK: '1' });
});

const entry = fileURLToPath(new URL('../hud.mjs', import.meta.url));
async function render(stdin, env, claudeJson) {
  const home = await mkdtemp(path.join(tmpdir(), 'hud-backend-'));
  try {
    const configDir = path.join(home, '.claude');
    await mkdir(configDir, { recursive: true });
    if (claudeJson) await writeFile(path.join(home, '.claude.json'), JSON.stringify(claudeJson));
    const result = spawnSync(process.execPath, [entry], {
      input: JSON.stringify({ ...stdin, context_window: { used_percentage: 12, context_window_size: 200_000 } }),
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: configDir, ...env },
    });
    assert.equal(result.status, 0, result.stderr);
    return plain(result.stdout);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test('end to end: GovCloud Bedrock renders claude-gov through the cage', async () => {
  const out = await render({ model: { id: 'us-gov.anthropic.claude-fable-5-2-v1:0', display_name: 'Fable 5.2' } },
    { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-gov-west-1' });
  assert.match(out, /\[Fable 5\.2 \| claude-gov\]/);
});

test('end to end: CLAUDE_HUD_PROFILE reaches logic and wins', async () => {
  const out = await render({ model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' } }, { CLAUDE_HUD_PROFILE: 'claude-ws' });
  assert.match(out, /\[Opus 5\.5 \| claude-ws\]/);
});

test('end to end: a commercial region on Bedrock is claude-bedrock', async () => {
  const out = await render({ model: { id: 'us.anthropic.claude-opus-5-5-v1:0', display_name: 'Opus 5.5' } },
    { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-2' });
  assert.match(out, /\[Opus 5\.5 \| claude-bedrock\]/);
});

test('end to end: AWS_REGION alone marks GovCloud when the model id has no us-gov. prefix', async () => {
  const out = await render({ model: { id: 'anthropic.claude-opus-5-5-v1:0', display_name: 'Opus 5.5' } },
    { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-gov-east-1' });
  assert.match(out, /\[Opus 5\.5 \| claude-gov\]/);
});
