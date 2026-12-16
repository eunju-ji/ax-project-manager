import { describe, expect, it } from 'vitest';
import { sameName, connectedPersonId } from '../personNames';

describe('same person under several spellings', () => {
  it('matches a Korean name with its romanization in either order and account logins', () => {
    for (const other of ['Eunju Ji', 'Ji Eunju', 'eunju-ji', 'eunjuji', 'JI EUNJU', 'eunju.ji@example.com'])
      expect(sameName('지은주', other)).toBe(true);
    expect(sameName('이희창', 'Heechang Lee')).toBe(true);
    expect(sameName('박도윤', 'Doyun Park')).toBe(true);
    expect(sameName('최서연', 'Seoyeon Choi')).toBe(true);
    expect(sameName('Heechang Lee', 'heechang-lee')).toBe(true);
  });
  it('preserves distinct scripts, digits and email domains', () => {
    for (const [a, b] of [
      ['\uae40\uc11c\uc5f0', '\uae40\uc18c\uc5f0'], ['\uae40\ubbfc\uc11c', '\uae40\ubbfc\uc18c'],
      ['\uae40\ud558\ub298A', '\ubc15\uc9c0\uc218A'], ['dev01', 'dev02'], ['user@a.com', 'user@b.com'],
    ]) expect(sameName(a, b)).toBe(false);
  });
  it('resolves a connected account through persisted person merges', () => {
    const persons = [{person_id:'person-os-a', merged_into:'person-os-b'},
      {person_id:'person-os-b', merged_into:'person-os-c'}, {person_id:'person-os-c'}];
    expect(connectedPersonId(persons, 'a')).toBe('person-os-c');
    expect(connectedPersonId(persons, 'unmerged')).toBe('person-os-unmerged');
  });
  it('keeps different names apart', () => {
    expect(sameName('지은주', 'Heechang Lee')).toBe(false);
    expect(sameName('지은주', 'Eunju')).toBe(false);
    expect(sameName('이희창', 'Lee')).toBe(false);
    expect(sameName('', 'Eunju Ji')).toBe(false);
  });
});
