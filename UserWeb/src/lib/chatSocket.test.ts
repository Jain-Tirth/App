import { describe, expect, it } from 'vitest';

describe('socketEndpoint', () => {
  it('derives origin and path from the API base', async () => {
    const { socketEndpoint } = await import('./chatSocket');
    expect(socketEndpoint('http://localhost:3101/api/v1')).toEqual({ origin: 'http://localhost:3101', path: '/api/v1/socket.io' });
    expect(socketEndpoint('https://api.example.com/api/v1/')).toEqual({ origin: 'https://api.example.com', path: '/api/v1/socket.io' });
  });
});
