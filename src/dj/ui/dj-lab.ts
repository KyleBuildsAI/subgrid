import '@fontsource-variable/tektur/wdth.css';
import '@fontsource/barlow-semi-condensed/400.css';
import '@fontsource/barlow-semi-condensed/500.css';
import '@fontsource/barlow-semi-condensed/600.css';
import '@fontsource/barlow-semi-condensed/700.css';
import '@fontsource/barlow/300.css';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '../../styles/app.css';
import '../../styles/controls.css';
import '../../styles/dj.css';
import { pillButton, setPressed } from '../../ui/controls';
import { h } from '../../ui/dom';
import { RateGate } from '../../ui/frame-pacing';
import { SettingsMenu, wireMenus } from '../../ui/settings-menu';
import { PALETTES, paletteById } from '../../viz/palette';
import { DECK_IDS, type DeckId } from '../dj-types';
import { DjConsole } from './dj-console';
import { DjWaves } from './dj-waves';
import { LabAssistant, LabEngine, labTrack } from './lab-engine';

/** Silent, outside the app build. Query parameters: state, theme and bare=1. */
const EXAMPLES = ['empty', 'playing', 'scratch', 'waiting', 'mixing', 'loading', 'end-lit', 'end-dark', 'phones', 'settings'] as const;
type Example = (typeof EXAMPLES)[number];

const tracks = { a: labTrack('a'), b: labTrack('b') };
const devices = [{ id: 'booth', label: 'Lab headphones' }, { id: 'monitor', label: 'Lab monitor' }];
const params = new URLSearchParams(location.search);
const engine = new LabEngine();
const waves = new DjWaves(engine);
const status = h('output', { role: 'status' }, 'Silent lab');
// DjConsole builds the assistant synchronously with its crossfader.
let assistant!: LabAssistant;
let moveCrossfader: (value: number) => void;
const deck = new DjConsole(engine, {
  onLoadRequest: load,
  onDropTrack(id) {
    load(id);
    status.textContent = 'Drop received. Using synthetic peaks.';
  },
  async onPhonesDevice(id) {
    try {
      await engine.mixer.setPhonesDevice(id);
      deck.setPhones(devices, id);
    } catch (error) {
      status.textContent = 'Could not select the output. ' + String(error);
    }
  },
  onHotCuesChanged(id) {
    status.textContent = 'Deck ' + id.toUpperCase() + ' hot cues updated';
  },
  notify(message, isError) {
    status.textContent = (isError ? 'Error: ' : '') + message;
  },
}, (move) => {
  moveCrossfader = move;
  assistant = new LabAssistant(engine, move);
  return assistant;
});
engine.onError = (message) => { status.textContent = 'Error: ' + message; };
deck.setPhones(devices, null);
const settings = new SettingsMenu(false);
settings.bind({ rateSongs: false, artistNames: true, infoOnStage: true, infoInOutput: false }, (name, on) => {
  status.textContent = name + (on ? ' on' : ' off');
});
settings.setExtra(deck.settingsPanel);
const menu = h('div', { class: 'menu lab-menu' }, settings.button, settings.panel);
const showMenu = wireMenus([[menu, settings.button]]);
const frame = h('main', { class: 'lab-frame' }, waves.el, deck.el, menu);
const stage = h('div', { class: 'lab-stage' }, frame);
const examples = EXAMPLES.map((name) => {
  const button = pillButton(name, 'Show ' + name + ' decks');
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    example(name);
  });
  return button;
});
const palettes = PALETTES.map((palette) => {
  const button = pillButton(palette.label, 'Use ' + palette.label + ' palette');
  button.addEventListener('click', () => setTheme(palette.id));
  return button;
});
const controls = h('nav', { class: 'lab-controls' }, h('div', null, ...examples), h('div', null, ...palettes), status);
controls.hidden = params.get('bare') === '1';
document.getElementById('root')!.append(stage, controls);

function load(id: DeckId): void {
  const info = tracks[id];
  deck.setLoading(id, null);
  engine.decks[id].load(info.analysis, info.grid);
  deck.setTrack(id, info);
  waves.setTrack(id, info);
  status.textContent = info.title + ' loaded';
}

