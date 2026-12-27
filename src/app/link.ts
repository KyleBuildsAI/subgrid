import type { StageVisual, Transition, VisualId } from './visual';
import type { ShowKey } from './visual-keys';
import type { MilkPcm, MilkPresetBody, MilkTextureFile, VisualSettings } from '../milk/milk-types';
import type { FrameStats } from '../ui/frame-pacing';
import type { NowPlaying } from '../ui/hud';
import type { VizFrame } from '../viz/frame';

/**
 * The output window has no audio and no preset folder. Everything it shows arrives from the
 * operator window over one MessagePort, and it answers on the same port.
 */

/** A converted preset with the image files its shaders sample: all a window needs to show it. */
export interface StagePreset {
  /** Id in the preset list: 'builtin:<slug>' or 'lib:<hash>'. */
  id: string;
  name: string;
  body: MilkPresetBody;
  textures: MilkTextureFile[];
}

/** Operator window to output window. */
export type LinkMessage =
  /** Audio features of one presented frame; `pcm` rides along while either stage shows or warms a preset. */
  | { type: 'frame'; frame: VizFrame; pcm?: MilkPcm }
  | { type: 'track'; track: NowPlaying | null }
  | { type: 'look'; infoInOutput: boolean; palette: string; reverb: boolean; delay: boolean }
  /** The VISUALS menu, and the sample rate of the PCM that will follow. */
  | { type: 'visuals'; settings: VisualSettings; sampleRate: number }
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
  /** MilkDrop motion mode, or null while a native scene shows. */
  motion: string | null;
  /** Share of the MilkDrop picture that is not black, 0..1; null while a native scene shows. */
  lit: number | null;
  /** 'frame' messages that arrived per second, and how many of them carried PCM. */
  messagesPerSecond: number;
  pcmPerSecond: number;
}

/** Output window to operator window. */
export type LinkReply =
  /** Only on a change of picture, PCM demand or transition state. */
  | { type: 'rendering'; id: VisualId; pcm: boolean; transitioning: boolean }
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
