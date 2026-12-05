import type { StdinData } from './types.ts';
import { isBedrockModelId } from './stdin.ts';

// Fork feature: the launch profile a session was started with, shown in the model badge in place
// of the generic provider label.
//   claude          platform subscription (OAuth)
//   claude-ws       workspace API key
//   claude-bedrock  commercial Bedrock (us.anthropic.* inference profiles)
//   claude-gov      GovCloud Bedrock (us-gov.anthropic.* inference profiles, or a us-gov-* region)
// `unknown` is the honest fallback; the badge then keeps upstream's provider label.
export type BackendProfile = 'claude' | 'claude-ws' | 'claude-bedrock' | 'claude-gov' | 'unknown';

const PROFILES: readonly string[] = ['claude', 'claude-ws', 'claude-bedrock', 'claude-gov'];

const isGovRegion = (region?: string): boolean => !!region && region.trim().toLowerCase().startsWith('us-gov-');
const isGovModelId = (modelId?: string): boolean => !!modelId && modelId.trim().toLowerCase().startsWith('us-gov.');

export interface ProfileSignals {
  env?: NodeJS.ProcessEnv;
  /** An OAuth subscription is signed in (auth method present and not an API key). */
  hasSubscription?: boolean;
  /** An API key is visible (the cage passes ANTHROPIC_API_KEY only as "set"). */
  hasApiKey?: boolean;
}

/**
 * Precedence:
 *   1. CLAUDE_HUD_PROFILE, when it names a known profile.
 *   2. Bedrock (CLAUDE_CODE_USE_BEDROCK=1 or an anthropic.claude- model id):
 *      a us-gov-* AWS_REGION or a us-gov. model id is claude-gov, else claude-bedrock.
 *   3. Otherwise a subscription is claude, a visible API key is claude-ws.
 *   4. Nothing recognized: unknown.
 * hud.mjs passes the child only an allowlist of variables; CLAUDE_HUD_PROFILE, AWS_REGION and
 * CLAUDE_CODE_USE_BEDROCK are on it for this.
 */
export function detectBackendProfile(stdin: StdinData, signals: ProfileSignals = {}): BackendProfile {
  const env = signals.env ?? process.env;
  const override = env.CLAUDE_HUD_PROFILE?.trim() ?? '';
  if (PROFILES.includes(override)) return override as BackendProfile;

  const modelId = stdin.model?.id;
  if (env.CLAUDE_CODE_USE_BEDROCK === '1' || isBedrockModelId(modelId)) {
    return isGovRegion(env.AWS_REGION) || isGovModelId(modelId) ? 'claude-gov' : 'claude-bedrock';
  }
  if (signals.hasSubscription) return 'claude';
  if (signals.hasApiKey) return 'claude-ws';
  return 'unknown';
}

/** The launcher name for a profile, or null for `unknown` so callers keep their own label. */
export function backendProfileLabel(profile: BackendProfile | null | undefined): string | null {
  return profile && profile !== 'unknown' ? profile : null;
}
