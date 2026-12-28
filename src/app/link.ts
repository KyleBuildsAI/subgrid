import type { ShowKey } from './visual-keys';
import type { StageVisual, Transition, VisualId, VisualSettings } from './visual';
import type { FrameStats } from '../ui/frame-pacing';
import type { NowPlaying } from '../ui/hud';
import type { VizFrame } from '../viz/frame';

/** Operator window to output window. */
export type LinkMessage =
  | { type: 'frame'; frame: VizFrame }
  | { type: 'track'; track: NowPlaying | null }
  | { type: 'look'; infoInOutput: boolean; palette: string; reverb: boolean; delay: boolean }
  | { type: 'visuals'; settings: VisualSettings }
  /** The LED that is lit in the row of the operator window. */
  | { type: 'dot'; index: number }
  | { type: 'cue'; visual: StageVisual }
  | { type: 'show'; id: VisualId; transition: Transition; manual: boolean; visual?: StageVisual }
  /** Asks for a 'stats' reply measured over the next `ms` milliseconds. */
  | { type: 'measure'; request: number; ms: number };

/** What the output window measured for a 'measure' request. */
export interface OutputStats extends FrameStats {
  /** Backing size of the canvas that is showing, "<width>x<height>". */
  canvas: string;
  hudVisible: boolean;
  visibleTitle: string | null;
  /** Feature frames received per second. */
  messagesPerSecond: number;
  lit: number;
  fpsCap: VisualSettings['fpsCap'];
}

/** Output window to operator window. */
export type LinkReply =
  | { type: 'rendering'; id: VisualId; transitioning: boolean }
  | { type: 'visual-failed'; id: VisualId }
  | { type: 'key'; key: ShowKey; shift: boolean }
  | { type: 'stats'; request: number; stats: OutputStats };

const PORT_MESSAGE = 'subgrid:output-port';

/** The preload script forwards the MessagePort from the main process via window.postMessage. */
export function onLinkPort(callback: (port: MessagePort) => void): void {
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== PORT_MESSAGE || event.ports.length === 0) return;
    callback(event.ports[0]);
  });
}
