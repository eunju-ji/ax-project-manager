import { createHash } from 'node:crypto';
import type { Evidence } from './autoSources';
import type { Proof } from './autoJudgmentModel';
import { JudgmentRejected } from './judgmentRejected';

// Pure validation helpers for model output against the evidence batch.
export type Item = Evidence & { actor?: string; assignees?: string[] };

export const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex').slice(0, 40);
export const str = (s: unknown) => (typeof s === 'string' ? s : '');
export const norm = (s: unknown) =>
  str(s).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const secret =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|AIza[\w-]{20,}|(?:gh[pousr]_\w{16,}|github_pat_\w{16,}|sk-[\w-]{20,})|(?:access_token|refresh_token|SMTP_PASSWORD|KEY_JSON)\s*[:=]\s*["']?[\w-]{6,}/i;
export const invalid = (reason = '대상 또는 근거 연결 불일치') => new JudgmentRejected(reason);
export const day = (s: string) =>
  Number.isFinite(Date.parse(s))
    ? new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(s))
    : '';

export function checkProof(proof: Proof, batch: Item[]) {
  const r = batch[proof.ref];
  if (!r || ![r.title, r.text].some((s) => norm(s).includes(norm(proof.quote))))
    throw invalid('근거 인용 불일치');
  return r;
}

export function checkOutput(text: string, batch: Item[]) {
  const value = norm(text);
  if (secret.test(text) || /[\u0000-\u0008\u000b-\u001f]/.test(text))
    throw invalid('공개 요약 검증');
  for (const r of batch) {
    const body = norm(r.text);
    if (!body) continue;
    // Chat has no document title. Both collectors derive it from the first line of the message.
    if (r.key.startsWith('chat:')) {
      const firstLine = norm(r.title);
      if (
        firstLine &&
        (value === firstLine || (firstLine.length >= 8 && value.includes(firstLine)))
      )
        throw invalid('공개 요약 검증');
    }
    // Even a short body cannot be returned verbatim. Reject substantial quoted spans in longer summaries.
    if (value === body || (body.length >= 8 && value.includes(body)))
      throw invalid('공개 요약 검증');
    for (let offset = 0; offset + 28 <= value.length; offset++) {
      if (body.includes(value.slice(offset, offset + 28))) throw invalid('공개 요약 검증');
    }
  }
}

export function kind(r: Item) {
  if (/^(chat|gmail):|^github:(branch|review):/.test(r.key)) return 'message';
  if (r.key.startsWith('github:pr:')) return 'pull_request';
  if (r.key.startsWith('github:issue:')) return 'issue';
  if (/^github:commits?:/.test(r.key)) return 'commit';
  if (r.key.startsWith('ai:')) return 'ai_chat';
  return 'file';
}

export function allowsDate(date: string, proof: Proof, record: Item) {
  const [y, m, d] = date.split('-').map(Number);
  const quote = proof.quote;
  const anchor = day(record.date);
  // If a year is given it must agree; a month/day by itself belongs to the source year.
  const dateLike = /(?:(\d{4})\s*[.년/-]\s*)?(?<!\d)(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?!\d)/g;
  for (const match of quote.matchAll(dateLike)) {
    if (
      Number(match[1] || anchor.slice(0, 4)) === y &&
      Number(match[2]) === m &&
      Number(match[3]) === d
    )
      return true;
  }
  if (!anchor) return false;
  const base = new Date(anchor + 'T00:00:00Z');
  const shift = (n: number) => new Date(base.valueOf() + n * 86400000).toISOString().slice(0, 10);
  if (
    (/오늘|today/i.test(quote) && date === anchor) ||
    (/내일|tomorrow/i.test(quote) && date === shift(1))
  )
    return true;
  const week = /다음\s*주|내주|next week/i.test(quote)
    ? 1
    : /이번\s*주|금주|this week/i.test(quote)
      ? 0
      : -1;
  if (week < 0) return false;
  const monday = week * 7 - ((base.getUTCDay() + 6) % 7);
  const weekday = /([월화수목금토일])요일/.exec(quote)?.[1];
  if (weekday) return date === shift(monday + '월화수목금토일'.indexOf(weekday));
  return date === shift(monday) || date === shift(monday + 6);
}

// Only accept an explicit calendar date immediately associated with the decision or meeting.
export function planDecisionDay(date: string | undefined, proof: Proof, record: Item) {
  const sourceDay = day(record.date);
  if (!date || !sourceDay || date > sourceDay) return undefined;
  const dateToken = /(?:(\d{4})\s*[.년/-]\s*)?(?<!\d)(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?!\d)일?/g;
  for (const match of proof.quote.matchAll(dateToken)) {
    const before = proof.quote.slice(0, match.index);
    const after = proof.quote.slice(match.index! + match[0].length);
    const clause = after.split(/[.!?;\n]/, 1)[0];
    if (/(?:회의|배정|결정).{0,15}(?:할\s*예정|하기로\s*예정|할\s*계획|예정|예고|will\b|scheduled)/i.test(clause)) continue;
    if (!/(?:회의일(?:시|자)?|결정일(?:자)?|배정일(?:자)?|meeting date|decision date|assignment date)\s*[:：=]?\s*$/i.test(before) &&
        !/^\s*(?:에\s*)?(?:회의(?:에서|록)|결정(?:했다|됨|[)\s.,]|$)|배정(?:했다|됨|[)\s.,]|$)|meeting minutes\b)/i.test(after)) continue;
    if (allowsDate(date, { ...proof, quote: match[0] }, record)) return date;
  }
  return undefined;
}

export function canonicalRecord(record: Item): Item {
  // Restrict both the content sent to the model and the content accepted as proof to this window.
  return {
    key: record.key,
    revision: record.revision,
    title: record.title.slice(0, 200),
    text: record.text.slice(0, 5200),
    date: record.date,
    service: record.service,
    url: record.url,
    createdAt: record.createdAt,
    completedAt: record.completedAt,
    actor: record.actor?.slice(0, 120),
    actorPrincipal: record.actorPrincipal,
    creator: record.creator,
    driveFileBytes: record.driveFileBytes,
    assigneePrincipals: record.assigneePrincipals,
    member: record.member,
    assignees: record.assignees?.slice(0, 12).map((s) => s.slice(0, 120)),
    location: record.location?.slice(0, 200),
  };
}

// Match a copied report across services without retaining its text. Short, truncated
// or undated records cannot establish that two pieces of work are the same.
export function reportFingerprint(record: Item) {
  const date = day(record.date);
  if (!date || !record.title || record.text.length < 40 || record.text.length >= 5200)
    return undefined;
  return digest(JSON.stringify([date, norm(record.title), norm(record.text)]));
}
