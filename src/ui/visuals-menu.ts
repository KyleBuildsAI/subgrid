import '../styles/milk-ui.css';
import { DEFAULT_SHOW_SETTINGS, type ShowMix, type ShowPace, type ShowSettings } from '../app/visual';
import {
  DEFAULT_VISUAL_SETTINGS,
  MILK_MESH_SIZES,
  type FpsCap,
  type MilkLibraryStatus,
  type MilkMesh,
  type MilkMotion,
  type MilkPrecision,
  type MilkQuality,
  type VisualSettings,
} from '../milk/milk-types';
import { pillButton, pillWell, setPressed } from './controls';
import { h } from './dom';
import { formatCount, middleEllipsis } from './preset-list';

/** Show choices go to the operator. Picture settings apply to both stages. */
export interface VisualsMenuOptions {
  /** The preset folder can only be chosen in the desktop shell. */
  isDesktop: boolean;
  /** A click changed something: the complete new settings. Never called by set(). */
  onChange(settings: VisualSettings): void;
  /** Change only the selected AUTO option, preserving the rail's switches. */
  onShowChange(changes: Partial<ShowSettings>): void;
  onChooseFolder(): void;
  onResetFolder(): void;
}

interface Choice<T> {
  value: T;
  label: string;
  /** What this choice does to the picture, in one short sentence. */
  note: string;
}

type MaxHeight = MilkQuality['maxHeight'];

/** Longest folder path shown before its middle is cut out. */
const FOLDER_CHARS = 46;

const meshSize = (mesh: MilkMesh): string => `${MILK_MESH_SIZES[mesh][0]}×${MILK_MESH_SIZES[mesh][1]}`;

const PACE: Choice<ShowPace>[] = [
  { value: 'calm', label: 'Calm', note: 'Changes about every 25 seconds, and on every drop.' },
  { value: 'flow', label: 'Flow', note: 'Changes about every 12 seconds, and on every drop.' },
  { value: 'wild', label: 'Wild', note: 'Changes about every 6 seconds, and on every drop.' },
];

const MIX: Choice<ShowMix>[] = [
  { value: 'all', label: 'All', note: 'Picks from 3D scenes and MilkDrop presets.' },
  { value: 'milkdrop', label: 'MilkDrop', note: 'Picks only MilkDrop presets.' },
  { value: 'scenes', label: '3D scenes', note: 'Picks only 3D scenes.' },
];

const MOTION: Choice<MilkMotion>[] = [
  { value: 'smooth', label: 'Smooth', note: 'Simulates 60 times a second like MilkDrop and fills the frames between.' },
  { value: 'native', label: 'Native', note: 'Experimental: simulates every frame, so many presets look different.' },
  { value: 'classic', label: 'Classic', note: 'The original: 60 pictures a second and nothing in between.' },
];

const RESOLUTION: Choice<MaxHeight>[] = [
  { value: 0, label: 'Native', note: 'Draws every pixel of the window, up to the full 4K screen.' },
  { value: 2160, label: '2160p', note: 'At most 2160 lines, however large the window is.' },
  { value: 1440, label: '1440p', note: 'At most 1440 lines, stretched to the window: a little softer.' },
  { value: 1080, label: '1080p', note: 'At most 1080 lines, stretched to the window: softer, lightest load.' },
];

const PRECISION: Choice<MilkPrecision>[] = [
  { value: 'float16', label: 'HQ', note: 'Smooth gradients, and trails that fade all the way to black.' },
  { value: 'rgba8', label: 'Authentic', note: '8 bits like the original: faint banding, trails never quite fade.' },
];

const MESH: Choice<MilkMesh>[] = [
  { value: 'classic', label: 'Classic', note: `${meshSize('classic')} points, as MilkDrop shipped: warps bend in coarse steps.` },
  { value: 'high', label: 'High', note: `${meshSize('high')} points: swirls and zooms bend smoothly.` },
  { value: 'ultra', label: 'Ultra', note: `${meshSize('ultra')} points: the finest warps, for more work each frame.` },
];

