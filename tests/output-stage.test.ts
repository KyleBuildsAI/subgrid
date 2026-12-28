import { describe, expect, it, vi } from 'vitest';
import type { LinkMessage, LinkReply } from '../src/app/link';
import { OutputPlayer, OutputStage } from '../src/app/output-stage';
import { nativeVisual } from '../src/app/stage-logic';
import { CUT, type StageVisual, type Transition } from '../src/app/visual';

const scene = nativeVisual(0);
const whip: Transition = { style: 'whip', seconds: 0.45, direction: 1, landing: 0.5, seed: 0.1 };

function setup() {
  const sent: LinkMessage[] = [];
  const replies: LinkReply[] = [];
  const display = vi.fn();
  const stage = {
    show: vi.fn(async (_visual: StageVisual, _transition: Transition) => true),
    cue: vi.fn(async (_visual: StageVisual) => null),
  };
  const player = new OutputPlayer((message) => {
    replies.push(message);
    if (message.type === 'rendering') output.rendered(message);
  }, display);
  function postMessage(message: LinkMessage, options?: Transferable[] | StructuredSerializeOptions) {
    const copy = structuredClone(message, Array.isArray(options) ? { transfer: options } : options);
    sent.push(copy);
    if (copy.type === 'cue' || copy.type === 'show') player.receive(copy);
  }
  let manual = true;
  const output = new OutputStage({ postMessage }, () => manual);
  return { sent, replies, display, stage, player, output, automatic: () => { manual = false; } };
}

describe('the linked stage', () => {
  it('retains the current picture and next cue while the GPU starts, sending the full scene only once', async () => {
    const { sent, output, player, stage, display } = setup();
    const warm = nativeVisual(16);
    await output.show(scene, CUT);
    await output.cue(warm);
    expect(stage.show).not.toHaveBeenCalled();
    player.start(stage);
    await Promise.resolve();
    expect(stage.show).toHaveBeenCalledWith(scene, CUT);
    expect(display).toHaveBeenCalledWith(null);
    expect(stage.cue).toHaveBeenCalledWith(warm);
    expect(sent[1]).toEqual({ type: 'cue', visual: warm });
    await output.show(warm, whip);
    expect(sent[2]).toEqual({ type: 'show', id: warm.id, transition: whip, manual: true });
    expect(stage.show).toHaveBeenLastCalledWith(warm, whip);
    expect(display).toHaveBeenLastCalledWith(warm.name);
  });

  it('supplies an uncued or freshly reloaded visual in full and drops superseded work before startup', async () => {
    const { sent, output, player, stage, display, automatic } = setup();
    const warm = nativeVisual(99);
    await output.cue(warm);
    await output.show(warm, whip);
    automatic();
    const reload = nativeVisual(99);
    await output.cue(warm);
    await output.show(reload, { ...whip, style: 'slam' });
    await output.cue(scene);
    expect(sent[3]).toMatchObject({ type: 'show', visual: reload, manual: false });
    player.start(stage);
    await Promise.resolve();
    expect(stage.show).toHaveBeenCalledTimes(1);
    expect(stage.cue).toHaveBeenCalledExactlyOnceWith(scene);
    expect(display).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('reports each rendering change once, including a new show of the same scene', async () => {
    const { output, player, replies } = setup();
    const live = nativeVisual(99);
    await output.show(live, CUT);
    player.frame(live.id, false);
    await output.show(scene, whip);
    expect(output.rendering).toBeNull();
    player.frame(live.id, true);
    expect(output.rendering).toBeNull();
    for (let i = 0; i < 240; i++) player.frame(scene.id, true);
    expect(output.rendering?.transitioning).toBe(true);
    player.frame(scene.id, false);
    expect(output.rendering?.transitioning).toBe(false);
    await output.show(scene, CUT);
    expect(output.rendering).toBeNull();
    player.frame(scene.id, false);
    expect(replies).toHaveLength(5);
    expect(output.rendering).toEqual({ type: 'rendering', id: scene.id, transitioning: false });
  });

  it('reports failure by id, retries a live picture once and restores the cue behind it', async () => {
    const { stage, output, player, sent, replies } = setup();
    const live = nativeVisual(32);
    player.start(stage);
    stage.show.mockRejectedValueOnce(new Error('remote driver'));
    await output.show(live, whip);
    expect(replies).toEqual([{ type: 'visual-failed', id: live.id }]);
    await output.cue(scene);
    expect(output.failed(live.id)).toBe(live.name);
    output.failed(live.id);
    expect(sent.slice(2)).toEqual([
      { type: 'show', id: live.id, visual: live, transition: CUT, manual: false },
      { type: 'cue', visual: scene },
    ]);
    await output.show(scene, whip);
    expect(sent.at(-1)).not.toHaveProperty('visual');
  });

  it('never flashes a superseded name and fails a missing cue without showing the wrong one', async () => {
    const { player, stage, display, replies, output } = setup();
    let finish!: (value: boolean) => void;
    stage.show.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    player.start(stage);
    await output.show(nativeVisual(18), whip);
    await output.show(scene, whip);
    finish(true);
    await Promise.resolve();
    expect(display).toHaveBeenCalledExactlyOnceWith(scene.name);
    player.receive({ type: 'show', id: 'scene:missing', transition: CUT, manual: false });
    expect(replies).toEqual([{ type: 'visual-failed', id: 'scene:missing' }]);
  });
});
