import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import type { AgentActivity } from "../agentActivity";
import { themeWallpaperUrl } from "./wallpaperThemes";

/** "custom" is the user's own video or photo; "window" shows the desktop through the app instead. */
export const WallpaperSource = Schema.Literals(["theme", "custom", "window", "off"]);
export type WallpaperSource = typeof WallpaperSource.Type;

/** Only the Windows and Linux desktop apps create their window with transparency. */
export function supportsSeeThroughWindow(): boolean {
  const platform =
    typeof window === "undefined" ? undefined : window.desktopBridge?.getClientPlatform();
  return platform === "win32" || platform === "linux";
}

export const LiveWallpaperSettings = Schema.Struct({
  source: WallpaperSource,
  /** How much of the wallpaper shows through the app's panels, in percent. */
  strength: Schema.Number,
  pauseWhenUnfocused: Schema.Boolean,
  /** Dim while agents are idle, glow while they work, pulse once when one needs you. Absent means on. */
  reactToAgents: Schema.optionalKey(Schema.Boolean),
});
export type LiveWallpaperSettings = typeof LiveWallpaperSettings.Type;

export const LIVE_WALLPAPER_STORAGE_KEY = "t3code:live-wallpaper:v1";
export const MIN_WALLPAPER_STRENGTH = 10;
export const MAX_WALLPAPER_STRENGTH = 90;
export const DEFAULT_LIVE_WALLPAPER_SETTINGS: LiveWallpaperSettings = {
  source: "theme",
  strength: 40,
  pauseWhenUnfocused: true,
};
const MAX_CUSTOM_WALLPAPER_BYTES = 500 * 1024 * 1024;
export const CUSTOM_WALLPAPER_TYPES = [
  "video/mp4",
  "video/webm",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
] as const;

function readLiveWallpaperSettings(): LiveWallpaperSettings {
  return readLocalStorageValue(
    LIVE_WALLPAPER_STORAGE_KEY,
    DEFAULT_LIVE_WALLPAPER_SETTINGS,
    LiveWallpaperSettings,
  );
}

function updateLiveWallpaperSettings(patch: Partial<LiveWallpaperSettings>): void {
  writeLocalStorageValue(
    LIVE_WALLPAPER_STORAGE_KEY,
    (current) => ({ ...current, ...patch }),
    DEFAULT_LIVE_WALLPAPER_SETTINGS,
    LiveWallpaperSettings,
  );
}

// The chosen file can be hundreds of megabytes, so it lives in IndexedDB, on this device only.
const DATABASE_NAME = "t3code-live-wallpaper";
const STORE_NAME = "files";
const CUSTOM_VIDEO_KEY = "custom";

type StoredVideo = Readonly<{ name: string; blob: Blob }>;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function runStoreRequest<T>(
  mode: IDBTransactionMode,
  makeRequest: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDatabase().then(
    (database) =>
      new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, mode);
        const request = makeRequest(transaction.objectStore(STORE_NAME));
        // A write is only durable once its transaction commits, not when its request succeeds.
        transaction.oncomplete = () => {
          database.close();
          resolve(request.result);
        };
        transaction.onerror = transaction.onabort = () => {
          database.close();
          reject(transaction.error ?? request.error);
        };
      }),
  );
}

function isStoredVideo(value: unknown): value is StoredVideo {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "blob" in value &&
    value.blob instanceof Blob
  );
}

let customVideoName: string | null = null;
let customVideoUrl: string | null = null;
let customIsImage = false;
const customVideoListeners = new Set<() => void>();

function showCustomVideo(video: StoredVideo | null): void {
  if (customVideoUrl !== null) URL.revokeObjectURL(customVideoUrl);
  customVideoUrl = video === null ? null : URL.createObjectURL(video.blob);
  customVideoName = video?.name ?? null;
  customIsImage = video?.blob.type.startsWith("image/") ?? false;
  for (const listener of customVideoListeners) listener();
  scheduleRender();
}

export function getCustomWallpaperName(): string | null {
  return customVideoName;
}

/** Read alongside getCustomWallpaperName; both change together. */
export function isCustomWallpaperImage(): boolean {
  return customIsImage;
}

