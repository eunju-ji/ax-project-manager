import { sheetUrl } from '@/lib/ax-manager/sheetLocation';

export function managerSheetLink(value: string) {
  const editUrl = sheetUrl + '/edit';
  if (value === sheetUrl || value === editUrl) return editUrl;
  if (!value.startsWith(editUrl + '#')) return undefined;
  const anchor = value.slice(editUrl.length);
  if (/^#gid=\d+(?:&range=[A-Z]+[1-9]\d*(?::[A-Z]+[1-9]\d*)?)?$/.test(anchor))
    return editUrl + anchor;
}
