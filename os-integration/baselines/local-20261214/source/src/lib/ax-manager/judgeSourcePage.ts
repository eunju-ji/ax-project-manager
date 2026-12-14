import { createHash } from 'node:crypto';
import { judgeTeam } from './autoJudgment';
import type { Evidence } from './autoSources';
import { JudgmentRejected } from './judgmentRejected';

// Provider cursors are JSON. The prefix distinguishes our progress marker from all
// existing cursors, including a null cursor for the very first source page.
const prefix = 'ax-recheck:';
type Progress = { source: string | null; checked: string[] };
export function sourceProgress(cursor: string | null): Progress | null {
  return cursor?.startsWith(prefix) ? JSON.parse(cursor.slice(prefix.length)) : null;
}

function recordId(record: Evidence) {
  return createHash('sha256')
    .update(JSON.stringify([record.key, record.revision]))
    .digest('hex');
}

export async function judgeSourcePage(
  dataset: object,
  records: Evidence[],
  team: Parameters<typeof judgeTeam>[2],
  source: string | null,
  next: string | null,
  progress: Progress | null,
) {
  if (!progress) {
    try {
      const data = records.length ? await judgeTeam(dataset, records, team) : dataset;
      return { data, next, warning: '', outcome: '', madeProgress: true };
    } catch (error) {
      if (!(error instanceof JudgmentRejected)) throw error;
      return {
        data: dataset,
        next: prefix + JSON.stringify({ source, checked: [] }),
        warning: '',
        outcome: '자료별 재검증 중 · ' + error.message,
        madeProgress: false,
      };
    }
  }
  // Check one item per lease. Valid changes and the resume point are committed together.
  // Retry rejected items in the next collection cycle by retaining the last good watermark.
  const checked = new Set(progress.checked);
  const pending = records.filter((r) => !checked.has(recordId(r)));
  const record = pending[0];
  if (!record) return { data: dataset, next, warning: '', outcome: '', madeProgress: true };
  let data = dataset;
  let warning = '';
  try {
    data = await judgeTeam(dataset, [record], team, true);
  } catch (error) {
    if (!(error instanceof JudgmentRejected)) throw error;
    warning = '다음 업데이트에서 재검증 · ' + error.message;
  }
  checked.add(recordId(record));
  const remaining = pending.some((r) => !checked.has(recordId(r)));
  return {
    data,
    next: remaining ? prefix + JSON.stringify({ source, checked: [...checked] }) : next,
    warning,
    outcome: remaining ? '자료별 업데이트 중' : '',
    madeProgress: !warning,
  };
}