const SMOOTHING: Choice<boolean>[] = [
  { value: false, label: 'Off', note: 'Lines and edges exactly as the preset draws them.' },
  { value: true, label: 'On', note: 'Softens jagged edges; the finest detail gets slightly softer too.' },
];

const FPS_CAP: Choice<FpsCap>[] = [
  { value: 0, label: 'Display', note: 'A new picture for every refresh of the display.' },
  { value: 120, label: '120', note: 'At most 120 pictures a second: still fluid, less work for the GPU.' },
  { value: 60, label: '60', note: 'At most 60 pictures a second, the rate MilkDrop was made for.' },
];

/** One row of the menu: a title, a pill per choice with exactly one lit, and the lit choice's note. */
class OptionGroup<T> {
  readonly el: HTMLElement;
  private readonly note: HTMLElement;
  private readonly buttons: { choice: Choice<T>; button: HTMLButtonElement }[];

  constructor(title: string, choices: Choice<T>[], onPick: (value: T) => void) {
    this.note = h('p', { class: 'menu-note' });
    this.buttons = choices.map((choice) => {
      const button = pillButton(choice.label, choice.note);
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => onPick(choice.value));
      return { choice, button };
    });
    this.el = h(
      'div',
      { class: 'vm-row', role: 'group', 'aria-label': title },
      h('div', { class: 'menu-title' }, title.toUpperCase()),
      h('div', null, h('div', { class: 'vm-options' }, ...this.buttons.map((entry) => entry.button)), this.note),
    );
  }

  set(value: T): void {
    for (const { choice, button } of this.buttons) {
      const isOn = choice.value === value;
      setPressed(button, isOn);
      if (isOn) this.note.textContent = choice.note;
    }
  }

  /** Shows or hides one choice. */
  setOffered(value: T, offered: boolean): void {
    for (const { choice, button } of this.buttons) if (choice.value === value) button.hidden = !offered;
  }
}

/**
 * Fills the VISUALS panel with AUTO choices, picture settings and the preset folder.
 * It keeps no state of its own beyond the settings it was last given.
 */
export class VisualsMenu {
  private readonly options: VisualsMenuOptions;
  private readonly pace: OptionGroup<ShowPace>;
  private readonly mix: OptionGroup<ShowMix>;
  private readonly motion: OptionGroup<MilkMotion>;
  private readonly resolution: OptionGroup<MaxHeight>;
  private readonly precision: OptionGroup<MilkPrecision>;
  private readonly mesh: OptionGroup<MilkMesh>;
  private readonly smoothing: OptionGroup<boolean>;
  private readonly fpsCap: OptionGroup<FpsCap>;
  private readonly folderPath: HTMLElement | null = null;
  private readonly folderNote: HTMLElement;
  private readonly resetButton: HTMLButtonElement | null = null;
  private settings: VisualSettings = DEFAULT_VISUAL_SETTINGS;

