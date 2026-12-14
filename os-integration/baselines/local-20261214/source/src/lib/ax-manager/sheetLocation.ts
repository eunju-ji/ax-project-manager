export const sheetId = '1g69d_vVwIttbk8vDu0A6DPfJ71rxgEdJihMBJ7qgoNU';
export const sheetUrl = 'https://docs.google.com/spreadsheets/d/' + sheetId;

export const fileEditScope = 'https://www.googleapis.com/auth/drive.file';

export function assertManagerSheet(target: string) {
  if (target !== sheetId) throw new Error('지정된 AX팀 프로젝트 관리장만 사용할 수 있습니다.');
}

export function hasFileEditGrant(scope?: string) {
  const scopes = (scope ?? '').split(/\s+/);
  return (
    scopes.includes(fileEditScope) &&
    !scopes.some(
      (s) =>
        s === 'https://www.googleapis.com/auth/drive' ||
        s === 'https://www.googleapis.com/auth/spreadsheets',
    )
  );
}
