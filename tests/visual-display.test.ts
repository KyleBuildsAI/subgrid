import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHOW_SETTINGS, type ShowSettings } from '../src/app/visual';
import { PIP_COUNT, VisualDisplay } from '../src/ui/visual-display';

function control() {
  const classes = new Set<string>();
  const target = new EventTarget();
  return Object.assign(target, {
    textContent: '',
    setAttribute: vi.fn(),
    classList: {
      add: vi.fn((key: string) => classes.add(key)),
      remove: vi.fn((key: string) => classes.delete(key)),
      contains: (key: string) => classes.has(key),
      toggle: (key: string, on: boolean) => on ? classes.add(key) : classes.delete(key),
    },
    click: () => target.dispatchEvent(new Event('click')),
  });
}

function setup() {
  const pips = Array.from({ length: PIP_COUNT }, control);
  const refs = {
    nextPips: { hidden: true, children: pips }, nextName: control(), nextWell: control(),
    autoButton: control(), paceButton: control(), lockButton: control(), presetPrev: control(), presetNext: control(),
    presetName: control(), presetIndex: control(), hud: { setVisual: vi.fn() },
  };
  const display = new VisualDisplay(refs as unknown as ConstructorParameters<typeof VisualDisplay>[0]);
  const show = {
    settings: { ...DEFAULT_SHOW_SETTINGS }, next: vi.fn(), back: vi.fn(),
    setSettings(changes: Partial<ShowSettings>) {
      Object.assign(this.settings, changes);
      display.settings(this.settings, 0);
    },
  };
  display.bind(show);
  show.setSettings({});
  return { pips, display, refs, show };
}

describe('visual display', () => {
  it('extinguishes the rightmost pip first, exactly eight times with no other writes', () => {
    const { pips, display } = setup();
    for (let frame = 0; frame <= 12 * 240; frame++) {
      display.countdown(frame / (12 * 240));
      if (frame === 12 * 120) expect(pips.map((pip) => pip.classList.contains('is-on'))).toEqual([true, true, true, true, false, false, false, false]);
    }
    for (const pip of pips) {
      expect(pip.classList.add).toHaveBeenCalledExactlyOnceWith('is-on');
      expect(pip.classList.remove).toHaveBeenCalledExactlyOnceWith('is-on');
    }
  });

  it('uses the same history for rail and notch, keeps pace selectable, and hides the lamps under LOCK or AUTO off', () => {
    const { refs, show } = setup();
    refs.presetPrev.click();
    refs.presetNext.click();
    refs.nextWell.click();
    expect(show.back).toHaveBeenCalledTimes(1);
    expect(show.next).toHaveBeenCalledTimes(2);
    refs.lockButton.click();
    expect(refs.nextPips.hidden).toBe(true);
    expect(refs.paceButton.classList.contains('is-on')).toBe(true);
    refs.autoButton.click();
    refs.lockButton.click();
    expect(refs.nextPips.hidden).toBe(true);
    expect(refs.paceButton.classList.contains('is-on')).toBe(false);
    for (const pace of ['WILD', 'CALM', 'FLOW']) {
      refs.paceButton.click();
      expect(refs.paceButton.textContent).toBe(pace);
    }
    refs.autoButton.click();
    expect(refs.nextPips.hidden).toBe(false);
  });

  it('shows whole-list positions, keeps a warming name dim and does not reset the HUD on refresh', () => {
    const { display, refs } = setup();
    display.current('scene:grid', 'GRID', 3, 1520, -1);
    expect(refs.presetIndex.textContent).toBe('3/1520');
    display.rail('GRID', 3, 1521);
    expect(refs.hud.setVisual).toHaveBeenCalledExactlyOnceWith('scene:grid', null, -1);
    display.current('scene:solar-flare', 'Solar Flare', 13, 1521);
    expect(refs.hud.setVisual).toHaveBeenLastCalledWith('scene:solar-flare', null, 1);
    for (const ready of [false, true]) {
      display.upcoming({ id: 'scene:grid', name: 'GRID', ready });
      expect(refs.nextName.textContent).toBe('GRID');
      expect(refs.nextName.classList.contains('is-dim')).toBe(!ready);
    }
    display.upcoming(null);
    expect(refs.nextName.classList.contains('is-dim')).toBe(true);
  });
});
