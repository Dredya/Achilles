import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopQuickTask from "./DesktopQuickTask.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const { logWarning } = makeComponentLogger("desktop-tray");
const LINUX_TRAY_ICON_SIZE = 32;

/** The tray icon that keeps the app, and the agents its backend runs, reachable with the window closed. */
export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly configure: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const state = yield* DesktopState.DesktopState;
  const electronApp = yield* ElectronApp.ElectronApp;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const quickTask = yield* DesktopQuickTask.DesktopQuickTask;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  let tray: Electron.Tray | null = null;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      tray?.destroy();
      tray = null;
    }),
  );

  const open = () => runFork(desktopWindow.activate.pipe(Effect.ignore));
  const buildMenu = () =>
    tray?.setContextMenu(
      Electron.Menu.buildFromTemplate([
        { label: m(msg("Open {appName}"), { appName: environment.displayName }), click: open },
        { label: m(msg("Quick task")), click: () => runFork(quickTask.toggle) },
        { type: "separator" },
        {
          label: m(msg("Quit {appName}"), { appName: environment.displayName }),
          click: () => runFork(electronApp.quit),
        },
      ]),
    );

  return DesktopTray.of({
    // macOS keeps the app in the Dock when its last window closes, so it needs no tray.
    configure: Effect.gen(function* () {
      if (environment.platform === "darwin" || tray !== null) return;
      const icons = yield* assets.iconPaths;
      const icon = environment.platform === "win32" ? icons.ico : icons.png;
      if (Option.isNone(icon)) {
        yield* logWarning("no icon for the tray; closing the window quits the app");
        return;
      }
      // Chromium's Linux tray sends its icon over D-Bus as one ~224-byte variant per pixel byte and
      // keeps it for the app's lifetime, so the 512px app icon held 224 MB. Hosts draw it at ~22px.
      tray = new Electron.Tray(
        environment.platform === "linux"
          ? Electron.nativeImage.createFromPath(icon.value).resize({
              width: LINUX_TRAY_ICON_SIZE,
              height: LINUX_TRAY_ICON_SIZE,
              quality: "best",
            })
          : icon.value,
      );
      tray.setToolTip(environment.displayName);
      tray.on("click", open);
      buildMenu();
      onLocaleChange(buildMenu);
      yield* Ref.set(state.trayShown, true);
    }).pipe(
      Effect.catchCause((cause) => logWarning("could not show the tray icon", { cause })),
      Effect.withSpan("desktop.tray.configure"),
    ),
  });
});

export const layer = Layer.effect(DesktopTray, make);
