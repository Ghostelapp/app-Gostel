#!/usr/bin/env python3
"""Validate shared, user-provided notification audio before packaging mobile builds."""
from pathlib import Path
import hashlib
import json
import math
import struct
import wave

root = Path(__file__).resolve().parents[1] / 'frontend'
for name in ('message.wav', 'notification.wav', 'ringtone.wav'):
    source = root / 'assets/audio' / name
    with wave.open(str(source), 'rb') as sound:
        assert sound.getcomptype() == 'NONE', f'{name}: expected PCM'
        assert sound.getsampwidth() == 2, f'{name}: expected 16-bit samples'
        assert sound.getnchannels() in (1, 2)
        duration = sound.getnframes() / sound.getframerate()
        assert 0 < duration < 30, f'{name}: exceeds Apple notification sound limit'
        data = sound.readframes(sound.getnframes())
        samples = struct.unpack('<' + 'h' * (len(data) // 2), data)
        peak = max(map(abs, samples)) / 32768
        rms = math.sqrt(sum(x * x for x in samples) / len(samples)) / 32768
        assert 0.001 < peak < 1, f'{name}: silent or clipped audio'
    for native in (root / 'android/app/src/main/res/raw', root / 'ios/ghostelapp'):
        if native.exists():
            assert (native / name).read_bytes() == source.read_bytes(), f'{native / name}: stale native resource'
    print(json.dumps({'sound': name, 'duration_seconds': round(duration, 2),
                      'peak': round(peak, 4), 'rms': round(rms, 4),
                      'sha256': hashlib.sha256(source.read_bytes()).hexdigest()}))
