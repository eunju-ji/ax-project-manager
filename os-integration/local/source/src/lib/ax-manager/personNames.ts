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


function identity(value: unknown) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase();
}

function latinNames(value: string) {
  const login = value.replace(/^([a-z0-9._-]+)@[a-z0-9.-]+$/, '$1');
  if (!/^[a-z0-9]+(?:[ ._-]+[a-z0-9]+)*$/.test(login)) return [];
  const words = login.split(/[ ._-]+/);
  return [words.join(''), ...(words.length === 2 ? [words[1] + words[0]] : [])];
}

function romanizedMatch(hangul: string, latin: string) {
  if (!/^[\uac00-\ud7a3]{2,5}$/.test(hangul)) return false;
  const forms = latinNames(latin).filter(name => /^[a-z]+$/.test(name)).map(loose);
  const surname = DOUBLE_SURNAMES.find(s => hangul.startsWith(s) && hangul.length > s.length) ?? hangul[0];
  const given = loose(romanize(hangul.slice(surname.length)));
  return (SURNAMES[surname] ?? [romanize(surname)]).some(s =>
    forms.includes(loose(s) + given) || forms.includes(given + loose(s)));
}

export function sameName(a: unknown, b: unknown) {
  const left = identity(a), right = identity(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const compact = left.replace(/\s/g, '');
  if (/^[\uac00-\ud7a3]+$/.test(compact) && compact === right.replace(/\s/g, '')) return true;
  if (left.includes('@') && right.includes('@')) return false;
  const rightForms = latinNames(right);
  if (latinNames(left).some(name => rightForms.includes(name))) return true;
  return romanizedMatch(left.replace(/\s/g, ''), right) || romanizedMatch(right.replace(/\s/g, ''), left);
}

// Resolve only persisted merge records rooted in the verified OS account ID.
export function connectedPersonId(persons: Record<string, unknown>[], userId: string) {
  const original = 'person-os-' + userId;
  let current = original;
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    const row = persons.find(p => p.person_id === current);
    if (!row) return original;
    if (typeof row.merged_into !== 'string' || !row.merged_into) return current;
    current = row.merged_into;
  }
  return original;
}