  constructor(panel: HTMLElement, options: VisualsMenuOptions) {
    this.options = options;
    this.pace = new OptionGroup('Pace', PACE, (pace) => options.onShowChange({ pace }));
    this.mix = new OptionGroup('Mix', MIX, (mix) => options.onShowChange({ mix }));
    const quality = <K extends keyof MilkQuality>(key: K) => (value: MilkQuality[K]) => this.change({ quality: { ...this.settings.quality, [key]: value }, fpsCap: this.settings.fpsCap });
    this.motion = new OptionGroup('Motion', MOTION, quality('motion'));
    this.resolution = new OptionGroup('Resolution', RESOLUTION, quality('maxHeight'));
    this.precision = new OptionGroup('Precision', PRECISION, quality('precision'));
    this.mesh = new OptionGroup('Mesh', MESH, quality('mesh'));
    this.smoothing = new OptionGroup('Edge smoothing', SMOOTHING, quality('fxaa'));
    this.fpsCap = new OptionGroup('FPS cap', FPS_CAP, (value) => this.change({ quality: this.settings.quality, fpsCap: value }));
    // 2160p is only offered to someone whose stored settings already use it.
    this.resolution.setOffered(2160, false);

    this.folderNote = h('p', { class: 'menu-note' });
    const folderBody = h('div');
    if (options.isDesktop) {
      this.folderPath = h('span');
      const chooseButton = pillButton('Choose', 'Use the .milk presets of another folder');
      this.resetButton = pillButton('Reset', 'Go back to the folder that was found automatically');
      chooseButton.addEventListener('click', () => options.onChooseFolder());
      this.resetButton.addEventListener('click', () => options.onResetFolder());
      folderBody.append(pillWell('div', 'vm-path', this.folderPath), this.folderNote, h('div', { class: 'vm-options' }, chooseButton, this.resetButton));
    } else {
      this.folderNote.textContent = 'A preset folder needs the desktop app. The built-in presets work here.';
      folderBody.append(this.folderNote);
    }
    const folder = h('div', { class: 'vm-row vm-folder', role: 'group', 'aria-label': 'Preset folder' }, h('div', { class: 'menu-title' }, 'PRESET FOLDER'), folderBody);

    const section = (title: string, ...rows: HTMLElement[]) =>
      h('section', { 'aria-label': title }, h('h3', { class: 'menu-title vm-heading' }, title), ...rows);
    panel.classList.add('visuals-panel');
    panel.replaceChildren(
      section('AUTO', this.pace.el, this.mix.el),
      section('PICTURE', this.motion.el, this.resolution.el, this.precision.el, this.mesh.el, this.smoothing.el, this.fpsCap.el, folder),
    );
    // Space or Enter on a focused pill presses that pill; it must not also reach the app's shortcuts.
    panel.addEventListener('keydown', (event) => {
      if ((event.key === ' ' || event.key === 'Enter') && event.target instanceof HTMLButtonElement) event.stopPropagation();
    });
    this.setShow(DEFAULT_SHOW_SETTINGS);
    this.set(DEFAULT_VISUAL_SETTINGS);
    this.showFolder(null);
  }

  /** Keep the highlighted choices in sync with the rail, even with AUTO off. */
  setShow(settings: Readonly<ShowSettings>): void {
    this.pace.set(settings.pace);
    this.mix.set(settings.mix);
  }

  /** Shows the given settings. Never calls onChange. */
  set(settings: VisualSettings): void {
    this.settings = { quality: { ...settings.quality }, fpsCap: settings.fpsCap };
    const quality = this.settings.quality;
    if (quality.maxHeight === 2160) this.resolution.setOffered(2160, true);
    this.motion.set(quality.motion);
    this.resolution.set(quality.maxHeight);
    this.precision.set(quality.precision);
    this.mesh.set(quality.mesh);
    this.smoothing.set(quality.fxaa);
    this.fpsCap.set(this.settings.fpsCap);
  }

  setStatus(status: MilkLibraryStatus): void {
    this.showFolder(status);
  }

  private change(next: VisualSettings): void {
    this.set(next);
    this.options.onChange({ quality: { ...next.quality }, fpsCap: next.fpsCap });
  }

  private showFolder(status: MilkLibraryStatus | null): void {
    if (!this.folderPath || !this.resetButton) return;
    const isCustom = status?.source === 'custom';
    this.resetButton.disabled = !isCustom;
    this.resetButton.classList.toggle('is-disabled', !isCustom);
    if (status === null || status.folder === null) {
      this.folderPath.textContent = 'No preset folder';
      this.folderPath.removeAttribute('title');
      this.folderNote.textContent = status === null ? 'Looking for presets.' : 'No MilkDrop presets were found on this PC. The built-in presets are always there.';
      return;
    }
    this.folderPath.textContent = middleEllipsis(status.folder, FOLDER_CHARS);
    this.folderPath.title = status.folder;
    const count = (value: number, noun: string) => [h('b', null, formatCount(value)), ` ${noun}`];
    const origin = isCustom ? 'Your folder' : 'Found in WACUP';
    this.folderNote.replaceChildren(
      `${origin} · `,
      ...count(status.total, status.total === 1 ? 'preset' : 'presets'),
      ' · ',
      ...count(status.converted, 'ready'),
      ' · ',
      ...count(status.failed, 'failed'),
      status.busy ? ' · converting' : '',
    );
  }
}
