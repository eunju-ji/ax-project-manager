// One person under several spellings: a Korean name, its romanization in either order,
// an account login (eunju-ji, eunjuji) or a display name. The team has no namesakes
// (decision 2026-12-15), so any shared key means the same person.

const INITIAL = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const VOWEL = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const FINAL = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];

// Common surnames and the spellings people actually use in accounts.
const SURNAMES: Record<string, string[]> = {
  이: ['lee', 'yi', 'rhee', 'i', 'ri'], 김: ['kim', 'gim'], 박: ['park', 'bak', 'pak'],
  최: ['choi', 'choe'], 정: ['jung', 'jeong', 'chung'], 조: ['cho', 'jo'], 강: ['kang', 'gang'],
  윤: ['yoon', 'yun'], 장: ['jang', 'chang'], 임: ['lim', 'im', 'yim'], 오: ['oh', 'o'],
  서: ['seo', 'suh'], 신: ['shin', 'sin'], 권: ['kwon', 'gwon'], 안: ['ahn', 'an'],
  유: ['yoo', 'yu', 'ryu', 'you'], 류: ['ryu', 'yoo', 'yu'], 전: ['jeon', 'jun', 'chun'],
  고: ['ko', 'go'], 문: ['moon', 'mun'], 손: ['son', 'sohn'], 백: ['baek', 'paek', 'back'],
  허: ['heo', 'huh', 'hur'], 심: ['sim', 'shim'], 노: ['noh', 'no', 'roh'], 곽: ['kwak', 'gwak'],
  성: ['sung', 'seong'], 주: ['joo', 'ju', 'chu'], 우: ['woo', 'u'], 구: ['koo', 'gu', 'ku'],
  진: ['jin', 'chin'], 지: ['ji', 'chi'], 엄: ['eom', 'um'], 천: ['cheon', 'chun'],
  현: ['hyun', 'hyeon'], 변: ['byun', 'byeon'], 염: ['yeom', 'yum'], 추: ['choo', 'chu'],
  도: ['do', 'doh'], 석: ['seok', 'suk'], 선: ['sun', 'seon'], 설: ['seol', 'sul'],
  길: ['gil', 'kil'], 연: ['yeon', 'yun'], 위: ['wi', 'wee'], 명: ['myung', 'myeong'],
  기: ['ki', 'gi'], 금: ['keum', 'geum'], 국: ['kook', 'guk'], 경: ['kyung', 'gyeong'],
  부: ['boo', 'bu'], 하: ['ha'], 한: ['han'], 황: ['hwang'], 송: ['song'], 홍: ['hong'],
};
const DOUBLE_SURNAMES = ['남궁', '황보', '제갈', '선우', '독고', '사공', '서문'];

// Spelling differences that do not make another person (eo/u, k/g, ch/j, r/l, doubled vowels).
const loose = (v: string) =>
  v
    .replace(/eo/g, 'o')
    .replace(/oo/g, 'u')
    .replace(/ee/g, 'i')
    .replace(/ui/g, 'i')
    .replace(/ae/g, 'e')
    .replace(/ou/g, 'u')
    .replace(/sh/g, 's')
    .replace(/ch/g, 'j')
    .replace(/k/g, 'g')
    .replace(/t/g, 'd')
    .replace(/p/g, 'b')
    .replace(/r/g, 'l')
    .replace(/(.)\1+/g, '$1');

function romanize(hangul: string) {
  return [...hangul]
    .map((ch) => {
      const code = ch.charCodeAt(0) - 0xac00;
      if (code < 0 || code > 11171) return '';
      return INITIAL[Math.floor(code / 588)] + VOWEL[Math.floor((code % 588) / 28)] + FINAL[code % 28];
    })
    .join('');
}

const permutations = (items: string[]): string[][] =>
  items.length <= 1
    ? [items]
    : items.flatMap((x, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [x, ...rest]));

export function nameKeys(value: unknown): Set<string> {
  const text = String(value ?? '').normalize('NFKC').trim().toLowerCase();
  const keys = new Set<string>();
  if (!text) return keys;
  const hangul = text.replace(/[^가-힣]/g, '');
  if (hangul && hangul.length >= 2 && hangul.length <= 5 && hangul === text.replace(/\s/g, '')) {
    keys.add(hangul);
    const double = DOUBLE_SURNAMES.find((s) => hangul.startsWith(s) && hangul.length > 2);
    const surname = double ?? hangul[0];
    const given = loose(romanize(hangul.slice(surname.length)));
    const spellings = SURNAMES[surname] ?? [romanize(surname)];
    for (const s of spellings) {
      keys.add(loose(s) + given);
      keys.add(given + loose(s));
    }
    return keys;
  }
  // Latin names and account logins: words in any order, digits and separators dropped.
  const words = text
    .replace(/@.*$/, '')
    .split(/[^a-z]+/)
    .filter(Boolean)
    .slice(0, 4);
  if (!words.length) return keys;
  for (const order of permutations(words)) keys.add(loose(order.join('')));
  return keys;
}

export function sameName(a: unknown, b: unknown) {
  const left = nameKeys(a);
  if (!left.size) return false;
  for (const key of nameKeys(b)) if (left.has(key)) return true;
  return false;
}
