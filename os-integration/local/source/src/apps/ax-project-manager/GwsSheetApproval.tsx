'use client';
import { useEffect, useState } from 'react';
import { sheetId, sheetUrl } from '@/lib/ax-manager/sheetLocation';

type Preview = {
  key: string;
  title: string;
  target: string;
  email: string;
  external: boolean;
  availableAt: string;
  confirmation: boolean;
  serverPreview?: string;
  rows: { address: string; before: string; after: string }[];
};
export default function GwsSheetApproval({ accountId }: { accountId: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!preview) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(1, Date.parse(preview.availableAt) - Date.now() + 50),
    );
    return () => clearTimeout(timer);
  }, [preview]);
  const send = async (step: 'preview' | 'approve' | 'confirm') => {
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch(
        '/api/ax-manager/accounts/' + encodeURIComponent(accountId) + '/sheet-approval',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify(step === 'preview' ? { step } : { step, key: preview?.key }),
        },
      );
      const body = await res.json();
      if (!res.ok) {
        setPreview(null);
        setMessage(body.error || '변경 내용을 다시 확인하세요.');
        return;
      }
      if (step === 'preview') {
        if (body.target !== sheetId) {
          setPreview(null);
          setMessage('이 변경의 대상이 AX팀 프로젝트 관리장 원본과 일치하지 않습니다.');
          return;
        }
        setPreview(body);
        setNow(Date.now());
      } else {
        setPreview(
          body.confirmation && preview
            ? { ...preview, confirmation: true, key: body.key, serverPreview: body.serverPreview }
            : null,
        );
        setMessage(body.message);
      }
    } catch {
      setMessage('응답을 받지 못했습니다. 변경 내용을 다시 확인하세요.');
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };
  const button = 'rounded border px-3 py-1 text-sm disabled:opacity-50';
  const waiting = !!preview && Date.parse(preview.availableAt) > now;
  return (
    <div className="mt-2 space-y-2">
      {!preview ? (
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={() => void send('preview')}
        >
          시트 변경 내용 확인
        </button>
      ) : (
        <div className="space-y-2 rounded border p-3 text-sm">
          <p>
            <a href={sheetUrl + '/edit'} target="_blank" rel="noreferrer" className="underline">
              {preview.title}
            </a>{' '}
            · {preview.email}
          </p>
          {preview.external && <p>외부에 공유된 시트입니다.</p>}
          <div className="max-h-60 overflow-auto">
            <table className="w-full text-left">
              <thead>
                <tr>
                  <th>셀</th>
                  <th>현재 값</th>
                  <th>반영할 값</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r, i) => (
                  <tr key={i}>
                    <td>{r.address}</td>
                    <td className="max-w-48 break-all whitespace-pre-wrap">{r.before}</td>
                    <td className="max-w-48 break-all whitespace-pre-wrap">{r.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.serverPreview && (
            <div>
              <p>서버가 요청한 최종 확인 내용</p>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all">
                {preview.serverPreview}
              </pre>
            </div>
          )}
          {waiting && (
            <p>
              기존 ARTIWS 제안과 중복 실행되지 않도록{' '}
              {new Date(preview.availableAt).toLocaleTimeString('ko-KR')}부터 여기서 승인할 수
              있습니다.
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              className={button}
              disabled={busy || waiting}
              onClick={() => void send(preview.confirmation ? 'confirm' : 'approve')}
            >
              {preview.confirmation ? '최종 확인하고 반영' : '이 변경 승인'}
            </button>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              닫기
            </button>
          </div>
        </div>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </div>
  );
}
