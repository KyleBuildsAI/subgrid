import type { WindowButtons } from '../ui/controls';
import type { Platform } from './platform';

/**
 * Connects the app-drawn minimise, maximise and close buttons of a window to the shell. The
 * calls act on the window whose page makes them, so the operator and the output window wire
 * their own set the same way. The maximise symbol follows the window, whoever maximised it
 * (the button, a double-click on the bar, a snap to the screen edge).
 */
export function wireWindowButtons(buttons: WindowButtons, platform: Platform): void {
  buttons.minimise.addEventListener('click', () => platform.windowMinimize());
  buttons.maximise.addEventListener('click', () => platform.windowToggleMaximize());
  buttons.close.addEventListener('click', () => platform.windowClose());
  platform.onWindowMaximized((isMaximised) => buttons.setMaximised(isMaximised));
}
