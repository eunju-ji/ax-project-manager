import { z } from 'zod';
import { TeamJoinError } from './workspaceSetup';

// Membership is checked on the AX_TF shared drive itself, never an individual file.
export const teamDriveId = '0APlC9uLUXvp8Uk9PVA';

export function isNamedEditor(
  type: string,
  role: string,
  email: string | null | undefined,
  osEmail: string,
) {
  return (
    type === 'user' &&
    email?.toLowerCase() === osEmail.toLowerCase() &&
    ['organizer', 'fileOrganizer', 'writer', 'owner'].includes(role)
  );
}

export const missingEditor =
  'AX팀 공유 드라이브의 편집 멤버인지 확인하지 못했습니다. 드라이브 관리자에게 OS 로그인 이메일의 편집 권한을 요청하거나 관리장 운영자에게 초대를 요청하세요.';

const pageShape = z.object({
  permissions: z.array(
    z.object({
      type: z.string(),
      role: z.string(),
      emailAddress: z.string().optional(),
      deleted: z.boolean().optional(),
      expirationTime: z.string().optional(),
    }),
  ),
  nextPageToken: z.string().min(1).optional(),
});

export async function verifyGoogleTeamEditor(access: string, osEmail: string) {
  const url = new URL('https://www.googleapis.com/drive/v3/files/' + teamDriveId + '/permissions');
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('pageSize', '100');
  url.searchParams.set(
    'fields',
    'nextPageToken,permissions(type,role,emailAddress,deleted,expirationTime)',
  );
  const seen = new Set<string>();
  const signal = AbortSignal.timeout(15000);
  for (;;) {
    const res = await fetch(url.href, {
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: { Authorization: 'Bearer ' + access },
    });
    if (res.status === 403 || res.status === 404) throw new TeamJoinError(missingEditor);
    if (!res.ok) throw new Error('Drive membership lookup failed');
    const { permissions, nextPageToken } = pageShape.parse(await res.json());
    if (
      permissions.some(
        (p) =>
          !p.deleted &&
          (!p.expirationTime || Date.parse(p.expirationTime) > Date.now()) &&
          isNamedEditor(p.type, p.role, p.emailAddress, osEmail),
      )
    )
      return;
    if (!nextPageToken) throw new TeamJoinError(missingEditor);
    if (seen.has(nextPageToken)) throw new Error('Repeated drive permissions page');
    seen.add(nextPageToken);
    url.searchParams.set('pageToken', nextPageToken);
  }
}
