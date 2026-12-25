import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { listAccounts } from '@/lib/ax-manager/accountsRepo';
import { managerGoogleClient } from '@/lib/ax-manager/googleClient';
import { canEditManagerSheet } from '@/lib/ax-manager/googleSheetAccess';
import { googleConnection } from '@/lib/ax-manager/googleWorkImport';
import { fileEditScope, sheetId } from '@/lib/ax-manager/sheetLocation';

export const dynamic = 'force-dynamic';

function attribute(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

export async function GET(req: NextRequest) {
  const user = await browserUser(req);
  if (!user) return noSession();
  const account = (await listAccounts(user.id)).find(
    (row) =>
      row.id === req.nextUrl.searchParams.get('account') &&
      row.provider === 'google' &&
      row.collection && row.canConfigureSheet === true,
  );
  if (!account) return new Response('팀 관리자가 연결한 본인의 Google 계정으로 이용해 주세요.', { status: 403 });
  if (req.nextUrl.searchParams.has('verify')) {
    const connection = await googleConnection(user.id, String(account.id));
    const canEdit = connection.fileScoped && (await canEditManagerSheet(connection.access));
    return Response.json({ canEdit }, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  const { clientId } = managerGoogleClient();
  const appId = clientId.match(/^(\d+)-/)?.[1];
  const key = process.env.AX_MANAGER_PICKER_API_KEY?.trim();
  const ready = Boolean(appId && key);
  const html = `<!doctype html><html lang="ko"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>시트 반영 계정으로 지정 (관리자)</title>
<main data-file="${sheetId}" data-scope="${fileEditScope}" data-account="${attribute(String(account.email))}"
 data-client="${attribute(clientId)}" data-app="${appId || ''}" data-key="${attribute(key || '')}">
<h1>시트 반영 계정으로 지정 (관리자)</h1><p>OS가 ${attribute(String(account.email))} 계정으로 AX팀 관리장 시트를 갱신합니다. 팀원은 설정하지 않아도 됩니다.</p>
<button id="choose" disabled>AX팀 관리장 시트 선택</button>
<p id="status" role="status">${ready ? 'Google 파일 선택기를 불러오는 중입니다.' : 'Google 파일 선택기 설정이 필요합니다. 관리장 운영자에게 문의하세요.'}</p>
<a href="/ax-manager?view=accounts&amp;account=${encodeURIComponent(String(account.id))}">업무 계정으로 돌아가기</a></main>
${ready ? '<script defer src="https://accounts.google.com/gsi/client"></script><script defer src="https://apis.google.com/js/api.js"></script><script defer src="/ax-manager/sheet-picker.js"></script>' : ''}</html>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    },
  });
}