function setTheme(id: string): void {
  const palette = paletteById(id);
  document.documentElement.dataset.theme = palette.id;
  palettes.forEach((button, index) => setPressed(button, PALETTES[index] === palette));
  waves.markDirty();
}

// Let the operator grab either wheel at once, even during the staged slip scratch.
let releaseAt = 0;
function releaseScratch(): void {
  if (!releaseAt) return;
  engine.decks.a.scratchEnd();
  releaseAt = 0;
}

function example(name: Example): void {
  releaseScratch();
  assistant.release();
  moveCrossfader(0);
  showMenu(name === 'settings' ? menu : null);
  const phones = name === 'phones' || name === 'settings' ? devices[0].id : null;
  deck.setPhones(devices, phones);
  engine.mixer.setPhonesDevice(phones).catch((error) => { status.textContent = String(error); });
  examples.forEach((button, index) => setPressed(button, EXAMPLES[index] === name));
  for (const id of DECK_IDS) {
    // Place both records immediately. Subsequent gestures still have the normal report delay.
    const player = engine.players[id];
    deck.setLoading(id, null);
    if (name === 'empty') {
      player.unload();
      deck.setTrack(id, null);
      waves.setTrack(id, null);
      continue;
    }
    const info = tracks[id];
    player.load(info.analysis, info.grid);
    deck.setTrack(id, info);
    waves.setTrack(id, info);
    const grid = info.grid;
    const time = (beats: number) => grid.offset + beats * 60 / grid.bpm;
    player.setTempo(128 / grid.bpm - 1);
    deck.applySettings({ decks: { [id]: { keyLock: true, quantize: true } } });
    // Two source tempi, the same downbeat and phase in real time.
    if (id === 'a') {
      player.setMaster();
      player.seek(time(143));
      player.cueDown();
      player.setHotCues([time(16), time(64), null, time(140)]);
      player.seek(time(145.18));
    } else {
      player.setSync(true);
      player.seek(time(88));
      player.loopBeats(4);
      player.setHotCues([time(32), null, time(86), time(94)]);
      player.seek(time(89.18));
    }
    if (id === 'a' || (name !== 'waiting' && name !== 'mixing')) player.play();
  }
  if (name === 'waiting' || name === 'mixing') {
    const failure = assistant.press();
    if (failure) throw new Error(failure);
    if (name === 'mixing') assistant.stageMiddle();
  }
  if (name === 'loading') deck.setLoading('b', 'Late Arrival');
  if (name === 'end-lit' || name === 'end-dark') {
    // Reset both lights outside the warning interval before showing either half of a blink.
    draw(engine.timeMs);
    engine.players.a.seek(tracks.a.analysis.duration - 15);
    draw(engine.timeMs - (name === 'end-dark' ? 650 : 0));
  }
  if (name === 'scratch') {
    engine.decks.a.setSlip(true);
    engine.decks.a.scratchStart();
    engine.decks.a.scratchBy(-0.36);
    releaseAt = performance.now() + 1500;
  }
  status.textContent = 'Silent lab';
}

function fit(): void {
  frame.style.zoom = String(Math.min(1, window.innerWidth / 1600));
}

function draw(nowMs: number): void {
  deck.update(nowMs);
  waves.update(nowMs);
}

const screenRate = new RateGate(60);

function animate(nowMs: number): void {
  // The shot script takes over the clock for repeatable captures and timed frames.
  if (document.documentElement.hasAttribute('data-capture')) return;
  if (screenRate.due(nowMs)) {
    engine.update();
    if (nowMs >= releaseAt) releaseScratch();
    draw(nowMs);
  }
  requestAnimationFrame(animate);
}

window.addEventListener('resize', fit);
window.addEventListener('keydown', releaseScratch, true);
window.addEventListener('pointerdown', releaseScratch, true);
window.addEventListener('blur', releaseScratch);
fit();
engine.update();
setTheme(params.get('theme') ?? 'acid');
example(EXAMPLES.find((name) => name === params.get('state')) ?? 'playing');
Object.assign(window, { __djLab: { engine, waves, deck, assistant, example, setTheme, stage, frame, draw } });
requestAnimationFrame(animate);
