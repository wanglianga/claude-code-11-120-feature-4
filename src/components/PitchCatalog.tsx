/** 音名目录与半音编号对照（C3 至 C6，含单升单降） */

import { useMemo, useState } from 'react';
import { PITCH_CATALOG, midiToFrequency } from '../model/pitches';

interface Props {
  selected: number[];
  onToggle: (midi: number) => void;
}

export function PitchCatalog({ selected, onToggle }: Props) {
  const [filter, setFilter] = useState('');
  const rows = useMemo(
    () =>
      PITCH_CATALOG.filter(
        (p) =>
          !filter ||
          p.sharpName.toLowerCase().includes(filter.toLowerCase()) ||
          p.flatName.toLowerCase().includes(filter.toLowerCase()) ||
          String(p.midi) === filter,
      ),
    [filter],
  );
  const sel = new Set(selected);
  return (
    <div className="catalog">
      <input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="筛选音名/编号，如 C#4、61"
        aria-label="筛选音名"
      />
      <div className="catalog-grid">
        {rows.map((p) => (
          <button
            key={p.midi}
            type="button"
            className={`pitch-chip${sel.has(p.midi) ? ' selected' : ''}`}
            onClick={() => onToggle(p.midi)}
            title={`频率 ${midiToFrequency(p.midi).toFixed(2)} Hz`}
          >
            <span className="pitch-name">{p.sharpName}</span>
            <span className="pitch-alt">{p.flatName}</span>
            <span className="pitch-midi">{p.midi}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
