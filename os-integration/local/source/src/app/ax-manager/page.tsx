import { redirect } from 'next/navigation';
import AxProjectManagerApp from '@/apps/ax-project-manager';
import { getSession } from '@/lib/auth/session';

export const metadata = { title: 'AX팀 프로젝트 관리장 · AD Ontology OS' };
export const dynamic = 'force-dynamic';

export default async function AxManagerPage({ searchParams }: { searchParams: { view?: string } }) {
  if (!(await getSession())) {
    const target = ['accounts', 'sheet', 'admin'].includes(searchParams.view ?? '')
      ? '/ax-manager?view=' + searchParams.view
      : '/ax-manager';
    redirect('/signin?from=' + encodeURIComponent(target));
  }

  return (
    <main className="h-dvh">
      <AxProjectManagerApp />
    </main>
  );
}
