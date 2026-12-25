import type { MilkPcm, VisualSettings } from '../milk/milk-types';
import { installDefs, windowButtons } from '../ui/controls';
import { h } from '../ui/dom';
import { RateGate } from '../ui/frame-pacing';
import { Hud } from '../ui/hud';
import { icon } from '../ui/icons';
import { createFrame, type VizFrame } from '../viz/frame';
import { paletteById } from '../viz/palette';
import { onLinkPort, type LinkMessage, type LinkReply } from './link';
import { OutputPlayer } from './output-stage';
import type { Platform } from './platform';
import { ShowKeys } from './visual-keys';
import { StageView } from './stage-view';
import { wireWindowButtons } from './window-buttons';

const STALE_MS = 800;
/** The overlay changes at most this often; the visuals run at the display rate. */
const HUD_HZ = 60;
/** Per-second decay of the last frame once the operator stops sending (0.9 and 0.92 per frame at 60 Hz). */
const STALE_KICK_DECAY = 60 * Math.log(0.9);
const STALE_SPECTRUM_DECAY = 60 * Math.log(0.92);
/** Sample rate assumed for the PCM until the operator has said what it is. */
const DEFAULT_SAMPLE_RATE = 44100;

type LookMessage = Extract<LinkMessage, { type: 'look' }>;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Clean visuals window for a second screen, projector or OBS window capture.
 * It plays no audio and has no preset folder: features, PCM, settings and presets all arrive
 * from the operator window, and it runs the same StageView on them.
 */
