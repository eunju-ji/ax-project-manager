import { sheetId } from './sheetLocation';

export async function canEditManagerSheet(access: string): Promise<boolean> {
  const url = new URL('https://www.googleapis.com/drive/v3/files/' + sheetId);
  url.search = new URLSearchParams({
    supportsAllDrives: 'true',
    fields: 'id,isAppAuthorized,trashed,capabilities(canEdit)',
  }).toString();
  const response = await fetch(url.href, {
    headers: { Authorization: 'Bearer ' + access },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return false;
  const file = await response.json();
  return (
    file.id === sheetId &&
    file.trashed === false &&
    file.isAppAuthorized === true &&
    file.capabilities?.canEdit === true
  );
}
