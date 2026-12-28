import { generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  const ids = Array.from({ length: 1000 }, () => generatePublicId());

  it('should return 11 URL-safe characters', () => {
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    }
  });

  it('should return a different value on every call', () => {
    expect(new Set(ids).size).toBe(ids.length);
  });
});
