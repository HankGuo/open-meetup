import { describe, expect, it, vi } from 'vitest';
import { shouldDiscardTicket, verifyTicket } from './ticket';

const ticket = 'TKT-ABC12345';

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('verifyTicket', () => {
  it('accepts only a successful response with an explicit valid flag', async () => {
    const fetcher = vi.fn().mockResolvedValue(response(200, { valid: true }));

    await expect(verifyTicket(ticket, fetcher)).resolves.toEqual({ status: 'valid' });
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/room\/ticket-check$/),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ ticket }) }),
    );
  });

  it('treats a confirmed invalid ticket as the only discardable result', async () => {
    const result = await verifyTicket(ticket, vi.fn().mockResolvedValue(response(200, { valid: false })));

    expect(result.status).toBe('invalid');
    expect(shouldDiscardTicket(result)).toBe(true);
  });

  it.each([
    ['a network failure', vi.fn().mockRejectedValue(new TypeError('fetch failed'))],
    ['rate limiting', vi.fn().mockResolvedValue(response(429, { valid: false }))],
    ['a server failure', vi.fn().mockResolvedValue(response(503, {}))],
    ['a malformed success payload', vi.fn().mockResolvedValue(response(200, {}))],
  ])('preserves the ticket after %s', async (_case, fetcher) => {
    const result = await verifyTicket(ticket, fetcher);

    expect(result).toMatchObject({
      status: 'unavailable',
      error: expect.stringContaining('Ticket 已保留'),
    });
    expect(shouldDiscardTicket(result)).toBe(false);
  });

  it('preserves the ticket when the response is not valid JSON', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('not-json', { status: 200 }));
    const result = await verifyTicket(ticket, fetcher);

    expect(result.status).toBe('unavailable');
    expect(shouldDiscardTicket(result)).toBe(false);
  });
});
