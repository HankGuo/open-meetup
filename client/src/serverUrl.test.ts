import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServerApiUrl, getServerBaseUrl } from './serverUrl';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('server URL resolution', () => {
  it('prefers an explicit server URL and removes trailing slashes', () => {
    vi.stubEnv('VITE_SERVER_URL', ' http://192.168.1.30:8080/// ');
    expect(getServerBaseUrl()).toBe('http://192.168.1.30:8080');
  });

  it('uses the current origin in a browser', () => {
    vi.stubEnv('VITE_SERVER_URL', '');
    vi.stubGlobal('window', { location: { origin: 'http://192.168.1.40:8090/' } });
    expect(buildServerApiUrl('api/room/current')).toBe('http://192.168.1.40:8090/api/room/current');
    expect(buildServerApiUrl('/health')).toBe('http://192.168.1.40:8090/health');
  });

  it('uses the local development fallback outside a browser', () => {
    vi.stubEnv('VITE_SERVER_URL', '');
    expect(getServerBaseUrl()).toBe('http://localhost:3001');
  });
});
