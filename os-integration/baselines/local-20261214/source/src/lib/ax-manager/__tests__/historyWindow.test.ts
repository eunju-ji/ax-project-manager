import { expect, it } from 'vitest';
import { historyStart } from '../historyWindow';

it('uses Seoul midnight for the employee and the team founding month', () => {
  expect(historyStart(' EJJI@artience.com ')).toBe('2026-09-30T15:00:00.000Z');
  expect(historyStart('member@example.com')).toBe('2026-02-28T15:00:00.000Z');
  expect(historyStart(null)).toBe('2026-02-28T15:00:00.000Z');
});
