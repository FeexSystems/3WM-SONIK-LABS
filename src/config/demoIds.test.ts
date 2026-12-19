// 3WM SONIK - Demo track id allowlist tests
import { DEMO_TRACK_IDS, isExactDemoId } from './demoIds';

describe('demoIds', () => {
  describe('DEMO_TRACK_IDS', () => {
    it('contains exactly the known demo track id', () => {
      expect(DEMO_TRACK_IDS.has('demo-track-1')).toBe(true);
      expect(DEMO_TRACK_IDS.size).toBe(1);
    });
  });

  describe('isExactDemoId', () => {
    it('returns true for an exact allowlisted id', () => {
      expect(isExactDemoId('demo-track-1')).toBe(true);
    });

    it('returns false for a prefix-only match', () => {
      expect(isExactDemoId('demo-track-999-hacker')).toBe(false);
    });

    it('returns false for a substring-only match', () => {
      expect(isExactDemoId('not-demo-track-1-at-all')).toBe(false);
    });

    it('returns false for an id that merely contains a demo-like path segment', () => {
      expect(isExactDemoId('/tracks/demo-track-1/settings')).toBe(false);
    });

    it('returns false for an unrelated id starting with "demo"', () => {
      expect(isExactDemoId('demo')).toBe(false);
      expect(isExactDemoId('demoware')).toBe(false);
    });

    it('returns false for undefined, empty string, and other falsy-ish inputs', () => {
      expect(isExactDemoId(undefined)).toBe(false);
      expect(isExactDemoId('')).toBe(false);
    });
  });
});
