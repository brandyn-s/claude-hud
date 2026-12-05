import type { Frame } from './frame.ts';
import { coloredBar, getContextColor, label, RESET } from './colors.ts';
import { t } from '../i18n/index.ts';
import { formatContextValue, formatTokens } from '../utils/format.ts';
import { contextUsage } from './derive.ts';
import { barLabel, type LabelAlign } from './labels.ts';

function thresholds(f: Frame) {
  return {
    warning: f.config?.display?.contextWarningThreshold,
    critical: f.config?.display?.contextCriticalThreshold,
  };
}

/** The context bar (when shown) and value, e.g. `█████░░░░░ 45%`. */
export function contextBarAndValue(f: Frame): { bar: string | null; value: string } {
  const display = f.config?.display;
  const colors = f.config?.colors;
  const context = contextUsage(f);
  const value = `${getContextColor(context.percent, colors, thresholds(f))}${formatContextValue(context, display?.contextValue ?? 'percent')}${RESET}`;
  const bar = display?.showContextBar !== false
    ? coloredBar(context.percent, f.barWidth, colors, thresholds(f))
    : null;
  return { bar, value };
}

/**
 * Fork: notes after the context value, from state main.ts kept between renders: ` +12k`, the
 * tokens the context grew since the previous render; ` compacting soon` in the critical colour
 * near auto-compaction; ` compacted -12%` in the context colour after one.
 */
export function contextNotes(f: Frame): string {
  const colors = f.config?.colors;
  const display = f.config?.display;
  const delta = display?.showContextDelta === true && f.contextDelta ? label(` +${formatTokens(f.contextDelta)}`, colors) : '';
  const event = display?.showCompactionState === false ? null : f.compaction;
  if (!event) return delta;
  return delta + (event.state === 'approaching'
    ? ` ${getContextColor(100, colors, thresholds(f))}${t('label.compactionApproaching')}${RESET}`
    : ` ${getContextColor(0, colors, thresholds(f))}${t('label.compacted')}${event.delta ? ` -${event.delta}%` : ''}${RESET}`);
}

/** ` (in: 12k, cache: 180k)` once context reaches the critical threshold. */
export function tokenBreakdown(f: Frame): string {
  const display = f.config?.display;
  const usage = f.stdin.context_window?.current_usage;
  if (display?.showTokenBreakdown === false || !usage) return '';
  if (contextUsage(f).percent < (display?.contextCriticalThreshold ?? 85)) return '';
  const input = formatTokens(usage.input_tokens ?? 0);
  const cache = formatTokens((usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0));
  return label(` (${t('format.in')}: ${input}, ${t('format.cache')}: ${cache})`, f.config?.colors);
}

export function contextLine(f: Frame, align: LabelAlign = {}): string {
  const { bar, value } = contextBarAndValue(f);
  const prefix = barLabel('label.context', f.config?.colors, align);
  return `${prefix} ${bar ? `${bar} ` : ''}${value}${contextNotes(f)}${tokenBreakdown(f)}`;
}
