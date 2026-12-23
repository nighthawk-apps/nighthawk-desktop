import chat from "../assets/sounds/sound_chat.wav";
import connected from "../assets/sounds/sound_connected.wav";
import sent from "../assets/sounds/sound_sent.wav";
import receive from "../assets/sounds/sound_receive.wav";

/** Own sounds, CC0, made by scripts/make-sounds.py. Each one is a part of the same four notes. */
const files = { chat, connected, sent, receive } as const;

export type NighthawkSound = keyof typeof files;

const ENABLED_KEY = "nighthawk-sounds-enabled";

let current: HTMLAudioElement | null = null;

/** Missing key means on. */
export function soundsEnabled(): boolean {
  if (typeof localStorage === "undefined") return true;
  return localStorage.getItem(ENABLED_KEY) !== "0";
}

export function setSoundsEnabled(enabled: boolean) {
  localStorage.setItem(ENABLED_KEY, enabled ? "1" : "0");
}

export function playNighthawkSound(name: NighthawkSound) {
  if (!soundsEnabled()) return;
  current?.pause();
  const audio = new Audio(files[name]);
  current = audio;
  audio.volume = 0.8;
  void audio.play().catch(() => undefined);
}
