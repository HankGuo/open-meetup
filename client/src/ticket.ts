import { buildServerApiUrl } from './serverUrl';

export type TicketVerification =
  { status: 'valid' } | { status: 'invalid'; error: string } | { status: 'unavailable'; error: string };

interface TicketCheckPayload {
  valid?: unknown;
  error?: unknown;
}

export function shouldDiscardTicket(result: TicketVerification): boolean {
  return result.status === 'invalid';
}

export async function verifyTicket(
  ticket: string,
  fetcher: typeof fetch = fetch,
): Promise<TicketVerification> {
  let response: Response;
  try {
    response = await fetcher(buildServerApiUrl('/api/room/ticket-check'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    });
  } catch {
    return unavailable('暂时无法连接房间服务，Ticket 已保留，请恢复连接后重试');
  }

  if (response.status === 429) {
    return unavailable('校验请求过于频繁，Ticket 已保留，请稍后重试');
  }

  let payload: TicketCheckPayload;
  try {
    payload = (await response.json()) as TicketCheckPayload;
  } catch {
    return unavailable('房间服务返回了无法识别的结果，Ticket 已保留，请重试');
  }

  if (payload.valid === true && response.ok) {
    return { status: 'valid' };
  }
  if (payload.valid === false) {
    return {
      status: 'invalid',
      error: typeof payload.error === 'string' ? payload.error : 'Ticket 无效或房间不可用',
    };
  }
  return unavailable(
    response.ok
      ? '房间服务返回了无法识别的结果，Ticket 已保留，请重试'
      : `校验暂时失败（HTTP ${response.status}），Ticket 已保留，请稍后重试`,
  );
}

function unavailable(error: string): TicketVerification {
  return { status: 'unavailable', error };
}
