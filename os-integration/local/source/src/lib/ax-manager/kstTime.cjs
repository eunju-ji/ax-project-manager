'use strict';
// KST `YYYY-MM-DD HH:mm` for sheet cells. Plain CommonJS so the sheet projection and the
// collection report stay loadable without a TypeScript resolver (preview shell).
// collectionStatus.ts keeps the same format for screens; a test checks they agree.
const format = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
function kstMinute(value) {
  if (!value) return '';
  const time = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(time.getTime())) return '';
  const part = Object.fromEntries(format.formatToParts(time).map((p) => [p.type, p.value]));
  return part.year + '-' + part.month + '-' + part.day + ' ' + part.hour + ':' + part.minute;
}
module.exports = { kstMinute };
