import { describe, expect, it } from 'vitest';
import { clickRoute, pushToNotification } from './pushMessage';

describe('pushToNotification', () => {
  it('shows the backend title and body and maps the deep link to an app route', () => {
    const shown = pushToNotification(
      JSON.stringify({ title: 'Mutual match', body: 'You both said yes.', url: '/app/interests?tab=accepted', tag: 'n-1' }),
    );
    expect(shown.title).toBe('Mutual match');
    expect(shown.options).toMatchObject({ body: 'You both said yes.', tag: 'n-1', data: { route: '/interests?status=accepted' } });
  });

  it.each([null, '', 'not json', '[]', '42'])('shows a generic notice for %s', (raw) => {
    const shown = pushToNotification(raw);
    expect(shown.title).toBe('Dhobi Matrimony');
    expect(shown.options.data.route).toBe('/notifications');
  });

  it('never opens a foreign url and truncates long text', () => {
    const shown = pushToNotification(JSON.stringify({ title: 'x'.repeat(500), url: 'https://evil.example/app' }));
    expect(shown.title).toHaveLength(120);
    expect(shown.options.data.route).toBe('/notifications');
  });
});

describe('clickRoute', () => {
  it('accepts only same-origin paths', () => {
    expect(clickRoute({ route: '/interests' })).toBe('/interests');
    expect(clickRoute({ route: '//evil.example' })).toBe('/notifications');
    expect(clickRoute({ route: 'https://evil.example' })).toBe('/notifications');
    expect(clickRoute(null)).toBe('/notifications');
  });
});
