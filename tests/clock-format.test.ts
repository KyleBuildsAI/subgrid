import { describe, expect, it } from 'vitest';
import { formatClock, formatTime } from '../src/ui/dom';

describe('formatClock', () => {
  it('rounds to tenths before carrying seconds into the next minute', () => {
    expect(formatClock(59.94)).toBe('00:59.9');
    expect(formatClock(59.97)).toBe('01:00.0');
    expect(formatClock(599.95)).toBe('10:00.0');
    expect(formatClock(60.12)).toBe('01:00.1');
  });
});

describe('formatTime', () => {
  it('shows only elapsed whole seconds at a minute boundary', () => {
    expect(formatTime(59.97)).toBe('0:59');
    expect(formatTime(60)).toBe('1:00');
  });
});
