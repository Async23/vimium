# Vimium Async

**English** · [简体中文](README_CN.md)

Vimium Async is a Chrome-focused fork of [Vimium](https://github.com/philc/vimium) tailored for modern single-page apps: pick independent scrollable panes (such as a sidebar TOC alongside article text) from the keyboard, and trigger `f` link hints on controls bound via frontend framework handlers or parent event delegation.

## Install in Chrome

1. Download the packaged release archive and extract it to a permanent local folder: [Download Chrome Extension ZIP](https://github.com/Async23/vimium/releases/latest/download/vimium-async-chrome.zip).
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked**.
3. Select the extracted folder containing `manifest.json`. If upstream Vimium is already enabled, disable it first so both extensions do not intercept the same keybindings.

To upgrade an existing installation, overwrite the files in the same folder with the new release and click **Reload** on the **Vimium Async** card at `chrome://extensions` (reload previously open tabs if hints were not yet initialized).

## Key Enhancements

- **Target independent scrollable panes (`;fs`)**: On split-scroll layouts (e.g. a scrollable left sidebar + main document pane), press `;`, `f`, `s` and type the hint label shown on the target pane so `j` / `k` scrolls that container directly. Press `;fs` again anytime to switch scroll targets.
- **Framework-aware `f` link hints & synthetic focus**: Detects page-world `onclick` attributes alongside React `onClick` / `onFocus` / `onPointerDown` / `onMouseDown` handlers and cursor-pointer delegation, deduplicates composite buttons, and dispatches center-coordinate `PointerEvent` + trusted focus sequences so modern tabs and headless UI widgets activate reliably.
- **Compositor-smooth feed scrolling**: Uses compositor-driven smooth scrolling with cumulative tap distance and instant key-up braking on heavy masonry feeds.

Press `?` on any page to view active keybindings. See also the upstream [Vimium Command Reference](https://vimium.github.io/commands/).

## Development & Links

[Build, test, and package from source](CONTRIBUTING.md) · [Issue Tracker](https://github.com/Async23/vimium/issues) · [Releases](https://github.com/Async23/vimium/releases)

Licensed under Vimium's MIT License: [MIT-LICENSE.txt](MIT-LICENSE.txt) · [Upstream Authors & Contributors](CREDITS)
