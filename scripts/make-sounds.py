#!/usr/bin/env python3
"""Nighthawk sounds, computed from sine waves only. No samples, no third-party material. CC0-1.0.

One motif, D5 A5 E6 B5 (rising fifths, then a step back), is the family. Every event uses a part of it.
Usage: make-sounds.py OUTPUT_DIR
"""
import math, pathlib, struct, sys, wave

SR = 44100
D5, A5, B5, D6, E6, FS6, A6 = 587.33, 880.0, 987.77, 1174.66, 1318.51, 1479.98, 1760.0

def note(buf, at, freq, length, gain=1.0, glide=0.0, shimmer=0.0):
    """A soft glass tone: quick rounded attack, natural decay, overtones that fade first."""
    start, count, phase = int(at * SR), int(length * SR), 0.0
    for i in range(count):
        if start + i >= len(buf): break
        t = i / SR
        phase += 2 * math.pi * freq * (1 - glide * math.exp(-t * 45)) / SR
        attack = 0.5 - 0.5 * math.cos(math.pi * min(1.0, t / 0.008))
        release = 0.5 - 0.5 * math.cos(math.pi * min(1.0, (count - i) / (0.03 * SR)))
        k = 5.0 / length
        tone = (math.sin(phase) * math.exp(-t * k)
                + 0.28 * math.sin(2 * phase) * math.exp(-t * k * 2)
                + 0.10 * math.sin(3 * phase) * math.exp(-t * k * 3.5)
                + shimmer * math.sin(phase * 1.004) * math.exp(-t * k * 0.8))
        buf[start + i] += gain * attack * release * tone

def room(buf, amount=0.16):
    """Three quiet echoes give a little night air."""
    dry = buf[:]
    for delay, g in ((0.061, 1.0), (0.097, 0.7), (0.149, 0.45)):
        d = int(delay * SR)
        for i in range(d, len(buf)): buf[i] += amount * g * dry[i - d]

def save(path, length, peak, notes):
    buf = [0.0] * int(length * SR)
    for n in notes: note(buf, *n[:4], **(n[4] if len(n) > 4 else {}))
    room(buf)
    fade = int(0.02 * SR)
    for i in range(fade): buf[-1 - i] *= i / fade
    scale = 10 ** (peak / 20) * 32767 / max(abs(v) for v in buf)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes(b"".join(struct.pack("<h", round(v * scale)) for v in buf))

def main():
    out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    g = {"glide": 0.06}  # the small upward chirp of a night bird
    motif = [(D5, 0.0), (A5, 0.16), (E6, 0.32), (B5, 0.56)]
    # name, seconds, peak dB, notes
    save(out / "sound_chat.wav", 0.42, -9, [(0, A5, .22, .8, g), (.075, E6, .30, .9, g)])
    save(out / "sound_connected.wav", 0.75, -10, [(0, D5, .4, .8), (.11, A5, .5, .9)])
    save(out / "sound_sent.wav", 0.85, -8, [(0, D5, .3, .7, g), (.09, A5, .35, .8, g), (.18, E6, .55, .9, g)])
    save(out / "sound_receive.wav", 1.05, -7, [(0, E6, .35, .8, g), (.11, B5, .4, .8), (.24, D6, .45, .8), (.37, A6, .6, .7)])
    save(out / "sound_ring_audio.wav", 3.0, -4,
         [(t, f, .6, .9, g) for f, t in motif] + [(1.2 + t, f, .6, .55, g) for f, t in motif])
    # Same call, brighter: a second voice answers above it.
    save(out / "sound_ring_video.wav", 3.0, -4,
         [(t, f, .55, .8, dict(g, shimmer=.25)) for f, t in motif]
         + [(.08 + t, f, .4, .4) for f, t in ((A5, 0), (E6, .16), (A6, .32), (FS6, .56))]
         + [(1.2 + t, f, .55, .5, g) for f, t in motif])

if __name__ == "__main__": main()
