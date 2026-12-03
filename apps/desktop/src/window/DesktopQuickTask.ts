import {
  DEFAULT_CLIENT_SETTINGS,
  DESKTOP_QUICK_TASK_ARGUMENT,
  DESKTOP_QUICK_TASK_ROUTE,
  DESKTOP_QUICK_TASK_WINDOW_TITLE,
  type ClientSettings,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { activateWindowsForeground } from "../electron/WindowsForeground.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";

const { logWarning } = makeComponentLogger("desktop-quick-task");

// Free in Windows and in Omarchy's Hyprland bindings, where Settings suggests the same keys.
const WINDOWS_SHORTCUT = "Super+Alt+A";
const SIZE = { width: 640, height: 216 };

/** The quick task box: type a task anywhere and a chat starts in the background. */
export class DesktopQuickTask extends Context.Service<
  DesktopQuickTask,
  {
    /** Opens the box, or hides it when it is already in front. */
    readonly toggle: Effect.Effect<void>;
    readonly close: Effect.Effect<void>;
    /** Applies the saved settings once the app is ready; later changes arrive through configure. */
    readonly initialize: Effect.Effect<void>;
    readonly configure: (settings: ClientSettings) => Effect.Effect<void>;
    readonly shortcutRegistered: Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/window/DesktopQuickTask") {}

function centerOnCursorDisplay(window: Electron.BrowserWindow): void {
  const { workArea } = Electron.screen.getDisplayNearestPoint(
    Electron.screen.getCursorScreenPoint(),
  );
  window.setBounds({
    ...SIZE,
    x: Math.round(workArea.x + (workArea.width - SIZE.width) / 2),
    y: Math.round(workArea.y + (workArea.height - SIZE.height) / 3),
  });
}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const state = yield* DesktopState.DesktopState;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const electronTheme = yield* ElectronTheme.ElectronTheme;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const electronApp = yield* ElectronApp.ElectronApp;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const runSync = Effect.runSyncWith(context);
  // Wayland compositors place windows themselves; the Hyprland rule in Settings centers it.
  const placesWindows = environment.platform !== "linux";
  let quickWindow: Electron.BrowserWindow | null = null;
  let shortcutRegistered = false;
  let revealing = false;

  // Windows keeps the foreground on the app in use, so focus() alone can lose it. This activates the
  // box only: ElectronWindow.reveal would raise the main window behind it. Focus can bounce
  // meanwhile, which must not hide the box.
  const bringForward = Effect.fn("desktop.quickTask.bringForward")(
    function* (window: Electron.BrowserWindow) {
      revealing = true;
      window.show();
      window.focus();
      if (environment.platform !== "win32") return;
      yield* Effect.promise(() =>
        activateWindowsForeground(window.getNativeWindowHandle()).catch(() => undefined),
      );
    },
    Effect.ensuring(
      Effect.sync(() => {
        revealing = false;
      }),
    ),
  );

  const releaseShortcut = () => {
    if (!shortcutRegistered) return;
    Electron.globalShortcut.unregister(WINDOWS_SHORTCUT);
    shortcutRegistered = false;
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      releaseShortcut();
      quickWindow?.destroy();
      quickWindow = null;
    }),
  );

  const create = Effect.gen(function* () {
    const applicationUrl = getDesktopUrl(environment.isDevelopment);
    const window = yield* electronWindow.create(
      {
        ...SIZE,
        show: false,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        title: DESKTOP_QUICK_TASK_WINDOW_TITLE,
        backgroundColor: (yield* electronTheme.shouldUseDarkColors) ? "#000000" : "#ffffff",
        webPreferences: {
          preload: environment.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
      { auxiliary: true, app: true },
    );
    // Window managers match the fixed title, so the page's own titles must not replace it.
    window.on("page-title-updated", (event) => event.preventDefault());
    // Hidden rather than closed: reopening is instant and keeps a task the user hasn't sent.
    window.on("close", (event) => {
      if (runSync(Ref.get(state.quitting))) return;
      event.preventDefault();
      window.hide();
    });
    // Hyprland moves focus with the mouse, so there only Esc closes the box.
    if (environment.platform !== "linux") {
      window.on("blur", () => {
        if (!revealing) window.hide();
      });
    }
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(applicationUrl)) event.preventDefault();
    });
    if (placesWindows) centerOnCursorDisplay(window);
    window.once("ready-to-show", () => runFork(bringForward(window)));
    void window.loadURL(`${applicationUrl}#${DESKTOP_QUICK_TASK_ROUTE}`).catch(() => undefined);
    return window;
  });

  const toggle = Effect.gen(function* () {
    if (yield* Ref.get(state.quitting)) return;
    if (quickWindow === null || quickWindow.isDestroyed()) {
      quickWindow = yield* create;
      return;
    }
    if (quickWindow.isVisible() && quickWindow.isFocused()) {
      quickWindow.hide();
      return;
    }
    if (placesWindows) centerOnCursorDisplay(quickWindow);
    yield* bringForward(quickWindow);
  }).pipe(
    Effect.catchCause((cause) => logWarning("could not open the quick task box", { cause })),
    Effect.withSpan("desktop.quickTask.toggle"),
  );

  // Where apps can't own a global shortcut, the desktop's shortcut runs the app with this flag.
  yield* electronApp.on("second-instance", (_event: unknown, argv: readonly string[]) => {
    if (Electron.app.isReady() && argv.includes(DESKTOP_QUICK_TASK_ARGUMENT)) runFork(toggle);
  });

  const configure = Effect.fn("desktop.quickTask.configure")(function* (settings: ClientSettings) {
    if (environment.platform !== "win32") return;
    if (!settings.quickTaskShortcutEnabled) return releaseShortcut();
    if (shortcutRegistered) return;
    shortcutRegistered = Electron.globalShortcut.register(WINDOWS_SHORTCUT, () => runFork(toggle));
    if (!shortcutRegistered) {
      yield* logWarning("another app holds the quick task shortcut", {
        shortcut: WINDOWS_SHORTCUT,
      });
    }
  });

  return DesktopQuickTask.of({
    toggle,
    close: Effect.sync(() => quickWindow?.hide()),
    initialize: clientSettings.get.pipe(
      Effect.map(Option.getOrElse(() => DEFAULT_CLIENT_SETTINGS)),
      Effect.orElseSucceed(() => DEFAULT_CLIENT_SETTINGS),
      Effect.flatMap(configure),
    ),
    configure,
    shortcutRegistered: Effect.sync(() => shortcutRegistered),
  });
});

export const layer = Layer.effect(DesktopQuickTask, make);
