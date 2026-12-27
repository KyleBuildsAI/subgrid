import { describe, expect, it, vi } from 'vitest';
import { sanitizeState } from '../src/app/state';
import { VisualSync, playbackOutput } from '../src/app/visual-sync';

function output(deviceId: string, groupId = deviceId, label = deviceId) {
  return { deviceId, groupId, label, kind: 'audiooutput' as const };
}

function outputs(active: string, session = 'first') {
  const group = (id: string) => session + '-' + id;
  return [
    output('default', group(active), 'Default - ' + active),
    output('communications', group('headphones')),
    output('headphones', group('headphones')),
    output('wired', group('wired')),
    output('airpods', group('airpods')),
  ];
}

describe('VISUAL SYNC for the main audio output', () => {
  it('uses the physical endpoint behind the system default, ignoring input and private headphone devices', () => {
    const devices = outputs('wired');
    expect(playbackOutput([{ ...output('mic', 'first-wired'), kind: 'audioinput' }, ...devices])).toEqual(devices[3]);
    expect(playbackOutput(outputs('airpods'))?.deviceId).toBe('airpods');
    expect(playbackOutput(outputs('wired', 'second'))?.deviceId).toBe('wired');
  });

  it('never guesses from device order, hidden identities, anonymous aliases or ambiguous groups', () => {
    expect(playbackOutput([])).toBeNull();
    expect(playbackOutput([output('wired'), output('headphones')])).toBeNull();
    expect(playbackOutput([output('default', ''), output('', '')])).toBeNull();
    expect(playbackOutput([output('default', 'x'), output('communications', 'x')])).toBeNull();
    expect(playbackOutput([output('default', 'x'), output('a', 'x'), output('b', 'x')])).toBeNull();
  });

  it('migrates the old offset exactly once, switches, reconnects, restarts and resets just the active device', async () => {
    let devices = outputs('wired');
    const state = sanitizeState({ avOffsetMs: 35, phonesDevice: 'headphones' });
    const apply = vi.fn();
    const changed = vi.fn();
    const sync = new VisualSync(state, async () => devices, apply, changed);
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(35, 'wired');
    expect(state.avOffsetMs).toBe(0);
    await sync.refresh();
    devices = outputs('airpods');
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(0, 'airpods');
    expect(changed).toHaveBeenCalledTimes(1);
    sync.set(150);
    expect(changed).toHaveBeenCalledTimes(2);
    devices = [];
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(0, null);
    devices = outputs('airpods', 'reconnected');
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(150, 'airpods');
    devices = outputs('wired', 'reconnected');
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(35, 'wired');
    sync.set(-20);

    const restored = sanitizeState(JSON.parse(JSON.stringify(state)));
    const restarted = new VisualSync(restored, async () => devices, apply);
    devices = outputs('airpods', 'restart');
    await restarted.refresh();
    expect(apply).toHaveBeenLastCalledWith(150, 'airpods');
    restarted.set(0);
    devices = outputs('wired', 'restart');
    await restarted.refresh();
    expect(apply).toHaveBeenLastCalledWith(-20, 'wired');
    devices = outputs('airpods', 'restart');
    await restarted.refresh();
    expect(apply).toHaveBeenLastCalledWith(0, 'airpods');
    expect(restored.phonesDevice).toBe('headphones');
  });

  it('does not store anonymous edits against a known output when enumeration fails', async () => {
    let available = true;
    const state = sanitizeState({ avOffsetsByDevice: { wired: 65 } });
    const apply = vi.fn();
    const sync = new VisualSync(state, async () => {
      if (!available) throw new Error('No permission');
      return outputs('wired');
    }, apply);
    await sync.refresh();
    available = false;
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(0, null);
    sync.set(115);
    expect(apply).toHaveBeenLastCalledWith(115, null);
    available = true;
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(65, 'wired');
    expect(state.avOffsetsByDevice).toEqual({ wired: 65 });
  });

  it('keeps anonymous edits across focus checks but discards them on a device change, even if focus races it', async () => {
    const state = sanitizeState({ avOffsetMs: 45 });
    const apply = vi.fn();
    let devices: ReturnType<typeof outputs> = [];
    const sync = new VisualSync(state, async () => devices, apply);
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(0, null);
    sync.set(85);
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(85, null);
    await Promise.all([sync.refresh(true), sync.refresh()]);
    expect(apply).toHaveBeenLastCalledWith(0, null);
    expect(state.avOffsetsByDevice).toEqual({});
    devices = outputs('wired');
    await sync.refresh();
    expect(apply).toHaveBeenLastCalledWith(45, 'wired');
  });

  it('keeps an edit made during a switch with the newly identified output, ignoring stale enumerations', async () => {
    const state = sanitizeState({ avOffsetsByDevice: { wired: -5 } });
    const apply = vi.fn();
    let resolveOld!: (devices: ReturnType<typeof outputs>) => void;
    const old = new Promise<ReturnType<typeof outputs>>((resolve) => { resolveOld = resolve; });
    let devices = Promise.resolve(outputs('wired'));
    const sync = new VisualSync(state, () => devices, apply);
    await sync.refresh();
    devices = old;
    const pending = sync.refresh(true);
    devices = Promise.resolve(outputs('airpods'));
    const latest = sync.refresh(true);
    sync.set(190);
    await latest;
    resolveOld(outputs('wired'));
    await pending;
    expect(apply).toHaveBeenLastCalledWith(190, 'airpods');
    expect(state.avOffsetsByDevice).toEqual({ wired: -5, airpods: 190 });
  });

  it('sanitizes device keys and milliseconds and refuses to reapply a stale global value', () => {
    const state = sanitizeState({ avOffsetMs: 80, avOffsetsByDevice: {
      wired: -500, bluetooth: 900, speakers: 5, default: 15, communications: 30,
      ' ': 45, ['__proto__']: 90, bad: Infinity, wrong: '0', ['a'.repeat(513)]: 50,
    } });
    expect(state.avOffsetsByDevice).toEqual({ wired: -100, bluetooth: 400, speakers: 5 });
    expect(state.avOffsetMs).toBe(0);
    expect(sanitizeState({ avOffsetsByDevice: [100] }).avOffsetsByDevice).toEqual({});
    expect(sanitizeState(state)).toEqual(state);
  });
});
