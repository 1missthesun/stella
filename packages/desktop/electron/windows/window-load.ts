import type { BrowserWindow } from 'electron'
import { getSourceUrl, type WindowLoadMode } from '@stella/node-shared/renderer/window-url.js'

export const loadWindow = (
  window: BrowserWindow,
  options: { mode: WindowLoadMode },
) => {
  window.loadURL(getSourceUrl(options.mode))
}