export function subscribeCustomWallpaper(listener: () => void): () => void {
  customVideoListeners.add(listener);
  return () => customVideoListeners.delete(listener);
}

export type CustomWallpaperRejection = "type" | "size";

export function checkCustomWallpaperFile(file: File): CustomWallpaperRejection | null {
  if (!CUSTOM_WALLPAPER_TYPES.some((type) => type === file.type)) return "type";
  if (file.size > MAX_CUSTOM_WALLPAPER_BYTES) return "size";
  return null;
}

/** Callers check the file with checkCustomWallpaperFile first. */
export async function setCustomWallpaper(file: File): Promise<void> {
  const video: StoredVideo = { name: file.name, blob: file };
  await runStoreRequest("readwrite", (store) => store.put(video, CUSTOM_VIDEO_KEY));
  showCustomVideo(video);
  updateLiveWallpaperSettings({ source: "custom" });
}

export async function removeCustomWallpaper(): Promise<void> {
  await runStoreRequest("readwrite", (store) => store.delete(CUSTOM_VIDEO_KEY));
  showCustomVideo(null);
  if (readLiveWallpaperSettings().source === "custom") {
    updateLiveWallpaperSettings({ source: "theme" });
  }
}

// Panels that paint the app's base surfaces turn see-through so the video or desktop shows behind them.
// Menus, dialogs, and message bubbles keep their solid colors.
const SEE_THROUGH_TOKENS = [
  ["--background", "--wallpaper-background"],
  ["--sidebar", "--wallpaper-sidebar"],
  ["--app-chrome-background", "--wallpaper-chrome"],
  ["--toolbar-background", "--wallpaper-toolbar"],
] as const;

let appliedThemeId: string | undefined;
let agentActivity: AgentActivity = "idle";
let mediaElement: HTMLVideoElement | HTMLImageElement | null = null;
let glowElement: HTMLDivElement | null = null;
let renderQueued = false;
let reducedMotion: MediaQueryList | null = null;

type WallpaperMedia = Readonly<{ url: string; kind: "video" | "image" }>;

function wallpaperMedia(settings: LiveWallpaperSettings): WallpaperMedia | null {
  if (settings.source === "off" || settings.source === "window") return null;
  if (settings.source === "custom" && customVideoUrl !== null) {
    return { url: customVideoUrl, kind: customIsImage ? "image" : "video" };
  }
  const url = themeWallpaperUrl(appliedThemeId);
  return url === null ? null : { url, kind: "video" };
}

function createMediaElement(kind: WallpaperMedia["kind"]): HTMLVideoElement | HTMLImageElement {
  const element = kind === "image" ? createImageElement() : createVideoElement();
  element.tabIndex = -1;
  element.setAttribute("aria-hidden", "true");
  element.dataset.wallpaperVideo = "";
  return element;
}

function createImageElement(): HTMLImageElement {
  const image = document.createElement("img");
  image.alt = "";
  image.decoding = "async";
  image.draggable = false;
  return image;
}

function createVideoElement(): HTMLVideoElement {
  const video = document.createElement("video");
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = "auto";
  video.disablePictureInPicture = true;
  return video;
}

function syncPlayback(): void {
  if (!(mediaElement instanceof HTMLVideoElement)) return;
  const settings = readLiveWallpaperSettings();
  const shouldPlay =
    document.visibilityState === "visible" &&
    reducedMotion?.matches !== true &&
    (!settings.pauseWhenUnfocused || document.hasFocus());
  if (shouldPlay && mediaElement.paused) {
    void mediaElement.play().catch(() => undefined);
  } else if (!shouldPlay && !mediaElement.paused) {
    mediaElement.pause();
  }
}

function clearSeeThrough(root: HTMLElement): void {
  delete root.dataset.wallpaper;
  for (const [, variable] of SEE_THROUGH_TOKENS) root.style.removeProperty(variable);
  root.style.removeProperty("--wallpaper-canvas");
}

