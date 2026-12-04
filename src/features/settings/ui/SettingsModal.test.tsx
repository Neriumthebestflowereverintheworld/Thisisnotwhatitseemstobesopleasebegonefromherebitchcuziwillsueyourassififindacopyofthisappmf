import React, { act } from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRoot, Root } from "react-dom/client";
import SettingsModal from "./SettingsModal";
import { useModalStore } from "@/features/library/store/modalStore";
import { createTranslatorSync } from "@/languages";

// StorageTab imports lottie-web, whose player touches a canvas getContext()
// that jsdom does not implement. The animation never starts under test.
vi.mock("lottie-web", () => ({
  default: {
    loadAnimation: () => ({ destroy: () => {}, setSpeed: () => {}, pause: () => {} }),
  },
}));

const tEn = createTranslatorSync("en");

const CATEGORY_TITLES = [
  tEn("settings.categories.playback.title"),
  tEn("settings.categories.appearance.title"),
  tEn("settings.categories.overlay.title"),
  tEn("settings.categories.storage.title"),
  tEn("settings.categories.about.title"),
];

const CONNECTIONS_TITLE = tEn("settings.categories.connections.title");

let container: HTMLDivElement;
let root: Root;

const text = (el: Element | null | undefined) =>
  (el?.textContent ?? "").replace(/\s+/g, " ").trim();

const bodyText = () => text(document.body);

const buttons = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"));

const buttonIncluding = (needle: string) =>
  buttons().find((btn) => text(btn).includes(needle));

const buttonByAria = (label: string) =>
  document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

