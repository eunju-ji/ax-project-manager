import { describe, expect, it } from 'vitest';
import { sameName } from '../personNames';

describe('same person under several spellings', () => {
  it('matches a Korean name with its romanization in either order and account logins', () => {
    for (const other of ['Eunju Ji', 'Ji Eunju', 'eunju-ji', 'eunjuji', 'JI EUNJU', 'eunju.ji@example.com'])
      expect(sameName('지은주', other)).toBe(true);
    expect(sameName('이희창', 'Heechang Lee')).toBe(true);
    expect(sameName('박도윤', 'Doyun Park')).toBe(true);
    expect(sameName('최서연', 'Seoyeon Choi')).toBe(true);
    expect(sameName('Heechang Lee', 'heechang-lee')).toBe(true);
  });
  it('keeps different names apart', () => {
    expect(sameName('지은주', 'Heechang Lee')).toBe(false);
    expect(sameName('지은주', 'Eunju')).toBe(false);
    expect(sameName('이희창', 'Lee')).toBe(false);
    expect(sameName('', 'Eunju Ji')).toBe(false);
  });
});
