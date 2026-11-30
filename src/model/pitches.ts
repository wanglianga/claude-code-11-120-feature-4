/** 音名目录：C3 至 C6，覆盖单升/单降；声音只由半音编号决定 */

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/** C3 的半音编号（MIDI：C-1=0，故 C3=48） */
export const MIDI_C3 = 48;
/** C6 的半音编号（含） */
export const MIDI_C6 = 84;
/** A4 参考音 */
export const MIDI_A4 = 69;
export const REF_FREQ = 440;

export interface PitchInfo {
  /** 半音编号 */
  midi: number;
  /** 升号体系音名，如 C#4 */
  sharpName: string;
  /** 降号体系音名，如 Db4 */
  flatName: string;
  /** 八度号（科学音高记法） */
  octave: number;
  /** 频率（Hz），由半音编号唯一决定 */
  frequency: number;
}

/** 频率公式：440 × 2^((半音编号-69)/12) */
export function midiToFrequency(midi: number): number {
  return REF_FREQ * Math.pow(2, (midi - MIDI_A4) / 12);
}

function octaveOf(midi: number): number {
  return Math.floor(midi / 12) - 1;
}

/** 半音编号 -> 音名信息（目录范围内） */
export function pitchInfo(midi: number): PitchInfo {
  const pc = ((midi % 12) + 12) % 12;
  const octave = octaveOf(midi);
  return {
    midi,
    sharpName: `${SHARP_NAMES[pc]}${octave}`,
    flatName: `${FLAT_NAMES[pc]}${octave}`,
    octave,
    frequency: midiToFrequency(midi),
  };
}

/** 音名 -> 半音编号（支持 #/b 与八度，如 "C#4"、"Db4"、"A4"），找不到返回 null */
export function nameToMidi(name: string): number | null {
  const m = /^\s*([A-Ga-g])([#b]?)(-?\d+)\s*$/.exec(name);
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const acc = m[2];
  const octave = parseInt(m[3], 10);
  const letterIndex = SHARP_NAMES.findIndex((n) => n.startsWith(letter) && n.length === 1);
  let pc = letterIndex;
  if (acc === '#') pc += 1;
  if (acc === 'b') pc -= 1;
  pc = ((pc % 12) + 12) % 12;
  return (octave + 1) * 12 + pc;
}

/** 目录内全部半音（C3..C6，含全部单升单降共 37 个） */
export const PITCH_CATALOG: PitchInfo[] = (() => {
  const list: PitchInfo[] = [];
  for (let midi = MIDI_C3; midi <= MIDI_C6; midi++) list.push(pitchInfo(midi));
  return list;
})();

export function isInCatalog(midi: number): boolean {
  return Number.isInteger(midi) && midi >= MIDI_C3 && midi <= MIDI_C6;
}
