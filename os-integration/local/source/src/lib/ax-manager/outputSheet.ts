import { sheetId } from './sheetLocation';

export function outputSheet() {
  const host = new URL(process.env.NEXTAUTH_URL || 'http://localhost').hostname;
  const local =
    process.env.NODE_ENV !== 'production' || ['localhost', '127.0.0.1', '[::1]'].includes(host);
  const configured = process.env.AX_MANAGER_OUTPUT_SHEET_ID?.trim();
  if (configured) return configured === sheetId ? sheetId : '';
  return local ? '' : sheetId;
}
