import type { LinkMessage, LinkReply } from './link';
import { CUT, type StageVisual, type Transition, type VisualId, type VisualStage } from './visual';

type StageMessage = Extract<LinkMessage, { type: 'cue' | 'show' }>;
type Rendering = Extract<LinkReply, { type: 'rendering' }>;

/** Queue the output commands in order. Neither window waits for the other GPU. */
export class OutputStage implements VisualStage {
  private cued: StageVisual | null = null;
  private current: StageVisual | null = null;
  private retried = false;
  /** A new show must wait for its own rendering report, even on a quick round trip. */
  rendering: Rendering | null = null;
  // Keep feeding the old picture until the output itself says the deck is idle.
  wantsPcm = false;

  rendered(frame: Rendering): void {
    this.wantsPcm = frame.pcm;
    this.rendering = frame.id === this.current?.id ? frame : null;
  }

  constructor(private readonly port: Pick<MessagePort, 'postMessage'>, private readonly manual: () => boolean) {}

  async cue(visual: StageVisual): Promise<null> {
    this.post({ type: 'cue', visual });
    this.cued = visual;
    return null;
  }

  async show(visual: StageVisual, transition: Transition): Promise<boolean> {
    const manual = transition.style !== 'cut' && visual.id !== this.current?.id && this.manual();
    const message: StageMessage = { type: 'show', id: visual.id, transition, manual };
    // Two loads of one preset can choose different random textures.
    if (visual !== this.cued) message.visual = visual;
    this.post(message);
    this.current = visual;
    this.rendering = null;
    this.cued = null;
    this.retried = false;
    return true;
  }

  /** A failed cue is disposable. Retry a lost live picture once, keeping the next cue behind it. */
  failed(id: VisualId): string | null {
    if (this.cued?.id === id) this.cued = null;
    if (!this.current || this.current.id !== id) return null;
    if (!this.retried) {
      this.retried = true;
      this.post({ type: 'show', id, transition: CUT, manual: false, visual: this.current });
      if (this.cued) this.post({ type: 'cue', visual: this.cued });
    }
    return this.current.name;
  }

  private post(message: StageMessage): void {
    const visual = message.visual;
    if (visual?.kind === 'preset' && visual.preset.textures.length) {
      // Transfer copies so the operator retains its own files for recovery.
      const textures = visual.preset.textures.map((file) => ({ ...file, bytes: file.bytes.slice(0) }));
      message.visual = { ...visual, preset: { ...visual.preset, textures } };
      this.port.postMessage(message, textures.map((file) => file.bytes));
    } else this.port.postMessage(message);
  }
}

interface Presentation {
  visual: StageVisual;
  transition: Transition;
  manual: boolean;
}

/** The port can arrive before the stage. Retain only the latest show and its following cue. */
export class OutputPlayer {
  private stage: VisualStage | null = null;
  private current: Presentation | null = null;
  private cued: StageVisual | null = null;
  private reported: Rendering | null = null;

  constructor(private readonly reply: (message: LinkReply) => void, private readonly display: (label: string | null) => void) {}

  start(stage: VisualStage): void {
    this.stage = stage;
    if (this.current) void this.present(stage, this.current);
    if (this.cued) void this.prepare(stage, this.cued);
  }

  receive(message: StageMessage): void {
    if (message.type === 'cue') {
      this.cued = message.visual;
      if (this.stage) void this.prepare(this.stage, this.cued);
      return;
    }
    const visual = message.visual ?? this.cued;
    this.cued = null;
    if (visual?.id !== message.id) {
      this.reply({ type: 'visual-failed', id: message.id });
      return;
    }
    this.current = { visual, transition: message.transition, manual: message.manual };
    this.reported = null;
    if (this.stage) void this.present(this.stage, this.current);
  }

  /** The remote tap follows actual warming and mixing, including a slower output deck. */
  frame(id: VisualId, pcm: boolean, transitioning: boolean): void {
    if (this.reported?.id === id && this.reported.pcm === pcm && this.reported.transitioning === transitioning) return;
    this.reported = { type: 'rendering', id, pcm, transitioning };
    this.reply(this.reported);
  }

  private async prepare(stage: VisualStage, visual: StageVisual): Promise<void> {
    try {
      await stage.cue(visual);
    } catch {
      // Keep the data in case the matching show is already on its way.
      if (this.cued === visual) this.reply({ type: 'visual-failed', id: visual.id });
    }
  }

  private async present(stage: VisualStage, request: Presentation): Promise<void> {
    const { visual, transition, manual } = request;
    try {
      if (!await stage.show(visual, transition) || request !== this.current) return;
    } catch {
      if (request === this.current) this.reply({ type: 'visual-failed', id: visual.id });
      return;
    }
    this.display(manual ? visual.name : null);
  }
}
