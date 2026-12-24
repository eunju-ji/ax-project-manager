'use client';

import { useEffect, useState } from 'react';
import styles from './manager.module.css';

type Row = { project_id: string; project_name: string; task_id: string | null; task_title: string | null; task_status: string | null; due_date: string | null };
const statusNames: Record<string, string> = { completed: '완료', in_progress: '진행 중', planned: '예정', rework: '재작업' };

export default function StatusOverview() {
  const [rows, setRows] = useState<Row[]>();
  const [demos,setDemos] = useState<{id:string;task_id:string}[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const response = await fetch('/api/ax-manager/overview', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!Array.isArray(result)) throw new Error();
        if (!controller.signal.aborted) { setRows(result); setFailed(false); }
        const list = await fetch('/api/ax-manager/demos', { cache: 'no-store', signal: controller.signal })
          .then(response => response.ok ? response.json() : [])
          .catch(() => []);
        if (!controller.signal.aborted && Array.isArray(list)) setDemos(list);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(read, 60000);
      }
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [attempt]);
  const projects = new Map<string, Row[]>();
  for (const row of rows || []) {
    if (!projects.has(row.project_id)) projects.set(row.project_id, []);
    projects.get(row.project_id)!.push(row);
  }
  return <section className={styles.sheetPanel}><div className={styles.panelInner}>
    <h1>프로젝트 현황</h1>
    {failed ? <p role="alert">현황을 불러오지 못했습니다. <button onClick={() => setAttempt(n => n + 1)}>다시 시도</button></p>
      : !rows ? <p role="status">현황을 불러오는 중…</p>
      : !rows.length ? <p>등록된 프로젝트가 없습니다.</p> : null}
    {[...projects].map(([id, items]) => <section key={id} className={styles.sheetTable}>
      <h2>{items[0].project_name}</h2>
      {items[0].task_id && <p>태스크 {items.length}개 · 완료 {items.filter(task => task.task_status === 'completed').length}개</p>}
      {items[0].task_id ? <table><thead><tr><th>태스크</th><th>상태</th><th>마감일</th></tr></thead>
        <tbody>{items.map(task => <tr key={task.task_id}><td>{task.task_title}{demos.filter(d => d.task_id===task.task_id).map(d =>
          <details key={d.id}><summary>시연 영상</summary><video controls preload="none" aria-label={'시연 영상 · ' + (task.task_title || '')} style={{maxWidth:'100%',width:480}} src={'/api/ax-manager/demos?id='+d.id}/></details>
        )}</td><td>{statusNames[task.task_status || ''] || '미정'}</td><td>{task.due_date || '미정'}</td></tr>)}</tbody></table>
        : <p>등록된 태스크가 없습니다.</p>}
    </section>)}
  </div></section>;
}
