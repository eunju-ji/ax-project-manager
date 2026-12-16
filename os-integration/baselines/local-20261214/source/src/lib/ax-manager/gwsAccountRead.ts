import { sql } from 'drizzle-orm';
import { withUserScope } from '@/lib/db/withUserScope';
import { TeamSheetConflict } from './autoSheet';
import { ranges } from './accountsSheet';
import { readGwsWorkbookDetails } from './gwsSheetRead';
import { GwsConnectionError, gwsWorkConnection } from './gwsWorkAuth';
import { sheetId } from './sheetLocation';

export async function readGwsAccountSheet(user: string, account: string) {
  let conn: Awaited<ReturnType<typeof gwsWorkConnection>>;
  try {
    conn = await gwsWorkConnection(user, account);
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof GwsConnectionError
            ? error.message
            : 'gws-work 계정을 확인하지 못했습니다.',
      },
      { status: error instanceof GwsConnectionError ? (error.status ?? 502) : 502 },
    );
  }
  const lastReadAt = new Date().toISOString();
  let summary:
    | {
        sheetTitle: string;
        rowCount: number;
        tabs: { title: string; rowCount: number }[];
        lastReadAt: string;
      }
    | undefined;
  let result = 'gws-work에서 관리장 시트를 읽지 못했습니다. 계정의 공유 권한을 확인하세요.';
  try {
    const book = await readGwsWorkbookDetails(conn.access, sheetId, conn.connectionId, {
      epoch: conn.epoch,
      googleSubject: conn.googleSubject,
    });
    const tabs = ranges.map(([title, column]) => {
      const grid = book.sheets.find((s) => s.properties.title === title);
      if (!grid) throw new TeamSheetConflict(title + ' 탭을 확인하세요.');
      const rows = grid.data?.[0]?.rowData?.slice(3) ?? [];
      const col = column.charCodeAt(0) - 65;
      const rowCount = rows.filter((row) => {
        const cell = row.values?.[col];
        const value = cell?.effectiveValue ?? cell?.userEnteredValue;
        return !!value && Object.values(value).some((v) => String(v).trim().length > 0);
      }).length;
      return { title, rowCount };
    });
    summary = {
      sheetTitle: book.title,
      rowCount: tabs.reduce((n, tab) => n + tab.rowCount, 0),
      tabs,
      lastReadAt,
    };
    result = '조회 성공';
  } catch (error) {
    if (error instanceof TeamSheetConflict) result = error.message;
  }
  try {
    await withUserScope(user, async (tx) => {
      await conn.verify(tx);
      await tx.execute(sql`UPDATE ax_manager_google_accounts SET last_read_at=${lastReadAt},
        last_read_result=${result}, sheet_title=${summary?.sheetTitle ?? null},row_count=${summary?.rowCount ?? null}
        WHERE user_id=${user} AND id=${account} AND provider='gws-work'`);
    });
  } catch {
    return Response.json(
      { error: '연결 상태가 변경되었습니다. 다시 조회하세요.' },
      { status: 409 },
    );
  }
  return summary
    ? Response.json(summary)
    : Response.json({ error: result, lastReadAt }, { status: 502 });
}
