import { createElement, useEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEmbedAudio } from "./useEmbedAudio";
import type { Track } from "@/lib/music";

type EmbedAudio = ReturnType<typeof useEmbedAudio>;

let paused = true;
let originalPaused: PropertyDescriptor | undefined;

function makeTrack(id: string): Track {
  return {
    id,
    url: `https://example.com/${id}.mp3`,
    title: id,
    artist: "Artist",
    pubkey: "",
    kind: "music",
    topics: [],
    createdAt: 1,
  };
}

function renderPlayer(initialTracks: Track[]) {
  let latest: EmbedAudio | undefined;

  function Harness({ tracks }: { tracks: Track[] }) {
    const value = useEmbedAudio(tracks);
    useEffect(() => {
      latest = value;
    });
    return createElement("audio", { ref: value.audioRef });
  }

  const view = render(createElement(Harness, { tracks: initialTracks }));
  const getValue = () => {
    if (!latest) throw new Error("Hook did not render");
    return latest;
  };

  return {
    get value() {
      return getValue();
    },
    audio() {
      const element = document.querySelector("audio");
      if (!element) throw new Error("Audio element not found");
      return element;
    },
    update(tracks: Track[]) {
      view.rerender(createElement(Harness, { tracks }));
    },
    unmount: view.unmount,
  };
}

beforeEach(() => {
  paused = true;
  originalPaused = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "paused");
  Object.defineProperty(HTMLMediaElement.prototype, "paused", {
    configurable: true,
    get() {
      return paused;
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    paused = true;
    this.dispatchEvent(new Event("pause"));
  });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalPaused) {
    Object.defineProperty(HTMLMediaElement.prototype, "paused", originalPaused);
  } else {
    Reflect.deleteProperty(HTMLMediaElement.prototype, "paused");
  }
});

describe("useEmbedAudio", () => {
  it("keeps the current source when the track array is rebuilt", () => {
    const player = renderPlayer([makeTrack("a"), makeTrack("b")]);
    const audio = player.audio();

    act(() => player.value.togglePlay());
    const sourceBefore = audio.getAttribute("src");

    player.update([makeTrack("a"), makeTrack("b")]);

    expect(player.value.current?.id).toBe("a");
    expect(player.value.index).toBe(0);
    expect(audio.getAttribute("src")).toBe(sourceBefore);
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    expect(audio.paused).toBe(false);
  });

  it("follows the current track when the list changes ahead of it", () => {
    const player = renderPlayer([makeTrack("a"), makeTrack("b")]);

    act(() => player.value.togglePlay());
    expect(player.value.index).toBe(0);

    player.update([makeTrack("x"), makeTrack("a"), makeTrack("b")]);

    expect(player.value.index).toBe(1);
    expect(player.value.current?.id).toBe("a");
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    expect(player.audio().paused).toBe(false);
  });

  it("toggles playback when selecting a duplicate-source row", () => {
    const player = renderPlayer([makeTrack("a"), makeTrack("b"), makeTrack("a")]);
    const audio = player.audio();

    act(() => player.value.selectTrack(2));

    expect(player.value.index).toBe(2);
    expect(player.value.isPlaying).toBe(true);
    expect(audio.paused).toBe(false);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();

    act(() => player.value.selectTrack(2));

    expect(player.value.index).toBe(2);
    expect(player.value.isPlaying).toBe(false);
    expect(audio.paused).toBe(true);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
  });

  it("stops playback when the list is emptied", () => {
    const player = renderPlayer([makeTrack("a")]);
    const audio = player.audio();

    act(() => player.value.togglePlay());
    expect(audio.paused).toBe(false);

    player.update([]);

    expect(player.value.current).toBeUndefined();
    expect(player.value.isPlaying).toBe(false);
    expect(audio.paused).toBe(true);
    expect(audio.hasAttribute("src")).toBe(false);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });
});