const click = async (el: Element | null | undefined, what: string) => {
  if (!el) throw new Error(`missing element to click: ${what}`);
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

const typeIntoSettingsSearch = async (value: string) => {
  const input = document.body.querySelector<HTMLInputElement>(
    `input[placeholder="${tEn("settings.search_placeholder")}"]`,
  );
  if (!input) throw new Error("settings search input not found");
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("SettingsModal two-level menus", () => {
  beforeEach(() => {
    if (!window.matchMedia) {
      window.matchMedia = ((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useModalStore.setState({ settingsOpen: true });
    delete (window as { NeritiumAndroid?: unknown }).NeritiumAndroid;
    delete (window as { neritiumElectron?: unknown }).neritiumElectron;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.parentNode?.removeChild(container);
    useModalStore.setState({ settingsOpen: false });
    delete (window as { NeritiumAndroid?: unknown }).NeritiumAndroid;
    delete (window as { neritiumElectron?: unknown }).neritiumElectron;
    vi.restoreAllMocks();
  });

  it("shows grouped category menus instead of every tab at once", async () => {
    await act(async () => {
      root.render(<SettingsModal />);
    });

    for (const title of CATEGORY_TITLES) {
      expect(buttonIncluding(title), `category menu row for "${title}"`).toBeTruthy();
    }

    // no setting rows and no section content on the top level
    expect(bodyText()).not.toContain(tEn("settings.autoplay_similar.title"));
    expect(bodyText()).not.toContain(tEn("settings.sleep_timer.title"));

    // search + account footer live on the menu screen
    expect(document.body.querySelector(`input[placeholder="${tEn("settings.search_placeholder")}"]`)).toBeTruthy();
    expect(buttonByAria(tEn("settings.profile.sign_out"))).toBeTruthy();

    // the support link stays available (there is no public documentation link)
    expect(buttonIncluding(tEn("settings.support"))).toBeTruthy();
  });

  it("opens one category in its own screen and returns with back", async () => {
    await act(async () => {
      root.render(<SettingsModal />);
    });

    await click(buttonIncluding(CATEGORY_TITLES[0]), "Playback & Audio category");

    // category header + its stacked sections
    expect(text(document.body.querySelector("h3"))).toBe(CATEGORY_TITLES[0]);
    expect(bodyText()).toContain(tEn("settings.tabs.playback"));
    expect(bodyText()).toContain(tEn("settings.audio.title"));

    // other menus are not on screen next to it
    expect(bodyText()).not.toContain(CATEGORY_TITLES[1]);
    expect(bodyText()).not.toContain(CATEGORY_TITLES[3]);

    // account footer belongs to the menu screen only
    expect(buttonByAria(tEn("settings.profile.sign_out"))).toBeNull();

    await click(buttonByAria(tEn("common.back")), "back button");

    expect(bodyText()).toContain(CATEGORY_TITLES[1]);
    expect(bodyText()).toContain(CATEGORY_TITLES[3]);
    expect(buttonByAria(tEn("settings.profile.sign_out"))).toBeTruthy();
    expect(bodyText()).not.toContain(tEn("settings.autoplay_similar.title"));
  });

  it("offers Spotify and Google account import when the desktop OAuth bridges exist", async () => {
    (window as { neritiumElectron?: unknown }).neritiumElectron = {
      spotifyConnect: () => Promise.resolve({ ok: false, error: "cancelled" }),
      googleConnect: () => Promise.resolve({ ok: false, error: "cancelled" }),
    };

    await act(async () => {
      root.render(<SettingsModal />);
    });

    await click(buttonIncluding(CONNECTIONS_TITLE), "Connections category");

    expect(bodyText()).toContain(tEn("settings.tabs.spotify"));
    expect(bodyText()).toContain(tEn("settings.spotify.account.title"));
    expect(buttonIncluding(tEn("settings.spotify.connect"))).toBeTruthy();
    expect(bodyText()).toContain(tEn("settings.tabs.youtube"));
    expect(bodyText()).toContain(tEn("settings.youtube.account.title"));
    expect(buttonIncluding(tEn("settings.youtube.connect"))).toBeTruthy();
  });

  it("hides the account imports when no desktop bridge is installed", async () => {
    await act(async () => {
      root.render(<SettingsModal />);
    });

    await click(buttonIncluding(CONNECTIONS_TITLE), "Connections category");

    expect(bodyText()).not.toContain(tEn("settings.spotify.account.title"));
    expect(bodyText()).not.toContain(tEn("settings.youtube.account.title"));
    expect(bodyText()).not.toContain(tEn("settings.tabs.youtube"));
    // Discord and Last.fm stay: they do not need the OAuth bridge.
    expect(bodyText()).toContain(tEn("settings.tabs.discord"));
    expect(bodyText()).toContain(tEn("settings.tabs.lastfm"));
  });

  it("offers Google account import when only the Google bridge exists", async () => {
    (window as { neritiumElectron?: unknown }).neritiumElectron = {
      googleConnect: () => Promise.resolve({ ok: false, error: "cancelled" }),
    };

    await act(async () => {
      root.render(<SettingsModal />);
    });

    await click(buttonIncluding(CONNECTIONS_TITLE), "Connections category");

    expect(bodyText()).toContain(tEn("settings.tabs.youtube"));
    expect(buttonIncluding(tEn("settings.youtube.connect"))).toBeTruthy();
    expect(bodyText()).not.toContain(tEn("settings.spotify.account.title"));
  });

  it("leaves the desktop-only overlay category out on Android", async () => {    (window as { NeritiumAndroid?: unknown }).NeritiumAndroid = {};

    await act(async () => {
      root.render(<SettingsModal />);
    });

    expect(bodyText()).not.toContain(tEn("settings.categories.overlay.title"));
    expect(bodyText()).toContain(CATEGORY_TITLES[0]);
    expect(bodyText()).toContain(CATEGORY_TITLES[3]);
  });

  it("keeps Discord under Connections on Android, out of the overlay category", async () => {
    // Android always installs the compatibility shim (main.tsx), which is what
    // exposes the discord* methods; simulate both halves of the host here.
    (window as { NeritiumAndroid?: unknown }).NeritiumAndroid = {};
    (window as { neritiumElectron?: unknown }).neritiumElectron = {
      discordUpdateState: () => {},
    };

    await act(async () => {
      root.render(<SettingsModal />);
    });

    // Connections carries the Discord section; the floating overlay category
    // is desktop-only and does not render on Android at all.
    expect(bodyText()).not.toContain(tEn("settings.categories.overlay.title"));
    await click(buttonIncluding(CONNECTIONS_TITLE), "connections category");

    // Discord rows render; the desktop-only floating-overlay controls do not.
    expect(bodyText()).toContain(tEn("settings.discord.enable.title"));
    expect(bodyText()).toContain(tEn("settings.discord.show_artwork.title"));
    expect(bodyText()).not.toContain(tEn("settings.overlay.enabled.title"));
    expect(bodyText()).not.toContain(tEn("settings.overlay.position.title"));
  });

  it("searches across sections, then filters rows inside the opened one", async () => {
    await act(async () => {
      root.render(<SettingsModal />);
    });

    await typeIntoSettingsSearch(tEn("settings.sleep_timer.title"));

    // top level collapses to matching sections only
    expect(bodyText()).not.toContain(CATEGORY_TITLES[1]);
    expect(bodyText()).not.toContain(CATEGORY_TITLES[3]);
    expect(bodyText()).toContain(CATEGORY_TITLES[0]);
    expect(bodyText()).not.toContain(tEn("settings.sleep_timer.title"));

    await click(buttonIncluding(CATEGORY_TITLES[0]), "playback search result");

    // inside the category only the matching section/rows remain
    expect(bodyText()).toContain(tEn("settings.sleep_timer.title"));
    expect(bodyText()).not.toContain(tEn("settings.track_double_click.title"));
    expect(bodyText()).not.toContain(tEn("settings.storage.usage_title"));
  });
});
