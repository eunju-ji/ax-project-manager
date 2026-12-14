import { expect, it } from 'vitest';
import { rules } from '../judgmentRules';
import { EXCLUSION_REASONS, QUESTION_KINDS } from '../ledgerTypes';

it('rules cover v6 contract', () => {
  for (const code of [...EXCLUSION_REASONS, ...QUESTION_KINDS]) expect(rules).toContain(code);
  expect(rules).not.toContain('deferred');
  expect(rules).toContain('7일');
  expect(rules).toContain('예정');
  expect(rules).toContain(
    'candidates?:[{name,kind:"core"|"ops",lifecycle?:"ongoing"|"oneoff",signals:[{ref,quote,type:"workspace"|"goal"|"multiple_days"|"assignment"|"wbs"}]}]',
  );
});
