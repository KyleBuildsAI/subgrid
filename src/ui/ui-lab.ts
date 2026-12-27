import '@fontsource-variable/tektur/wdth.css';
import '@fontsource/barlow-semi-condensed/400.css';
import '@fontsource/barlow-semi-condensed/500.css';
import '@fontsource/barlow-semi-condensed/600.css';
import '@fontsource/barlow-semi-condensed/700.css';
import '@fontsource/barlow/300.css';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '../styles/app.css';
import '../styles/controls.css';
import { version } from '../../package.json';
import { buildOperatorDom, type OperatorRefs } from '../app/operator-dom';
import { DEFAULT_VISUAL_SETTINGS, type MilkLibraryStatus, type MilkPresetFailure, type VisualSettings } from '../milk/milk-types';
import { DEFAULT_SHOW_SETTINGS, type ShowSettings, type VisualEntry } from '../app/visual';
import { NATIVE_SCENES } from '../viz/scene-info';
import { ShowKeys, keepsArrow } from '../app/visual-keys';
import { EXAMPLES, generateEntries, generateFailures } from './ui-lab-data';
import { VisualDisplay } from './visual-display';
import { createFrame } from '../viz/frame';
import { PALETTES } from '../viz/palette';
import { installDefs, ledButton, miniButton, pillButton, pillWell, PlayButton, roundButton, setPressed, windowButtons, type WindowButtons } from './controls';
import { h, type Child } from './dom';
import { Hud, wireOutputBar } from './hud';
import { icon } from './icons';
import { Knob } from './knob';
import { PresetPanel } from './preset-panel';
import { QueueView, type QueueRow } from './queue';
import { VisualsMenu } from './visuals-menu';

/**
 * Development page for the visual controls with generated data and no audio or visual engine.
 * Run node scripts/ui-shots.mjs for every named state. It is outside the production build.
 *
 * state=scene|preset|off|locked|long|warming|empty|list|failed|menu-flow|menu-calm|menu-wild|stage|ratings|settings.
 * Query: view=window (the whole operator window, default), view=specimen (every button-like
 * control in every state beside the knobs, in sheets of one window each) or view=output (the
 * output window, info=1 shows its overlays); theme=acid|ice|magma|uv; entries=<count>; bare=1 hides the lab's own box;
 * anim=1 runs a moving canvas behind the interface, like the visuals do.
 */

const LAB_FOLDER = 'C:\\Users\\Operator\\AppData\\Roaming\\WACUP\\Plugins\\Milkdrop2\\presets';
const STATUS_STEP_MS = 100;
const STATUS_STEP_PRESETS = 137;
const WINDOW_EXAMPLES = [...EXAMPLES, 'ratings', 'settings'] as const;
type Example = (typeof WINDOW_EXAMPLES)[number];

interface LabHandle {
  examples: readonly Example[];
  example?: (name: Example) => void;
  refs: OperatorRefs | null;
  panel: PresetPanel | null;
  menu: VisualsMenu | null;
  windowButtons: WindowButtons | null;
  entries: VisualEntry[];
  failures: MilkPresetFailure[];
  /** Ids handed to onPick, oldest first. */
  picks: string[];
  /** Times the panel reported closing itself. */
  closes: number;
  /** Settings objects handed to onChange, oldest first. */
  changes: VisualSettings[];
  folderRequests: string[];
  /** Keys that reached the window, as an app-level shortcut listener would see them. */
  keysReached: string[];
  /** The subset the app's listener would act on (it ignores text fields and sliders itself). */
  keysActed: string[];
  setTheme(id: string): void;
  setFx(reverb: boolean, delay: boolean): void;
  startConversion(): void;
  finishConversion(): void;
}

declare global {
  interface Window {
    __lab?: LabHandle;
  }
}

