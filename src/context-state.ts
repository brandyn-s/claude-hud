import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { StdinData } from './types.ts';
import { getTotalTokens } from './stdin.ts';

// Fork: state kept between renders for the context line's compaction note and token delta. It lives only under
// the data directory the render is handed (paths.data, or a scratch dir for a preview), one small
// JSON file per session, like speed.ts.

/** Context percent at which the "compacting soon" warning shows. */
const APPROACHING_THRESHOLD = 85;
/** A drop of at least this many points between renders counts as a compaction. */
const COMPACTION_THRESHOLD = 10;
/** Below this the drop was a /clear or a new session, not a compaction. */
const CLEAR_FLOOR_PERCENT = 10;
/** How long the "compacted" note stays up. */
const INDICATOR_DURATION_MS = 8000;
/** A session's state file not written for this long is removed when a new session starts. */
const MAX_STATE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** What identifies a session across renders: the transcript path, else the session id. Stdin is
 * untrusted, so either may be missing or not a string. */
export function sessionKey(stdin: StdinData): string | null {
  const key = text(stdin.transcript_path) || text(stdin.session_id);
  return key ? createHash('sha256').update(key).digest('hex') : null;
}

function readState(file: string): Record<string, unknown> | null {
  try {
    const state: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return state && typeof state === 'object' && !Array.isArray(state) ? state as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

// Removes other sessions' files that have gone stale. Run only when a session writes its first
// file, so the directory scan stays off the per-render path.
function sweep(dir: string, keep: string, now: number): void {
  try {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (file === keep || !/\.(json|tmp)$/.test(name)) continue;
      try {
        if (now - fs.statSync(file).mtimeMs > MAX_STATE_AGE_MS) fs.unlinkSync(file);
      } catch { /* gone already, or not ours to remove */ }
    }
  } catch { /* no directory yet */ }
}

function writeState(file: string, state: object, isNew: boolean, now: number): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, file);
    if (isNew) sweep(path.dirname(file), file, now);
  } catch {
    // Cosmetic: a read-only data dir just means no note.
  }
}

const stateFile = (dataDir: string, kind: string, key: string): string => path.join(dataDir, kind, `${key}.json`);

export interface CompactionEvent {
  state: 'approaching' | 'compacted';
  /** Percentage points dropped, for `compacted`. */
  delta?: number;
}

interface CompactionState {
  percent: number;
  timestamp: number;
  compactedAt?: number;
  compactedDelta?: number;
}

function readCompaction(file: string): CompactionState | null {
  const state = readState(file);
  if (!state || !isNumber(state.percent) || !isNumber(state.timestamp)) return null;
  return {
    percent: state.percent,
    timestamp: state.timestamp,
    ...(isNumber(state.compactedAt) && isNumber(state.compactedDelta) ? { compactedAt: state.compactedAt, compactedDelta: state.compactedDelta } : {}),
  };
}

/**
 * `compacted` for a few seconds after the context percent drops sharply between renders, else
 * `approaching` while it sits at or above the threshold, else null. Without a session key there
 * is no history, so only `approaching` can show.
 */
export function detectCompaction(percent: number, key: string | null, dataDir: string, now: number): CompactionEvent | null {
  if (key) {
    const file = stateFile(dataDir, 'compaction-state', key);
    const previous = readCompaction(file);
    const entry: CompactionState = { percent, timestamp: now };
    if (previous) {
      const drop = previous.percent - percent;
      if (drop >= COMPACTION_THRESHOLD && percent >= CLEAR_FLOOR_PERCENT) {
        entry.compactedAt = now;
        entry.compactedDelta = drop;
      } else if (previous.compactedAt !== undefined && now - previous.compactedAt < INDICATOR_DURATION_MS) {
        entry.compactedAt = previous.compactedAt;
        entry.compactedDelta = previous.compactedDelta;
      }
    }
    writeState(file, entry, !previous, now);
    if (entry.compactedAt !== undefined && entry.compactedDelta && now - entry.compactedAt < INDICATOR_DURATION_MS) {
      return { state: 'compacted', delta: entry.compactedDelta };
    }
  }
  return percent >= APPROACHING_THRESHOLD ? { state: 'approaching' } : null;
}

/**
 * Tokens the context grew since this session's previous render, or null when it did not grow,
 * there is no previous render, or there is no session key. Every render records its total.
 */
export function getContextDelta(stdin: StdinData, key: string | null, dataDir: string, now: number): number | null {
  const totalTokens = getTotalTokens(stdin);
  if (!key || totalTokens <= 0) return null;
  const file = stateFile(dataDir, 'context-delta', key);
  const previous = readState(file);
  const previousTokens = previous && isNumber(previous.totalTokens) ? previous.totalTokens : null;
  writeState(file, { totalTokens, timestamp: now }, previous === null, now);
  if (previousTokens === null) return null;
  const delta = totalTokens - previousTokens;
  return delta > 0 ? delta : null;
}
