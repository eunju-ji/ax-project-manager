import { redirect } from 'next/navigation';
import AxProjectManagerApp from '@/apps/ax-project-manager';
import { getSession } from '@/lib/auth/session';

export const metadata = { title: 'AX팀 프로젝트 관리장 · AD Ontology OS' };
export const dynamic = 'force-dynamic';

export default async function AxManagerPage({ searchParams }: { searchParams: { view?: string; project?: string } }) {
  if (!(await getSession())) {
    const params = new URLSearchParams();
    if (searchParams.view && ['accounts', 'sheet', 'admin'].includes(searchParams.view))
      params.set('view', searchParams.view);
    if (searchParams.view === 'admin' && typeof searchParams.project === 'string' && searchParams.project.length <= 256)
      params.set('project', searchParams.project);
    const target = '/ax-manager' + (params.size ? '?' + params.toString() : '');
    redirect('/signin?from=' + encodeURIComponent(target));
  }

  return (
    <main className="h-dvh">
      <AxProjectManagerApp />
    </main>
  );
}