/** A canvas that changes on every animation frame, standing in for the visuals behind the interface. */
function runBackdrop(stage: HTMLElement): void {
  const canvas = h('canvas', { class: 'viz-canvas', width: 480, height: 270 });
  stage.prepend(canvas);
  const context = canvas.getContext('2d');
  if (!context) return;
  const draw = (now: number): void => {
    const t = now / 1000;
    context.fillStyle = '#030402';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < 24; i++) {
      const x = ((i / 24 + t * 0.11) % 1) * canvas.width;
      const height = (0.25 + 0.2 * Math.sin(t * 2 + i)) * canvas.height;
      context.fillStyle = `rgba(157, 255, 30, ${0.1 + 0.05 * Math.sin(t * 3 + i * 0.7)})`;
      context.fillRect(x, (canvas.height - height) / 2, 9, height);
    }
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

function labKnobs(refs: OperatorRefs): void {
  const number = (value: number): string => String(Math.round(value * 100));
  const decibel = (value: number): string => {
    const db = Math.round((value - 0.5) * 24);
    return db === 0 ? '0' : db > 0 ? `+${db}` : `−${-db}`;
  };
  const eq = (label: string, value: number): HTMLElement =>
    new Knob({ label, unit: 'dB', value, defaultValue: 0.5, size: 'md', bipolar: true, isCentre: (v) => Math.abs(v - 0.5) < 0.01, format: decibel, onInput: () => undefined }).el;
  refs.eqSlot.append(eq('LOW', 0.5), eq('MID', 0.68), eq('HIGH', 0.3));
  refs.filterSlot.append(
    new Knob({ label: 'FILTER', value: 0, defaultValue: 0, min: -1, max: 1, size: 'lg', bipolar: true, isCentre: (v) => Math.abs(v) < 0.02, centreIsOff: true, format: (v) => (Math.abs(v) < 0.02 ? 'OFF' : `${v < 0 ? 'LP' : 'HP'} ${number(Math.abs(v))}`), onInput: () => undefined }).el,
  );
  const send = (label: string, value: number, onInput: (value: number) => void): HTMLElement => new Knob({ label, unit: '%', value, defaultValue: 0, size: 'md', format: number, onInput }).el;
  const division = pillWell('button', 'division', h('span', null, '1/8 T'), icon('caret'));
  refs.fxSlot.append(
    send('RVRB', 0.35, (v) => window.__lab?.setFx(v > 0.02, true)),
    h('div', { class: 'fx-col' }, send('DLY', 0, () => undefined), division),
  );
  refs.outSlot.prepend(new Knob({ label: 'VOLUME', unit: '%', value: 0.85, defaultValue: 0.85, size: 'lg', dots: true, format: number, onInput: () => undefined }).el);
  refs.meter.setLevel(0.62);
}

function labQueue(refs: OperatorRefs) {
  const rows: QueueRow[] = [
    { id: 1, title: 'Lab track one', artist: 'Interface Lab', duration: 252, bpm: 174, error: null },
    { id: 2, title: 'Lab track two', artist: 'Interface Lab', duration: 318, bpm: 140, error: null },
    { id: 3, title: 'Lab track three', artist: 'Interface Lab', duration: 207, bpm: 128, error: null },
  ];
  const ratings = [
    { stars: 4, note: '0:42 Bring in the drums' },
    { stars: 5, note: 'Long outro for a blend' },
    { stars: 0, note: '' },
  ];
  const view = new QueueView(refs.queueList, refs.queueCount, {
    onPlay: () => undefined, onSelect: () => undefined, onRemove: () => undefined,
    position: () => 42.7,
    onRate: (id, changes) => {
      const rating = ratings[id - 1];
      Object.assign(rating, changes);
      view.updateRating(id, rating);
    },
  });
  const state = { rateSongs: false, artistNames: true, infoOnStage: true, infoInOutput: false };
  const render = () => {
    refs.app.classList.toggle('stage-info', state.infoOnStage);
    view.render(rows.map((row, index) => ({
      ...row, artist: state.artistNames ? row.artist : '', rating: state.rateSongs ? ratings[index] : undefined,
    })), 1, 2);
    refs.hud.setTrack({ number: 1, title: rows[0].title, artist: state.artistNames ? rows[0].artist : '', bpm: 174 });
  };
  let output: Window | null = null;
  const sendInfo = () => output?.postMessage({ infoInOutput: state.infoInOutput }, location.origin);
  window.addEventListener('message', (event) => {
    if (event.source === output && event.origin === location.origin && event.data === 'lab-output-ready') sendInfo();
  });
  refs.outputButton.addEventListener('click', () => {
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'output');
    url.searchParams.set('info', state.infoInOutput ? '1' : '0');
    output = window.open(url, 'lab-output');
    refs.outputButton.classList.toggle('is-on', !!output);
    if (!output) {
      refs.toast.textContent = 'Allow pop-ups to open the output preview.';
      refs.toast.classList.add('is-visible');
    }
  });
  refs.settings.setVersion(version);
  refs.settings.bind(state, (name, on) => {
    state[name] = on;
    if (name === 'infoInOutput') sendInfo();
    render();
  });
  return (edit: boolean) => {
    state.rateSongs = edit;
    state.artistNames = true;
    refs.settings.set(state);
    render();
    if (edit) refs.queueList.querySelector<HTMLButtonElement>('.track.is-active .rating-pencil')?.click();
  };
}