export async function startOutput(root: HTMLElement, platform: Platform): Promise<void> {
  const hud = new Hud({ chip: false });
  const stageEl = h('section', { class: 'stage' }, hud.el);
  const fullscreenButton = h('button', { class: 'pill small', type: 'button' }, icon('stage'), 'Fullscreen');
  // The window has no frame: its bar carries the window buttons. Where the page is not in a window
  // of its own (a browser tab), a plain close button stands in for them.
  let windowControls: HTMLElement;
  if (platform.hasWindowButtons) {
    installDefs();
    const buttons = windowButtons();
    wireWindowButtons(buttons, platform);
    windowControls = buttons.el;
  } else {
    windowControls = h('button', { class: 'pill small', type: 'button', title: 'Close output window' }, icon('close'));
    windowControls.addEventListener('click', () => window.close());
  }
  const bar = h(
    'div',
    { class: 'output-bar' },
    h('span', null, 'SUBGRID OUTPUT · DOUBLE-CLICK = FULLSCREEN'),
    h('div', { class: 'actions' }, fullscreenButton, windowControls),
  );
  const shell = h('div', { class: 'output' }, stageEl, bar);
  root.replaceChildren(shell);

  let stage: StageView | null = null;
  let port: MessagePort | null = null;
  // What the operator sent last. Messages can arrive before the GPU has started; they are applied once the stage exists.
  let look: LookMessage | null = null;
  let visuals: VisualSettings | null = null;
  let sampleRate = DEFAULT_SAMPLE_RATE;
  let latest: VizFrame = createFrame();
  let latestPcm: MilkPcm | null = null;
  let lastMessage = 0;
  let lastPcm = 0;
  let lastRender = performance.now();
  // Counted for the operator's measurements.
  let frameMessages = 0;
  let pcmMessages = 0;
  let fullscreen = false;
  const hudGate = new RateGate(HUD_HZ);

  const reply = (message: LinkReply) => port?.postMessage(message);

  const player = new OutputPlayer(reply, (label) => hud.showName(label));

  const applyLook = () => {
    if (!look || !stage) return;
    const palette = paletteById(look.palette);
    stage.setPalette(palette);
    document.documentElement.dataset.theme = palette.id;
    hud.setFx(look.reverb, look.delay);
  };

  const applyVisuals = () => {
    if (visuals && stage) stage.setVisuals(visuals);
  };

  const measure = async (view: StageView, request: number, ms: number) => {
    frameMessages = 0;
    pcmMessages = 0;
    const started = performance.now();
    view.beginCapture();
    await wait(ms);
    const stats = view.endCapture();
    const seconds = Math.max(0.001, (performance.now() - started) / 1000);
    const perSecond = (count: number) => Math.round((count / seconds) * 10) / 10;
    const rates = { messagesPerSecond: perSecond(frameMessages), pcmPerSecond: perSecond(pcmMessages) };
    const milk = view.showing?.kind === 'preset';
    const lit = milk ? await view.measureLit() : null;
    const size = view.canvasSize();
    reply({
      type: 'stats',
      request,
      stats: { ...stats, canvas: `${size.width}x${size.height}`, motion: milk ? (view.milkMode()?.motion ?? null) : null, lit, ...rates },
    });
  };

  const onMessage = (message: LinkMessage) => {
    switch (message.type) {
      case 'frame':
        latest = message.frame;
        lastMessage = performance.now();
        frameMessages++;
        if (message.pcm) {
          latestPcm = message.pcm;
          lastPcm = lastMessage;
          pcmMessages++;
        }
        break;
      case 'track':
        hud.setTrack(message.track);
        break;
      case 'look':
        look = message;
        applyLook();
        break;
      case 'visuals':
        visuals = message.settings;
        sampleRate = message.sampleRate;
        applyVisuals();
        break;
      case 'dot':
        hud.lightDot(message.index);
        break;
      case 'cue':
      case 'show':
        player.receive(message);
        break;
      case 'measure':
        if (stage) void measure(stage, message.request, message.ms);
        break;
    }
  };

  // Listen before the (slow) GPU start so the channel is never missed, then tell the shell.
  onLinkPort((linkPort) => {
    port?.close();
    port = linkPort;
    linkPort.onmessage = (event: MessageEvent<LinkMessage>) => onMessage(event.data);
  });
  const keys = new ShowKeys((key, shift) => reply({ type: 'key', key, shift }));
  window.addEventListener('keydown', (event) => keys.handle(event));
  platform.outputReady();

  const view = await StageView.create(stageEl, { maxPixelRatio: 2, sampleRate: () => sampleRate });
  stage = view;
  view.setPalette(paletteById('acid'));
  view.onPresetFailure = (failure) => reply({ type: 'visual-failed', id: failure.id });
  applyVisuals();
  applyLook();
  player.start(view);

  view.onFrame = (frame, now) => {
    if (hudGate.due(now)) hud.update(frame);
    if (view.showing) player.frame(view.showing.id, view.wantsPcm, view.transitioning);
  };
  view.start({
    features: (now) => {
      const dt = Math.max(0.001, Math.min(0.1, (now - lastRender) / 1000));
      latest.dt = dt;
      lastRender = now;
      if (performance.now() - lastMessage > STALE_MS) {
        latest.playing = false;
        latest.kick *= Math.exp(STALE_KICK_DECAY * dt);
        const fade = Math.exp(STALE_SPECTRUM_DECAY * dt);
        for (let i = 0; i < latest.spectrum.length; i++) latest.spectrum[i] *= fade;
      }
      return latest;
    },
    // Without fresh samples the engine gets silence, so the picture calms down instead of freezing on a loud moment.
    pcm: () => (performance.now() - lastPcm > STALE_MS ? null : latestPcm),
  });
  void view.prepareAll();

  const setFullscreen = (on: boolean) => void platform.setFullscreen(on);
  platform.onFullscreenChanged((on) => {
    fullscreen = on;
    shell.classList.toggle('is-fullscreen', on);
  });
  fullscreenButton.addEventListener('click', () => setFullscreen(!fullscreen));
  stageEl.addEventListener('dblclick', () => setFullscreen(!fullscreen));
  window.addEventListener('keydown', (event) => {
    if (event.key === 'f' || event.key === 'F' || event.key === 'F11') setFullscreen(!fullscreen);
    else if (event.key === 'Escape') setFullscreen(false);
    else return;
    event.preventDefault();
  });

  let idle = 0;
  const wake = () => {
    shell.classList.add('is-awake');
    shell.classList.remove('is-idle');
    window.clearTimeout(idle);
    idle = window.setTimeout(() => {
      shell.classList.remove('is-awake');
      shell.classList.add('is-idle');
    }, 2000);
  };
  window.addEventListener('mousemove', wake);
  wake();
}
