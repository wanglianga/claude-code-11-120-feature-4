import { describe, expect, it } from 'vitest';
import { MIDI_A4, MIDI_C3, MIDI_C6, PITCH_CATALOG, midiToFrequency, nameToMidi, pitchInfo } from './pitches';

describe('音名目录与频率', () => {
  it('目录覆盖 C3(48) 至 C6(84)，共 37 个半音（含单升单降）', () => {
    expect(PITCH_CATALOG[0].midi).toBe(MIDI_C3);
    expect(PITCH_CATALOG[PITCH_CATALOG.length - 1].midi).toBe(MIDI_C6);
    expect(PITCH_CATALOG).toHaveLength(37);
  });

  it('A4=69 频率恰为 440，频率只由半音编号决定', () => {
    expect(midiToFrequency(MIDI_A4)).toBeCloseTo(440, 6);
    expect(midiToFrequency(69 + 12)).toBeCloseTo(880, 6);
    expect(midiToFrequency(57)).toBeCloseTo(440 * Math.pow(2, (57 - 69) / 12), 9);
  });

  it('升/降同音异名与编号互转', () => {
    expect(pitchInfo(61).sharpName).toBe('C#4');
    expect(pitchInfo(61).flatName).toBe('Db4');
    expect(nameToMidi('C#4')).toBe(61);
    expect(nameToMidi('Db4')).toBe(61);
    expect(nameToMidi('A4')).toBe(69);
    expect(nameToMidi('C3')).toBe(48);
    expect(nameToMidi('C6')).toBe(84);
  });
});