/** The whole operator window as the app builds it, with the new parts mounted the way the app is meant to mount them. */
function buildWindowView(root: HTMLElement, lab: LabHandle, entries: VisualEntry[], failures: MilkPresetFailure[]): void {
  const refs = buildOperatorDom(root, true, true);
  lab.refs = refs;
  labKnobs(refs);
  const showQueue = labQueue(refs);
  refs.formatInfo.textContent = 'FLAC · 24-BIT · 96 KHZ';
  refs.hud.update({ ...createFrame(), playing: true, hasGrid: true, bpm: 174, bar: 41 });
  refs.timeNow.textContent = '00:42.7';
  refs.timeLeft.textContent = '-3:29';
  refs.bpmValue.replaceChildren('174.0', h('small', null, 'BPM'));
  refs.steps.forEach((step, i) => step.classList.toggle(i === 5 ? 'is-now' : 'is-past', i <= 5));
  refs.play.setPlaying(true);
  refs.readoutFps.textContent = '240';
  refs.readoutSize.textContent = '3840×2160';
  const display = new VisualDisplay(refs);

  // Window buttons: the builder places them at the right end of the top bar. The lab has no window to
  // maximise, so the button only switches its own symbol.
  const buttons = refs.windowButtons;
  if (buttons) {
    lab.windowButtons = buttons;
    let isMaximised = false;
    buttons.maximise.addEventListener('click', () => {
      isMaximised = !isMaximised;
      buttons.setMaximised(isMaximised);
    });
  }

  for (const swatch of refs.swatches) swatch.addEventListener('click', () => lab.setTheme(swatch.dataset.palette ?? 'acid'));
  const toggleStage = () => refs.app.classList.toggle('is-stage');
  refs.stageButton.addEventListener('click', toggleStage);
  refs.stage.addEventListener('dblclick', toggleStage);
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.target instanceof HTMLInputElement) return;
    if (event.key === 'Escape') refs.app.classList.remove('is-stage');
    else if (event.key.toLowerCase() === 'f') toggleStage();
  });
  refs.syncInput.addEventListener('input', () => {
    refs.syncOutput.textContent = `${refs.syncInput.value} ms`;
  });
  refs.syncReset.addEventListener('click', () => {
    refs.syncInput.value = '0';
    refs.syncOutput.textContent = '0 ms';
  });

  // VISUALS menu.
  const menu = new VisualsMenu(refs.visualsPanel, {
    isDesktop: true,
    onShowChange: (changes) => controls.setSettings(changes),
    onChange: (settings) => {
      lab.changes.push(settings);
    },
    onChooseFolder: () => {
      lab.folderRequests.push('choose');
    },
    onResetFolder: () => {
      lab.folderRequests.push('reset');
    },
  });
  menu.set(DEFAULT_VISUAL_SETTINGS);
  lab.menu = menu;

  const failed = new Set(failures.map((failure) => failure.id));
  let current = 0;
  let next = 0;
  let progress = 0;
  const panel = new PresetPanel({
    onPick: (id) => select(entries.findIndex((entry) => entry.id === id)),
    onClose: () => {
      lab.closes++;
      refs.presetWell.classList.remove('is-open');
    },
  });
  lab.panel = panel;
  refs.presetGroup.append(panel.el);
  panel.setEntries(entries);
  panel.setFailures(failures);
  refs.presetWell.addEventListener('click', () => {
    if (panel.isOpen) panel.close();
    else panel.open();
    refs.presetWell.classList.toggle('is-open', panel.isOpen);
  });

  function announce(index: number, ready: boolean): void {
    next = index;
    const entry = entries[index];
    display.upcoming(entry ? { id: entry.id, name: entry.name, ready } : null);
  }

  function select(index: number): void {
    const entry = entries[index];
    if (!entry || failed.has(entry.id)) return;
    current = index;
    lab.picks.push(entry.id);
    display.current(entry.id, entry.name, index + 1, entries.length);
    if (refs.app.classList.contains('is-stage')) refs.hud.showName(entry.name);
    panel.setCurrent(entry.id);
    refs.readoutExtra.replaceChildren();
    if (entry.family !== 'scene') refs.readoutExtra.append(h('i', null, '/'), 'MESH ', h('b', null, '96×54'));
    announce(neighbour(1), true);
  }

  function neighbour(direction: number): number {
    for (let step = 1; step < entries.length; step++) {
      const index = (current + direction * step + entries.length) % entries.length;
      if (!failed.has(entries[index].id)) return index;
    }
    return -1;
  }

  const controls = {
    settings: { ...DEFAULT_SHOW_SETTINGS },
    setSettings(changes: Partial<ShowSettings>) {
      Object.assign(this.settings, changes);
      display.settings(this.settings, progress);
      menu.setShow(this.settings);
    },
    next: () => select(next < 0 ? neighbour(1) : next),
    back: () => select(neighbour(-1)),
  };
  display.bind(controls);
  const keys = new ShowKeys((key, shift) => {
    if (shift) return;
    if (key === 'ArrowLeft') controls.back();
    if (key === 'ArrowRight') controls.next();
    if (key === 'a') refs.autoButton.click();
    if (key === 'l') refs.lockButton.click();
  });
  window.addEventListener('keydown', (event) => keys.handle(event, panel.isOpen || !!refs.app.querySelector('.topbar .menu.is-open')));

  const preset = entries.findIndex((entry) => entry.id === 'builtin:neon-mandala');
  const long = entries.findIndex((entry) => entry.name.length > 100);
  lab.example = (name) => {
    panel.close();
    refs.presetWell.classList.remove('is-open');
    showQueue(name === 'ratings');
    refs.showMenu(name === 'settings' ? refs.settingsMenu : name.startsWith('menu-') ? refs.visualsMenu : null);
    refs.app.classList.toggle('is-stage', name === 'stage');
    progress = name === 'scene' ? 0 : name === 'warming' ? 0.875 : 0.375;
    controls.setSettings({
      auto: name !== 'off',
      locked: name === 'locked',
      pace: name === 'menu-calm' ? 'calm' : name === 'menu-wild' ? 'wild' : 'flow',
      mix: name === 'menu-calm' ? 'milkdrop' : name === 'menu-wild' ? 'scenes' : 'all',
    });
    const index = name === 'long' ? long : ['preset', 'locked', 'stage', 'menu-calm'].includes(name) ? preset : 0;
    select(Math.max(0, index));
    if (name === 'scene' || name === 'warming') announce(preset, name === 'scene');
    if (name === 'long') announce(entries.findIndex((entry, i) => i !== long && entry.name.length > 100), true);
    if (name === 'empty') announce(-1, false);
    if (name === 'list' || name === 'failed') {
      panel.open();
      refs.presetWell.classList.add('is-open');
      if (name === 'failed' && failures.length) {
        const input = panel.el.querySelector<HTMLInputElement>('.pp-input');
        const broken = entries.find((entry) => entry.id === failures[0].id);
        if (input && broken) {
          input.value = broken.name;
          input.dispatchEvent(new Event('input'));
        }
      }
    }
  };
}

