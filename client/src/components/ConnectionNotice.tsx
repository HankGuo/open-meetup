import { AlertTriangle, X } from 'lucide-react';
import { useMeeting } from '../context/MeetingContext';

export function ConnectionNotice() {
  const { error, clearError } = useMeeting();
  if (!error) return null;

  return (
    <div
      role="alert"
      className="fixed inset-x-3 bottom-3 z-[90] mx-auto flex max-w-2xl items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-[var(--shadow-2)]"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <strong className="block font-semibold">操作未完成</strong>
        <p className="mt-0.5 break-words leading-5">{error}</p>
        <p className="mt-1 text-xs text-amber-800">请检查局域网连接后重试，当前页面数据未被这次操作替换。</p>
      </div>
      <button
        type="button"
        onClick={clearError}
        aria-label="关闭错误提示"
        className="btn-base btn-secondary h-8 w-8 shrink-0 rounded-md p-0"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
