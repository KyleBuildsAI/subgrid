import { SCENE_KEYS } from './scene-order';
import { SYNC_MAX_MS } from './state';
import { PIP_COUNT } from '../ui/visual-display';
import { installDefs, ledButton, Meter, miniButton, pillButton, pillWell, PlayButton, roundButton, stepLed, windowButtons, type WindowButtons } from '../ui/controls';
import { h } from '../ui/dom';
import { Hud, BeatArrows } from '../ui/hud';
import { icon } from '../ui/icons';
import { SettingsMenu, wireMenus } from '../ui/settings-menu';
import { PALETTES } from '../viz/palette';

/** The two windows share a HUD, the operator also owns the deck. */
export interface OperatorRefs {
  app: HTMLElement;
  arrows: BeatArrows;
  formatInfo: HTMLElement;
  settings: SettingsMenu;
  settingsMenu: HTMLElement;
  showMenu(open: HTMLElement | null): void;
  themeMenu: HTMLElement;
  themeButton: HTMLButtonElement;
  swatches: HTMLButtonElement[];
  syncInput: HTMLInputElement;
  syncOutput: HTMLOutputElement;
  syncReset: HTMLButtonElement;
  /** Visual engine settings next to the colour menu; the VisualsMenu fills visualsPanel. */
  visualsMenu: HTMLElement;
  visualsButton: HTMLButtonElement;
  visualsPanel: HTMLElement;
  outputButton: HTMLButtonElement;
  stageButton: HTMLButtonElement;
  /** Minimise, maximise and close at the right end of the top bar; null where the window has none of its own (browser). */
  windowButtons: WindowButtons | null;
  queueList: HTMLElement;
  queueCount: HTMLElement;
  addButton: HTMLButtonElement;
  folderButton: HTMLButtonElement;
  clearButton: HTMLButtonElement;
  stage: HTMLElement;
  hud: Hud;
  toast: HTMLElement;
  wave: HTMLElement;
  deck: HTMLElement;
  prevButton: HTMLButtonElement;
  cueButton: HTMLButtonElement;
  nextButton: HTMLButtonElement;
  timeNow: HTMLElement;
  timeLeft: HTMLElement;
  bpmValue: HTMLElement;
  halfButton: HTMLButtonElement;
  doubleButton: HTMLButtonElement;
  tapButton: HTMLButtonElement;
  bpmReset: HTMLButtonElement;
  steps: HTMLElement[];
  play: PlayButton;
  nextWell: HTMLButtonElement;
  nextName: HTMLElement;
  nextPips: HTMLElement;
  paceButton: HTMLButtonElement;
  djButton: HTMLButtonElement;
  /** LED toggle on the left of the rail; switch it with setPressed(). */
  autoButton: HTMLButtonElement;
  /** Previous button, well and next button of the visual selector in the middle of the rail; the preset panel is mounted in it. */
  presetGroup: HTMLElement;
  presetPrev: HTMLButtonElement;
  presetWell: HTMLButtonElement;
  presetIndex: HTMLElement;
  presetName: HTMLElement;
  presetNext: HTMLButtonElement;
  /** LED toggle on the right of the rail: AUTO keeps the current visual. */
  lockButton: HTMLButtonElement;
  /** "<fps> FPS / <width>x<height>" plus an optional third part in readoutExtra. */
  readout: HTMLElement;
  readoutFps: HTMLElement;
  readoutSize: HTMLElement;
  readoutExtra: HTMLElement;
  eqSlot: HTMLElement;
  filterSlot: HTMLElement;
  fxSlot: HTMLElement;
  outSlot: HTMLElement;
  meter: Meter;
}

/** Inner width the deck is designed for; narrower windows scale the whole deck down. */
const DECK_DESIGN_WIDTH = 1568;
const DECK_SIDE_PADDING = 16;

function pill(label: string, iconName: Parameters<typeof icon>[0] | null, extra = ''): HTMLButtonElement {
  return h('button', { class: `pill ${extra}`.trim(), type: 'button' }, iconName ? icon(iconName) : null, label);
}

function section(label: string, body: HTMLElement): HTMLElement {
  return h('section', { class: 'section' }, h('div', { class: 'section-label' }, label), body);
}

function sectionBody(extra: string, ...children: Node[]): HTMLElement {
  return h('div', { class: `section-body ${extra}`.trim() }, ...children);
}

/** Top-bar dropdown: a pill that opens a panel. */
function menu(button: HTMLButtonElement, panel: HTMLElement): HTMLElement {
  return h('div', { class: 'menu' }, button, panel);
}

/**
 * Keeps the deck at its design proportions: below the design width the deck is zoomed as a
 * whole and its grid row shrinks with it. Runs on resize only, never per frame.
 */
function fitDeck(app: HTMLElement): void {
  let applied = '';
  new ResizeObserver((entries) => {
    const { width, height } = entries[entries.length - 1].contentRect;
    app.style.setProperty('--deck-height-zoom', Math.max(0.75, (height - 376) / 458).toFixed(4));
    const zoom = Math.min(1, (width - DECK_SIDE_PADDING * 2) / DECK_DESIGN_WIDTH).toFixed(4);
    if (zoom === applied) return;
    applied = zoom;
    app.style.setProperty('--deck-zoom', zoom);
  }).observe(app);
}

