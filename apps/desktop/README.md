# QuickKeys Desktop

A tray app for the [Xencelabs Quick Keys](https://www.xencelabs.com/product/xencelabs-quick-keys-remote/) that gives you:

- **A global row**: four keys that do the same thing in every app.
- **An app row**: four keys that change with the focused app, with as many pages as you like.
- **An app-aware dial**: it scrolls in a browser, scrubs in a video editor, changes volume on the desktop. Each app can have several wheel modes.
- **Dial button**: tap for the next page of the app row, hold for the next wheel mode. In an app with only one page, a tap switches the wheel mode instead.

It runs on **Windows** and **Linux (X11)**. On Linux under Wayland, support is partial (see below). macOS is not supported yet.

It talks to the device through [`@xencelabs-quick-keys/node`](https://www.npmjs.com/package/@xencelabs-quick-keys/node), which handles both the USB cable and the wireless dongle. Quit the official Xencelabs software first, or both apps will react to the keys.

## Install

Download a build from the **Desktop app** workflow's artifacts in GitHub Actions, or build it yourself (see [Development](#development)).

- **Windows**: `QuickKeys-Desktop-<version>-win-x64.exe` is the installer, and `...-portable.exe` runs without installing. The builds are not code-signed, so SmartScreen warns on first run: choose **More info**, then **Run anyway**.
- **Linux**: `QuickKeys-Desktop-<version>-linux-x86_64.AppImage`. Make it executable and run it. You also need the udev rule so a non-root user can open the device. `50-xencelabs.rules` is in the Linux build artifact, or in this repo at [`apps/desktop/resources/50-xencelabs.rules`](resources/50-xencelabs.rules). From the folder you saved it to:

  ```sh
  sudo cp 50-xencelabs.rules /etc/udev/rules.d/
  sudo udevadm control --reload-rules
  # then unplug and replug the device or dongle
  ```

The app lives in the system tray. Its menu has **Start at login**, **Pin current profile**, the status window, and shortcuts to the config. The status window mirrors the device: what each key shows right now, the active profile, and the current page and dial mode, both of which you can also switch by clicking.

## Configure

Everything lives in one YAML file:

- Windows: `%APPDATA%\QuickKeys Desktop\config.yaml`
- Linux: `~/.config/QuickKeys Desktop/config.yaml`

On first run it's created from [`resources/default-config.yaml`](resources/default-config.yaml), which documents every option in its comments. The file reloads when you save it. If an edit has a mistake, the last working config stays active and the status window lists the errors with their location (for example `apps[2].pages[0].keys[1].label: Labels can be at most 8 characters`).

```yaml
global:                     # top row, same everywhere
  keys:
    - { label: Copy,  keys: Ctrl+C }
    - { label: Paste, keys: Ctrl+V }
    - { label: Undo,  keys: Ctrl+Z }
    - { label: Snip,  keys: Meta+Shift+S }

apps:
  - id: resolve
    match: { process: [Resolve] }     # executable name, ".exe" optional
    color: "#f97316"                  # wheel ring color while this app is focused
    pages:
      - name: Edit
        keys:                         # bottom row
          - { label: Play,     keys: Space }
          - { label: Mark In,  keys: I }
          - { label: Mark Out, keys: O }
          - { label: Blade,    keys: Ctrl+B }
    wheel:
      - { name: Scrub, left: Left, right: Right, accel: true }
      - { name: Zoom,  left: Ctrl+Minus, right: Ctrl+Equal }

fallback:                   # when no app matches
  keys:
    - { label: Play, keys: MediaPlayPause }
```

A key can type a combo, a sequence of combos, or text. It can also open a URL, launch a program, run a shell command, hold a modifier, scroll, jump to a page or wheel mode, pin the profile, or run several of these in order.

To add an app, focus it, open the status window from the tray, and click **Copy match rule**. That copies a profile stub with the app's process name, ready to paste into `apps:`.

### First run: check the key layout

Which raw key index is which physical key hasn't been confirmed on hardware yet. The default assumes indexes 0 to 3 are the top row, 4 to 7 the bottom row, and 8 and 9 the two unlabeled buttons (one is the dial's center). Both unlabeled buttons do the same thing by default, so it doesn't matter which is which.

Open the status window and press each key: it lights up on the drawing of the device, next to its index, and the window shows **Last key pressed: N**. The drawing places 8 on the side key and 9 on the dial's center, which is also unconfirmed. If the rows come out swapped or reversed, fix them in the config:

```yaml
device:
  globalRow: [0, 1, 2, 3]   # device key indexes, left to right
  appRow: [4, 5, 6, 7]
```

## Platform notes

| | Sending keys | Detecting the focused app |
|---|---|---|
| Windows | `SendInput` | Foreground window and its executable |
| Linux X11 | XTest | `_NET_ACTIVE_WINDOW` and `/proc/<pid>/exe` |
| Linux Wayland | XWayland apps only, or every app through [`ydotool`](https://github.com/ReimuNotMoe/ydotool) (experimental, needs `ydotoold` running) | XWayland apps only; focusing a native Wayland app keeps the last detected profile |

- **Windows and administrator apps**: Windows blocks synthesized input into apps running as administrator. To control those, run QuickKeys Desktop as administrator too.
- **Linux process names**: these are the executable's file name, for example `chrome`, `firefox`, `code` or `resolve`. Use `match.title` or `match.path` (regexes) when the name is generic.

## How it works

```
DeviceService ──key/wheel──▶ Engine ──▶ ActionRunner ──▶ InputBackend (SendInput / XTest / ydotool)
 (node-hid)                   ▲   │
      ▲                       │   └──▶ DisplaySync ──▶ device labels, ring color, overlays (diffed)
      │                 WindowWatcher (polls the focused window every 250 ms)
      └──────────────── ConfigStore (config.yaml, watched)
```

- `src/main/engine/` contains the platform-independent core: the profile resolver, the input state machine (tap, long-press, hold, wheel batching and acceleration), and display diffing. It's covered by unit tests with a fake device.
- `src/main/platform/` holds the OS backends. They call `user32`, `libX11` and `libXtst` directly through [koffi](https://koffi.dev), so no native compilation is needed.
- `src/renderer/` is the status window.

## Development

```sh
cd apps/desktop
npm install
npm start            # build and run
npm test             # unit tests (on Linux, run under xvfb-run to include the X11 tests)
npm run typecheck
npm run dist         # installer for the current OS into release/
npm run icons        # regenerate resources/*.png
```

This app is a standalone npm project. It isn't part of the repository's yarn/lerna workspace and uses the published 1.0.0 libraries, which are newer than the 0.3.0 sources in `packages/`.
