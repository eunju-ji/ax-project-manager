import { expect, it, vi } from 'vitest';
import type { Evidence } from '../autoSources';
import { JudgmentRejected } from '../judgmentRejected';
import { judgeSourcePage, sourceProgress } from '../judgeSourcePage';
import { judgeTeam } from '../autoJudgment';
vi.mock('../autoJudgment', () => ({ judgeTeam: vi.fn() }));

const records = ['a', 'b'].map(
  (key) => ({ key, revision: '1', text: 'private source body' }) as Evidence,
);
it('checkpoints a rejected page, isolates a bad item and commits its valid sibling', async () => {
  const reject = new JudgmentRejected('근거 인용 불일치');
  vi.mocked(judgeTeam)
    .mockRejectedValueOnce(reject)
    .mockRejectedValueOnce(reject)
    .mockResolvedValueOnce({ tasks: ['verified'] });
  const whole = await judgeSourcePage({}, records, undefined, null, 'next', null);
  expect(whole.madeProgress).toBe(false);
  const first = await judgeSourcePage(
    {},
    records,
    undefined,
    null,
    'next',
    sourceProgress(whole.next),
  );
  expect(first.warning).toContain('근거 인용 불일치');
  expect(first.next).not.toContain('private');
  const second = await judgeSourcePage(
    first.data,
    records,
    undefined,
    null,
    'next',
    sourceProgress(first.next),
  );
  expect(second.data).toEqual({ tasks: ['verified'] });
  expect(second.next).toBe('next');
  expect(vi.mocked(judgeTeam).mock.calls.at(-1)?.[1]).toEqual([records[1]]);
});
it('retains the retry point on transport failure', async () => {
  vi.mocked(judgeTeam).mockRejectedValueOnce(new Error('offline'));
  await expect(
    judgeSourcePage({}, records, undefined, null, 'next', { source: null, checked: [] }),
  ).rejects.toThrow('offline');
});
