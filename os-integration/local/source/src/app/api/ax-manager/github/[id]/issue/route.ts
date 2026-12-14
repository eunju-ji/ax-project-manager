import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { browserUser, noSession } from '@/lib/ax-manager/accounts';
import { validAccountId } from '@/lib/ax-manager/accountsRead';
import {
  GithubFailure,
  githubFailure,
  parseIssueUrl,
  readGithubIssue,
} from '@/lib/ax-manager/githubApi';
import { activeGithubAccount } from '@/lib/ax-manager/githubRepo';
import { importTeamWork } from '@/lib/ax-manager/importWork';
import { withUserScope } from '@/lib/db/withUserScope';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await browserUser(req);
  if (!user) return noSession();
  try {
    if (!validAccountId(params.id)) throw new GithubFailure(400, '잘못된 계정 ID입니다.');
    const input = await req.json().catch(() => null);
    if (!input || !['preview', 'publish'].includes(input.action))
      throw new GithubFailure(400, '요청을 확인하세요.');
    parseIssueUrl(input.url);
    if (
      input.action === 'publish' &&
      (!validAccountId(input.workspaceId || '') ||
        typeof input.project !== 'string' ||
        !input.project.trim() ||
        input.project.length > 120)
    )
      throw new GithubFailure(400, '대상 워크스페이스와 프로젝트를 선택하세요.');
    const account = await activeGithubAccount(user.id, params.id);
    const issue = await readGithubIssue(input.url, account.access, account.githubId);
    const version = createHash('sha256').update(JSON.stringify(issue)).digest('hex');
    if (input.action === 'preview') {
      await withUserScope(user.id, account.verifyConnection);
      return Response.json(
        { issue: { ...issue, assignee: issue.assigneeIsActor ? user.name : undefined }, version },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (input.version !== version)
      throw new GithubFailure(409, '이슈가 변경되었습니다. 미리보기를 다시 확인하세요.');
    const result = await importTeamWork(
      user.id,
      input.workspaceId,
      [
        {
          provider: 'github',
          sourceId: issue.sourceId,
          title: issue.title,
          url: issue.url,
          completed: issue.completed,
          completedAt: issue.completedAt,
          assignee: issue.assignee,
          assigneeIsActor: issue.assigneeIsActor,
          projectName: input.project.trim(),
        },
      ],
      account.verifyConnection,
    );
    return Response.json(result);
  } catch (e) {
    if (
      e instanceof Error &&
      'status' in e &&
      !(e instanceof GithubFailure) &&
      [400, 403, 404, 409].includes(Number(e.status))
    )
      return Response.json(
        { error: '팀 작업공간 또는 프로젝트를 확인하세요.' },
        { status: Number(e.status) },
      );
    return githubFailure(e);
  }
}