type ForcedState = 'hover' | 'active' | 'focus-visible' | 'focus-within';

const FORCED_STATE = /:(hover|active|focus-visible|focus-within)(?![\w-])/;
const FORCED_STATES = new RegExp(FORCED_STATE.source, 'g');
/** A state of a pseudo-element (a scrollbar thumb under the pointer) has no element to carry the attribute. */
const STATE_OF_PSEUDO_ELEMENT = new RegExp(`::[\\w-]+${FORCED_STATE.source}`);

/**
 * Lets the lab show a state without a pointer or the keyboard: every rule of the loaded
 * stylesheets that depends on :hover, :active, :focus-visible or :focus-within gets a twin right
 * after it that answers to data-force="hover active ..." on the same element. The twins are made
 * from the real rules when the lab starts, so a forced state cannot differ from the real one, and
 * the app's stylesheets carry nothing for the lab.
 */
function installForcedStates(): void {
  const twin = (parent: CSSStyleSheet | CSSGroupingRule): void => {
    for (let i = parent.cssRules.length - 1; i >= 0; i--) {
      const rule = parent.cssRules[i];
      if (rule instanceof CSSStyleRule) {
        if (FORCED_STATE.test(rule.selectorText) && !STATE_OF_PSEUDO_ELEMENT.test(rule.selectorText)) parent.insertRule(`${rule.selectorText.replace(FORCED_STATES, '[data-force~="$1"]')} { ${rule.style.cssText} }`, i + 1);
      } else if (rule instanceof CSSGroupingRule) {
        twin(rule);
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) twin(sheet);
}

/** Shows an element in the given states for as long as the page lives. */
function force<T extends HTMLElement>(el: T, ...states: ForcedState[]): T {
  el.dataset.force = states.join(' ');
  return el;
}

/** What a specimen row lies on: the top bar's metal, a deck section, a menu panel or the stage. */
type Ground = 'bar' | 'section' | 'panel' | 'stage';

interface SpecCell {
  items: Node[];
  /** Columns the cell takes; 1 when left out. */
  span?: number;
}

const SPEC_COLUMNS = ['Rest', 'Hover', 'Pressed', 'Lit', 'Lit + hover', 'Disabled', 'Keyboard focus'];

function cell(...items: Node[]): SpecCell {
  return { items };
}

function wide(span: number, ...items: Node[]): SpecCell {
  return { items, span };
}

/** A small knob at the head of every row: the part each family is judged against. */
function referenceKnob(value: number): HTMLElement {
  return new Knob({ label: 'REF', value, defaultValue: 0, size: 'sm', format: (v) => String(Math.round(v * 100)), onInput: () => undefined }).el;
}

function specRow(id: string, name: string, where: string, ground: Ground, cells: (SpecCell | null)[]): HTMLElement {
  const row = h('div', { class: `spec-row on-${ground}`, 'data-family': id }, h('div', { class: 'spec-name' }, h('b', null, name), h('span', null, where)), h('div', { class: 'spec-ref' }, referenceKnob(0.35)));
  for (const entry of cells) {
    const el = h('div', { class: 'spec-cell' }, ...(entry?.items ?? []));
    if (!entry) el.classList.add('is-empty');
    if (entry?.span) el.style.gridColumn = `span ${entry.span}`;
    row.append(el);
  }
  return row;
}

/** The parts every button has to match, on a panel like the deck's: knobs, a transport button and play. */
function referenceColumn(): HTMLElement {
  const number = (value: number): string => String(Math.round(value * 100));
  const small = new Knob({ label: 'SEND', unit: '%', value: 0.35, defaultValue: 0, size: 'sm', format: number, onInput: () => undefined });
  const medium = new Knob({ label: 'MID', unit: 'dB', value: 0.68, defaultValue: 0.5, size: 'md', bipolar: true, isCentre: (v) => Math.abs(v - 0.5) < 0.01, format: (v) => `+${Math.round((v - 0.5) * 24)}`, onInput: () => undefined });
  const hovered = new Knob({ label: 'HOVER', value: 0, defaultValue: 0, size: 'sm', format: number, onInput: () => undefined });
  force(hovered.el, 'hover');
  const cue = roundButton('cue', 'Cue');
  cue.classList.add('is-on');
  const play = new PlayButton('Play');
  const playing = new PlayButton('Pause');
  playing.setPlaying(true);
  playing.setKick(0.2);
  return h(
    'aside',
    { class: 'spec-reference' },
    h('div', { class: 'spec-reference-title' }, 'REFERENCE'),
    medium.el,
    h('div', { class: 'spec-reference-pair' }, small.el, hovered.el),
    h('div', { class: 'spec-reference-pair' }, roundButton('prev', 'Previous'), cue),
    play.el,
    playing.el,
  );
}

function specSheet(title: string, rows: HTMLElement[]): HTMLElement {
  const head = h('div', { class: 'spec-head' }, h('div', { class: 'spec-title' }, title), h('div'), ...SPEC_COLUMNS.map((column) => h('div', null, column)));
  return h('section', { class: 'spec-sheet' }, referenceColumn(), h('div', { class: 'spec-rows' }, head, ...rows));
}

/**
 * Every button-like control of both windows in every state, each row headed by a small knob and
 * each sheet by the reference parts. A sheet is one window high (1600 x 912), so it is captured
 * as the app is. States that need a pointer or the keyboard are forced with data-force.
 */
function buildSpecimenView(root: HTMLElement, lab: LabHandle): void {
  installDefs();
  installForcedStates();
  type Icon = Parameters<typeof icon>[0];
  const lit = <T extends HTMLElement>(button: T): T => {
    setPressed(button, true);
    return button;
  };
  const off = <T extends HTMLElement>(button: T): T => {
    button.classList.add('is-disabled');
    return button;
  };

  // Raised pills.
  const pill = (label: string, iconName: Icon | null, extra = ''): HTMLButtonElement => h('button', { class: `pill ${extra}`.trim(), type: 'button' }, iconName ? icon(iconName) : null, label);
  const output = (): HTMLButtonElement => pill('Output', 'output');
  const stage = (): HTMLButtonElement => pill('Stage', 'stage', 'primary');
  const disabledPill = output();
  disabledPill.disabled = true;
  // The output bar's pills stand in the bar's own elements, so the rules that depend on the bar apply to them.
  const inOutputBar = (button: HTMLButtonElement): HTMLElement => h('div', { class: 'output is-awake spec-output' }, h('div', { class: 'output-bar' }, h('div', { class: 'actions' }, button)));
  const fullscreen = (...states: ForcedState[]): HTMLElement => inOutputBar(force(h('button', { class: 'pill small', type: 'button' }, icon('stage'), 'Fullscreen'), ...states));
  const closeOutput = (...states: ForcedState[]): HTMLElement => inOutputBar(force(h('button', { class: 'pill small', type: 'button', title: 'Close output window' }, icon('close')), ...states));
  const tap = (label = 'TAP'): HTMLButtonElement => pillButton(label, label);
  const chip = (label: string, count: string, extra = ''): HTMLButtonElement => h('button', { class: `pill-btn pp-chip ${extra}`.trim(), type: 'button', 'aria-pressed': 'false' }, label, h('b', null, count));

  // Round caps.
  const round = (): HTMLButtonElement => roundButton('next', 'Next');
  const roundLit = (): HTMLButtonElement => {
    const button = roundButton('cue', 'Cue');
    button.classList.add('is-on');
    return button;
  };
  const mini = (name: Icon = 'chevRight'): HTMLButtonElement => miniButton(name, 'Step');
  const windowSet = (maximised: boolean, ...states: ForcedState[]): HTMLElement => {
    const set = windowButtons();
    set.setMaximised(maximised);
    if (states.length) for (const button of [set.minimise, set.maximise, set.close]) force(button, ...states);
    lab.windowButtons ??= set;
    return set.el;
  };
  const led = (label = 'AUTO'): HTMLButtonElement => ledButton(label);

  // Wells.
  const dropdown = (label: string, isOpen = false): { menu: HTMLElement; button: HTMLButtonElement } => {
    const button = h('button', { class: 'pill', type: 'button', 'aria-haspopup': 'true' }, h('span', null, label), icon('caret'));
    return { menu: h('div', { class: `menu${isOpen ? ' is-open' : ''}` }, button), button };
  };
  const dropdownIn = (isOpen: boolean, ...states: ForcedState[]): HTMLElement => {
    const { menu, button } = dropdown('Visuals', isOpen);
    force(button, ...states);
    return menu;
  };
  const disabledDropdown = dropdown('Visuals');
  disabledDropdown.button.disabled = true;
  const division = (extra = ''): HTMLButtonElement => pillWell('button', `division ${extra}`.trim(), h('span', null, '1/8 T'), icon('caret'));
  const presetWell = (extra = ''): HTMLButtonElement => pillWell('button', `preset-well ${extra}`.trim(), h('b', { class: 'preset-index' }, '412/20000'), h('span', { class: 'preset-name' }, 'Fathom - pulse tunnel ember'));
  const pace = lit(pillButton('FLOW', 'Change pace'));
  const hudChip = h('div', { class: 'hud-chip' }, h('b', null, '174'), ' BPM · BAR ', h('b', null, '042'));

  // Menu parts.
  const swatch = (palette: (typeof PALETTES)[number], isOn: boolean): HTMLButtonElement => h('button', { class: `swatch${isOn ? ' is-on' : ''}`, type: 'button', style: `--sw:${palette.main}` }, h('i'), palette.label);
  const themed = (isOn: boolean): HTMLButtonElement => h('button', { class: `swatch spec-themed${isOn ? ' is-on' : ''}`, type: 'button' }, h('i'), 'COLOR');
  const fader = (...states: ForcedState[]): HTMLElement => h('label', { class: 'range-row' }, 'Delay', h('output', null, '40 ms'), force(h('input', { type: 'range', min: -100, max: 200, step: 5, value: 40 }), ...states));

  // Stage parts.
  const capsule = (side: 'left' | 'right', label: string, iconName: Icon, isOn: boolean): HTMLElement => h('div', { class: `side-pill ${side}${isOn ? ' is-on' : ''}` }, label, icon(iconName));
  const dots = h('div', { class: 'scene-dots' }, ...Array.from({ length: NATIVE_SCENES.length + 1 }, (_, i) => h('i', { class: i === 3 ? 'is-on' : '' })));
  const patch = (...children: Node[]): HTMLElement => h('div', { class: 'spec-stage' }, ...children);

  // Preset panel parts.
  const presetRow = (extra: string, number: string, name: Child[], reason = ''): HTMLElement =>
    h('div', { class: `pp-row ${extra}`.trim() }, h('i', { class: 'pp-led' }), h('span', { class: 'pp-number' }, number), h('span', { class: 'pp-name' }, ...name), h('span', { class: 'pp-reason' }, reason));
  const presetList = h(
    'div',
    { class: 'pp-list spec-list', style: '--pp-row:26px;--pp-reason:17px' },
    presetRow('is-head', '1,500', ['Fractal']),
    presetRow('', '0410', ['Halcyon - lattice bloom']),
    force(presetRow('', '0411', ['Mirelle - glass drift (hover)']), 'hover'),
    presetRow('is-highlight', '0412', ['Fathom - pulse ', h('b', null, 'tunnel'), ' ember (highlight)']),
    presetRow('is-current', '0413', ['Quanta - aurora ribbon (current)']),
    presetRow('is-current is-highlight', '0414', ['Vesper - prism tide (current, highlight)']),
    presetRow('is-failed', '0415', ['Oxide - static circuit (failed)']),
    presetRow('is-failed is-highlight', '0416', ['Cinder - mirror vortex (failed, highlight)'], "This preset could not start."),
  );
  const search = (...states: ForcedState[]): HTMLElement => {
    const field = h('label', { class: 'pp-search spec-search' }, icon('search'), h('input', { class: 'pp-input', type: 'text', placeholder: 'Search visuals', tabindex: -1 }), h('span', { class: 'pp-count' }, '20,000'));
    return force(field, ...states);
  };
  const pathWell = pillWell('div', 'vm-path', h('span', null, 'C:\\Users\\Operator\\AppData\\…\\Milkdrop2\\presets'));

  const raised = specSheet('RAISED CAPS', [
    specRow('pill', 'Pill', 'button.pill · top bar, queue', 'bar', [
      cell(output()),
      cell(force(output(), 'hover')),
      cell(force(output(), 'hover', 'active')),
      cell(pill('Output', 'output', 'is-on')),
      cell(force(pill('Output', 'output', 'is-on'), 'hover')),
      cell(disabledPill),
      cell(force(output(), 'focus-visible')),
    ]),
    specRow('primary', 'Main action', 'button.pill.primary · STAGE: on standby at rest, lit under the pointer', 'bar', [
      cell(stage()),
      cell(force(stage(), 'hover')),
      cell(force(stage(), 'hover', 'active')),
      cell(lit(stage())),
      cell(force(lit(stage()), 'hover')),
      null,
      cell(force(stage(), 'focus-visible')),
    ]),
    specRow('queue', 'Queue buttons', 'button.pill · ADD, FOLDER, CLEAR', 'bar', [
      wide(2, pill('Add', 'plus'), pill('Folder', 'folder'), pill('Clear', null)),
      cell(force(pill('Folder', 'folder'), 'hover', 'active')),
      null,
      null,
      null,
      cell(force(pill('Clear', null), 'focus-visible')),
    ]),
    specRow('small', 'Small pill', 'button.pill.small · output bar, over the picture', 'stage', [cell(fullscreen()), cell(fullscreen('hover')), cell(fullscreen('hover', 'active')), null, null, null, cell(fullscreen('focus-visible'))]),
    specRow('small-icon', 'Small pill, symbol only', 'button.pill.small · close output window', 'stage', [cell(closeOutput()), cell(closeOutput('hover')), cell(closeOutput('hover', 'active')), null, null, null, cell(closeOutput('focus-visible'))]),
    specRow('deck-pill', 'Deck and menu pill', '.pill-btn · ½, ×2, TAP, options', 'section', [
      cell(tap('½'), tap('×2'), tap()),
      cell(force(tap(), 'hover')),
      cell(force(tap(), 'hover', 'active')),
      cell(lit(tap('Smooth'))),
      cell(force(lit(tap('Smooth')), 'hover')),
      cell(off(tap('Reset'))),
      cell(force(tap(), 'focus-visible')),
    ]),
    specRow('chip', 'Visual filter', '.pill-btn.pp-chip · preset panel; last but one: a group without a match, plain and chosen', 'panel', [
      cell(chip('Folder', '12,000')),
      cell(force(chip('Folder', '12,000'), 'hover')),
      cell(force(chip('Folder', '12,000'), 'hover', 'active')),
      cell(lit(chip('All', '20,000'))),
      cell(force(lit(chip('All', '20,000')), 'hover')),
      cell(chip('Tunnels', '0', 'is-none'), lit(chip('All', '0', 'is-none'))),
      cell(force(chip('Folder', '12,000'), 'focus-visible')),
    ]),
    specRow('round', 'Transport button', '.round · previous, cue, next', 'section', [cell(round()), cell(force(round(), 'hover')), cell(force(round(), 'hover', 'active')), cell(roundLit()), cell(force(roundLit(), 'hover')), cell(off(round())), cell(force(round(), 'focus-visible'))]),
    specRow('mini', 'Mini button', '.mini · visual selector', 'bar', [cell(mini('chevLeft'), mini()), cell(force(mini(), 'hover')), cell(force(mini(), 'hover', 'active')), null, null, cell(off(mini())), cell(force(mini(), 'focus-visible'))]),
    specRow('window', 'Window buttons', '.win-btn · close lights red', 'bar', [cell(windowSet(false)), cell(windowSet(false, 'hover')), cell(windowSet(false, 'hover', 'active')), cell(windowSet(true)), null, null, cell(windowSet(false, 'focus-visible'))]),
    specRow('led', 'LED toggle', '.led · AUTO, LOCK', 'bar', [cell(led()), cell(force(led(), 'hover')), cell(force(led(), 'hover', 'active')), cell(lit(led())), cell(force(lit(led()), 'hover')), cell(off(led('LOCK'))), cell(force(led(), 'focus-visible'))]),
  ]);

  const wells = specSheet('WELLS, LENSES AND THE FADER', [
    specRow('dropdown', 'Dropdown', 'button.pill[aria-haspopup] · palette, VISUALS', 'bar', [
      cell(dropdown('Acid').menu),
      cell(dropdownIn(false, 'hover')),
      cell(dropdownIn(false, 'hover', 'active')),
      cell(dropdownIn(true)),
      cell(dropdownIn(true, 'hover')),
      cell(disabledDropdown.menu),
      cell(dropdownIn(false, 'focus-visible')),
    ]),
    specRow('division', 'Deck dropdown', 'button.pill-well · division selector', 'section', [
      cell(division()),
      cell(force(division(), 'hover')),
      cell(force(division(), 'hover', 'active')),
      cell(division('is-open')),
      cell(force(division('is-open'), 'hover')),
      cell(off(division())),
      cell(force(division(), 'focus-visible')),
    ]),
    specRow('display', 'Displays', 'span.pill, pace, .hud-chip', 'bar', [wide(2, h('span', { class: 'pill small' }, 'FLAC · 24-BIT · 96 KHZ')), wide(2, pace), wide(3, patch(hudChip))]),
    specRow('preset-well', 'Visual selector', 'button.preset-well · rest with its mini buttons, open, keyboard focus', 'bar', [
      wide(3, h('div', { class: 'preset spec-preset' }, mini('chevLeft'), presetWell(), mini())),
      wide(2, h('div', { class: 'preset spec-preset' }, presetWell('is-open'))),
      wide(2, h('div', { class: 'preset spec-preset' }, force(presetWell(), 'focus-visible'))),
    ]),
    specRow('preset-well-states', 'Visual selector, states', 'button.preset-well · hover, pressed, open + hover, disabled', 'bar', [
      wide(2, h('div', { class: 'preset spec-preset' }, force(presetWell(), 'hover'))),
      wide(2, h('div', { class: 'preset spec-preset' }, force(presetWell(), 'hover', 'active'))),
      wide(2, h('div', { class: 'preset spec-preset' }, force(presetWell('is-open'), 'hover'))),
      cell(h('div', { class: 'preset spec-preset' }, off(presetWell()))),
    ]),
    specRow('search', 'Search field', '.pp-search · preset panel: rest, hover, in use', 'panel', [wide(2, search()), wide(2, search('hover')), wide(3, search('focus-within'))]),
    specRow('path', 'Folder path', '.vm-path · VISUALS menu, a display', 'panel', [wide(7, pathWell)]),
    specRow('lens', 'Colour lens', '.swatch · the current palette', 'panel', [
      cell(themed(false)),
      cell(force(themed(false), 'hover')),
      cell(force(themed(false), 'hover', 'active')),
      cell(themed(true)),
      cell(force(themed(true), 'hover')),
      null,
      cell(force(themed(false), 'focus-visible')),
    ]),
    specRow('lenses', 'Colour lenses', '.swatch · the four palettes, off and chosen', 'panel', [wide(3, ...PALETTES.map((palette) => swatch(palette, false))), wide(4, ...PALETTES.map((palette) => swatch(palette, true)))]),
    specRow('fader', 'Fader', ".range-row input[type='range']", 'panel', [wide(2, fader()), wide(2, fader('hover')), wide(2, fader('hover', 'active')), cell(fader('focus-visible'))]),
  ]);

  const stageSheet = specSheet('STAGE HARDWARE AND THE VISUAL LIST', [
    specRow('capsule', 'Effect capsule', '.side-pill · an indicator', 'stage', [wide(2, patch(capsule('left', 'RVRB', 'swirl', false), capsule('right', 'DLY', 'echo', false))), null, wide(2, patch(capsule('left', 'RVRB', 'swirl', true), capsule('right', 'DLY', 'echo', true))), null, null]),
    specRow('dots', 'Scene dots', '.scene-dots · an indicator', 'stage', [wide(2, patch(dots)), null, null, null, null, null]),
    specRow('rows', 'Visual rows', '.pp-row · head, plain, hover, highlight, current, failed', 'panel', [wide(7, presetList)]),
  ]);

  root.replaceChildren(h('div', { class: 'spec' }, raised, wells, stageSheet));
}

/** The output window's bar over a stage, as output.ts builds it (that window needs a GPU and the operator link to run). */
function buildOutputView(root: HTMLElement, info: boolean): void {
  installDefs();
  const hud = new Hud({ chip: true });
  hud.setVisual('builtin:ice-tunnel', 'Ice Tunnel');
  hud.setTrack({ number: 1, title: 'Lab track one', artist: 'Interface Lab', bpm: 174 });
  hud.setFx(true, false);
  const stage = h('section', { class: 'stage lab-output-stage' }, hud.el);
  const fullscreenButton = h('button', { class: 'pill small', type: 'button' }, icon('stage'), 'Fullscreen');
  const bar = h('div', { class: 'output-bar' }, h('span', null, 'SUBGRID OUTPUT · DOUBLE-CLICK = FULLSCREEN'), h('div', { class: 'actions' }, fullscreenButton, windowButtons().el));
  hud.update({ ...createFrame(), playing: true, hasGrid: true, bpm: 174, bar: 41 });
  const shell = h('div', { class: 'output' }, stage, bar);
  shell.classList.toggle('output-info', info);
  root.replaceChildren(shell);
  wireOutputBar(shell);
  window.addEventListener('message', (event) => {
    if (event.source === window.opener && event.origin === location.origin && typeof event.data?.infoInOutput === 'boolean') {
      shell.classList.toggle('output-info', event.data.infoInOutput);
    }
  });
  window.opener?.postMessage('lab-output-ready', location.origin);
}

function buildLabBox(lab: LabHandle): HTMLElement {
  const keys = h('span', { class: 'lab-keys' }, 'keys at window: none');
  window.addEventListener('keydown', () => {
    keys.textContent = `keys at window: ${lab.keysReached.slice(-6).join(' ') || 'none'}`;
  });
  const button = (label: string, onClick: () => void): HTMLButtonElement => {
    const el = pillButton(label, label);
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return el;
  };
  let reverb = true;
  return h(
    'div',
    { class: 'lab-box' },
    ...lab.examples.map((name) => button(name, () => lab.example?.(name))),
    ...PALETTES.map((palette) => button(palette.label, () => lab.setTheme(palette.id))),
    button('FX', () => {
      reverb = !reverb;
      lab.setFx(reverb, !reverb);
    }),
    button('Convert', () => lab.startConversion()),
    keys,
  );
}

function startLab(root: HTMLElement): void {
  const params = new URLSearchParams(location.search);
  const requested = Number(params.get('entries') ?? '20000');
  const entries = generateEntries(Number.isFinite(requested) && requested >= 0 ? Math.floor(requested) : 20000);
  const failures = generateFailures(entries);
  const folderTotal = entries.filter((entry) => entry.family === 'library').length;
  const status = (converted: number, failed: number, busy: boolean): MilkLibraryStatus => ({ folder: LAB_FOLDER, source: 'wacup', total: folderTotal, converted, failed, busy });
  let timer = 0;

  const lab: LabHandle = {
    examples: WINDOW_EXAMPLES,
    refs: null,
    panel: null,
    menu: null,
    windowButtons: null,
    entries,
    failures,
    picks: [],
    closes: 0,
    changes: [],
    folderRequests: [],
    keysReached: [],
    keysActed: [],
    setTheme(id) {
      const palette = PALETTES.find((candidate) => candidate.id === id) ?? PALETTES[0];
      document.documentElement.dataset.theme = palette.id;
      if (!lab.refs) return;
      for (const swatch of lab.refs.swatches) swatch.classList.toggle('is-on', swatch.dataset.palette === palette.id);
    },
    setFx(reverb, delay) {
      lab.refs?.hud.setFx(reverb, delay);
    },
    startConversion() {
      window.clearInterval(timer);
      let done = 0;
      const publish = (): void => {
        const failed = Math.min(failures.length, Math.round((done / Math.max(1, folderTotal)) * failures.length));
        const next = status(done - failed, failed, done < folderTotal);
        lab.panel?.setStatus(next);
        lab.menu?.setStatus(next);
        if (done >= folderTotal) window.clearInterval(timer);
        done = Math.min(folderTotal, done + STATUS_STEP_PRESETS);
      };
      publish();
      timer = window.setInterval(publish, STATUS_STEP_MS);
    },
    finishConversion() {
      window.clearInterval(timer);
      const next = status(folderTotal - failures.length, failures.length, false);
      lab.panel?.setStatus(next);
      lab.menu?.setStatus(next);
    },
  };
  window.__lab = lab;

  // Stands in for the app's window-level shortcuts: what arrives here would have triggered one.
  window.addEventListener('keydown', (event) => {
    lab.keysReached.push(event.key);
    const target = event.target as HTMLElement | null;
    if (keepsArrow(target)) return;
    if (target?.tagName === 'INPUT' && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    lab.keysActed.push(event.key);
  });

  if (params.get('view') === 'specimen') {
    buildSpecimenView(root, lab);
  } else if (params.get('view') === 'output') {
    buildOutputView(root, params.get('info') === '1');
  } else {
    buildWindowView(root, lab, entries, failures);
    const example = lab.examples.find((name) => name === params.get('state')) ?? 'scene';
    lab.example?.(example);
    if (lab.refs && params.get('anim') === '1') runBackdrop(lab.refs.stage);
    if (lab.refs && params.get('bare') !== '1') lab.refs.stage.append(buildLabBox(lab));
    lab.setFx(true, false);
  }
  lab.setTheme(params.get('theme') ?? 'acid');
  if (params.get('busy') === '1') lab.startConversion();
  else lab.finishConversion();
}

const root = document.getElementById('root');
if (root) startLab(root);