/**
 * Builds the main window. With hasWindowButtons it gets the app-drawn minimise, maximise and
 * close buttons at the right end of the top bar; the caller wires them to the shell.
 */
export function buildOperatorDom(root: HTMLElement, isDesktop: boolean, hasWindowButtons = false): OperatorRefs {
  installDefs();
  const arrows = new BeatArrows();
  const formatInfo = h('span', { class: 'pill small', title: 'Current file format' }, 'NO TRACK');

  const swatches = PALETTES.map((p) => h('button', { class: 'swatch', type: 'button', 'data-palette': p.id, style: `--sw:${p.main}` }, h('i'), p.label));
  const syncInput = h('input', { type: 'range', min: -100, max: SYNC_MAX_MS, step: 5, value: 0, 'aria-label': 'Visual sync offset' });
  const syncOutput = h('output', null, '0 ms');
  const syncReset = pillButton('Reset', 'Back to 0 ms');
  const themeButton = h('button', { class: 'pill', type: 'button', 'aria-haspopup': 'true' }, h('span', null, 'COLOR'), icon('caret'));
  const themeMenu = menu(
    themeButton,
    h(
      'div',
      { class: 'menu-panel' },
      h('div', { class: 'menu-title' }, 'COLOR'),
      h('div', { class: 'swatches' }, ...swatches),
      h('div', { class: 'menu-title has-action' }, 'VISUAL SYNC', syncReset),
      h('label', { class: 'range-row' }, 'Delay visuals', syncOutput, syncInput),
      h('p', { class: 'menu-note' }, 'Raise this if hits look early. Bluetooth can add delay beyond what the audio device reports.'),
      h('div', { class: 'menu-title', style: 'margin-top:14px' }, 'KEYS'),
      h('p', { class: 'menu-note' }, 'Left / Right back and next visual · , / . list order · A auto · L lock · P visual list'),
      h('p', { class: 'menu-note' }, '1 to ' + SCENE_KEYS + ' select scenes · [ ] cycle all · P search by name or number'),
      h('p', { class: 'menu-note' }, 'D DJ deck · Space play / pause · Shift + Left / Right seek 5 s · PgUp / PgDn track · F or F11 stage · Esc leave · T tap tempo'),
      h('p', { class: 'menu-note' }, 'Up / Down browse list · Enter choose · ' + (window.subgrid?.isMac ? 'Cmd' : 'Ctrl') + '+O add files · Delete remove track'),
    ),
  );
  const visualsButton = h('button', { class: 'pill', type: 'button', 'aria-haspopup': 'true' }, h('span', null, 'VISUALS'), icon('caret'));
  const visualsPanel = h('div', { class: 'menu-panel' });
  const visualsMenu = menu(visualsButton, visualsPanel);
  const outputButton = pill('Output', 'output');
  outputButton.title = 'Open a clean visuals window for a second screen or OBS window capture';
  const stageButton = pill('Stage', 'stage', 'primary');
  stageButton.title = 'Fullscreen visuals with the title overlay (F)';
  const settings = new SettingsMenu(isDesktop);
  const settingsMenu = menu(settings.button, settings.panel);
  const showMenu = wireMenus([[themeMenu, themeButton], [visualsMenu, visualsButton], [settingsMenu, settings.button]]);
  const windowSet = hasWindowButtons ? windowButtons() : null;

  const topbar = h(
    'header',
    { class: 'topbar' },
    h('div', { class: 'top-left' }, formatInfo),
    arrows.el,
    h('div', { class: 'top-right' }, themeMenu, visualsMenu, outputButton, stageButton, settingsMenu, windowSet?.el),
  );

  const queueList = h('div', { class: 'queue-list', tabindex: 0 });
  const queueCount = h('span');
  const addButton = pill('Add', 'plus');
  const folderButton = pill('Folder', 'folder');
  const clearButton = pill('Clear', null);
  const queue = h(
    'aside',
    { class: 'queue' },
    h('div', { class: 'queue-head' }, h('h2', null, 'QUEUE'), queueCount),
    queueList,
    h('div', { class: 'queue-foot' }, addButton, folderButton, clearButton),
  );

  const hud = new Hud({ chip: true });
  const toast = h('div', { class: 'toast', role: 'status' });
  const stage = h('section', { class: 'stage' }, hud.el, toast);
  const wave = h('section', { class: 'wave', title: 'Click or drag to seek' });

  const nextName = h('span', { class: 'next-name is-dim' }, 'Choosing…');
  const nextPips = h('span', { class: 'next-pips', 'aria-hidden': 'true' }, ...Array.from({ length: PIP_COUNT }, () => h('i')));
  const nextWell = pillWell('button', 'next-well', h('b', { class: 'next-caption' }, 'NEXT'), nextName, nextPips);
  nextWell.title = 'Change now (Right arrow)';
  const notch = h('div', { class: 'notch' }, nextWell);

  const autoButton = ledButton('AUTO', { title: 'Change visuals with the music (A)' });
  const paceButton = pillButton('FLOW', 'Change pace');
  const djButton = ledButton('DJ DECK', { title: 'Switch the DJ deck on or off (D)' });
  const presetPrev = miniButton('chevLeft', 'Back to the previous visual (Left arrow)');
  const presetNext = miniButton('chevRight', 'Next visual (Right arrow)');
  const presetIndex = h('b', { class: 'preset-index' });
  const presetName = h('span', { class: 'preset-name' });
  const presetWell = pillWell('button', 'preset-well', presetIndex, presetName);
  presetWell.title = 'Visual list (P)';
  const presetGroup = h('div', { class: 'preset' }, presetPrev, presetWell, presetNext);
  const lockButton = ledButton('LOCK', { title: 'Keep this visual during AUTO (L)' });
  const readoutFps = h('b', { class: 'readout-fps' }, '0');
  const readoutSize = h('b', { class: 'readout-size' });
  const readoutExtra = h('span', { class: 'readout-extra' });
  const readout = h('div', { class: 'readout', title: 'Presented frames per second and visual canvas size' }, readoutFps, ' FPS', h('i', null, '/'), readoutSize, readoutExtra);
  const rail = h('div', { class: 'rail' }, h('div', { class: 'rail-left' }, autoButton, paceButton, djButton), presetGroup, h('div', { class: 'rail-right' }, lockButton, readout));

  // Sections.
  const prevButton = roundButton('prev', 'Previous / restart (PgUp)');
  const cueButton = roundButton('cue', 'Cue: set while paused, jump back while playing');
  const nextButton = roundButton('next', 'Next track (PgDn)');
  const timeNow = h('div', { class: 'now' }, '00:00.0');
  const timeLeft = h('div', { class: 'left' }, '-0:00');
  const transport = h('div', { class: 'transport' }, h('div', { class: 'transport-row' }, prevButton, cueButton, nextButton), h('div', { class: 'time' }, timeNow, timeLeft));

  const bpmValue = h('div', { class: 'bpm-value' }, '---');
  const halfButton = pillButton('½', 'Halve BPM');
  const doubleButton = pillButton('×2', 'Double BPM');
  const tapButton = pillButton('TAP', 'Tap along with the beat, first tap on the 1: four taps set the tempo (T)');
  const bpmReset = pillButton('RESET', 'Back to the BPM SUBGRID measured');
  const steps = Array.from({ length: 8 }, (_, i) => stepLed(String((i % 4) + 1), i % 4 === 0));
  const beat = h('div', { class: 'beat' }, h('div', { class: 'bpm' }, bpmValue, h('div', { class: 'bpm-tools' }, halfButton, doubleButton, tapButton, bpmReset)), h('div', { class: 'steps' }, ...steps));

  const play = new PlayButton('Play / pause (Space)');
  const eqSlot = sectionBody('');
  const filterSlot = sectionBody('');
  const fxSlot = sectionBody('top');
  const meter = new Meter();
  const outSlot = h('div', { class: 'out' }, meter.el);

  const sections = h(
    'div',
    { class: 'sections' },
    section('DECK', sectionBody('', transport)),
    section('BEAT', sectionBody('', beat)),
    h('section', { class: 'section bare' }, sectionBody('', play.el)),
    section('EQ', eqSlot),
    section('FLTR', filterSlot),
    section('FX', fxSlot),
    section('OUT', sectionBody('', outSlot)),
  );
  const deck = h('footer', { class: 'deck' }, notch, rail, sections);

  const app = h('div', { class: `app${isDesktop ? ' is-desktop' : ''}` }, topbar, queue, stage, wave, deck);
  root.replaceChildren(app);
  fitDeck(app);

  return {
    app,
    arrows,
    formatInfo,
    settings,
    settingsMenu,
    showMenu,
    themeMenu,
    themeButton,
    swatches,
    syncInput,
    syncOutput,
    syncReset,
    visualsMenu,
    visualsButton,
    visualsPanel,
    outputButton,
    stageButton,
    windowButtons: windowSet,
    queueList,
    queueCount,
    addButton,
    folderButton,
    clearButton,
    stage,
    hud,
    toast,
    wave,
    deck,
    prevButton,
    cueButton,
    nextButton,
    timeNow,
    timeLeft,
    bpmValue,
    halfButton,
    doubleButton,
    tapButton,
    bpmReset,
    steps,
    play,
    nextWell,
    nextName,
    nextPips,
    paceButton,
    djButton,
    autoButton,
    presetGroup,
    presetPrev,
    presetWell,
    presetIndex,
    presetName,
    presetNext,
    lockButton,
    readout,
    readoutFps,
    readoutSize,
    readoutExtra,
    eqSlot,
    filterSlot,
    fxSlot,
    outSlot,
    meter,
  };
}