// The glow sits between the wallpaper and the panels. It only fades or pulses once per change.
function syncAgentActivity(root: HTMLElement, settings: LiveWallpaperSettings | null): void {
  if (settings === null || settings.reactToAgents === false) {
    glowElement?.remove();
    glowElement = null;
    delete root.dataset.agentActivity;
    return;
  }
  if (glowElement === null) {
    glowElement = document.createElement("div");
    glowElement.setAttribute("aria-hidden", "true");
    glowElement.dataset.wallpaperGlow = "";
  }
  // Right after the video, so it paints above it and below everything else.
  if (mediaElement !== null) {
    if (mediaElement.nextSibling !== glowElement) mediaElement.after(glowElement);
  } else if (document.body.firstChild !== glowElement) {
    document.body.prepend(glowElement);
  }
  root.dataset.agentActivity = agentActivity;
}

function applySeeThrough(root: HTMLElement, strength: number, behind: "video" | "window"): void {
  // The solid colors can only be read while the overrides are off.
  clearSeeThrough(root);
  const computed = getComputedStyle(root);
  const opacity =
    100 - Math.min(MAX_WALLPAPER_STRENGTH, Math.max(MIN_WALLPAPER_STRENGTH, strength));
  for (const [token, variable] of SEE_THROUGH_TOKENS) {
    const solid = computed.getPropertyValue(token).trim();
    if (solid !== "") {
      root.style.setProperty(variable, `color-mix(in srgb, ${solid} ${opacity}%, transparent)`);
    }
  }
  // A dimmed video fades toward the theme's own background, not toward a transparent window.
  const canvas = computed.getPropertyValue("--background").trim();
  if (canvas !== "") root.style.setProperty("--wallpaper-canvas", canvas);
  root.dataset.wallpaper = behind;
}

function render(): void {
  renderQueued = false;
  // Themes can paint before the body exists; startLiveWallpaper renders again once it does.
  if (typeof document === "undefined" || !document.body) return;
  const root = document.documentElement;
  const settings = readLiveWallpaperSettings();
  const media = wallpaperMedia(settings);
  if (media === null) {
    mediaElement?.remove();
    mediaElement = null;
    if (settings.source === "window" && supportsSeeThroughWindow()) {
      applySeeThrough(root, settings.strength, "window");
      syncAgentActivity(root, settings);
    } else {
      clearSeeThrough(root);
      syncAgentActivity(root, null);
    }
    return;
  }
  const wantsImage = media.kind === "image";
  if (mediaElement === null || mediaElement instanceof HTMLImageElement !== wantsImage) {
    mediaElement?.remove();
    mediaElement = createMediaElement(media.kind);
    document.body.prepend(mediaElement);
  }
  if (mediaElement.getAttribute("src") !== media.url) mediaElement.setAttribute("src", media.url);
  applySeeThrough(root, settings.strength, "video");
  syncAgentActivity(root, settings);
  syncPlayback();
}

// Theme changes toggle the dark class and theme variables in the same task, so read colors after.
function scheduleRender(): void {
  if (renderQueued || typeof document === "undefined") return;
  renderQueued = true;
  queueMicrotask(render);
}

/** Called whenever a theme's colors are applied, so the see-through panels follow them. */
export function applyLiveWallpaperTheme(themeId: string | undefined): void {
  appliedThemeId = themeId;
  scheduleRender();
}

/** Called whenever what the agents are doing changes. */
export function setWallpaperAgentActivity(activity: AgentActivity): void {
  if (activity === agentActivity) return;
  agentActivity = activity;
  scheduleRender();
}

/** Runs for the life of the page. Playback pauses while the window is hidden or, if set, unfocused. */
export function startLiveWallpaper(): void {
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  subscribeLocalStorageKey(LIVE_WALLPAPER_STORAGE_KEY, scheduleRender);
  document.addEventListener("visibilitychange", syncPlayback);
  window.addEventListener("focus", syncPlayback);
  window.addEventListener("blur", syncPlayback);
  reducedMotion.addEventListener("change", syncPlayback);
  runStoreRequest<unknown>("readonly", (store) => store.get(CUSTOM_VIDEO_KEY)).then(
    (stored) => {
      if (isStoredVideo(stored)) showCustomVideo(stored);
    },
    (error: unknown) => console.error("[WALLPAPER] Could not load the custom wallpaper.", error),
  );
  scheduleRender();
}
