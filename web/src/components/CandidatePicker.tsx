import { useState, type ReactNode } from 'react';
import { SafeImage } from './ui/SafeImage';

export interface CandidateSummary {
  id: string;
  title: string;
  image?: string;
  caption: string;
  detail: string;
  badge?: string;
}

export function CandidatePicker<T>({
  items, summarize, label, kind, selection, rowTestId, detailImage, actions,
}: {
  items: T[];
  summarize: (item: T) => CandidateSummary;
  label: string;
  kind: 'video' | 'music';
  selection?: { id?: string; onChange: (id: string) => void };
  rowTestId?: (index: number) => string;
  detailImage?: (item: T) => ReactNode;
  actions: (item: T) => ReactNode;
}) {
  const [pickedId, setPickedId] = useState<string>();
  const entries = items.map(item => ({ item, ...summarize(item) }));
  const selectedId = selection ? selection.id : pickedId;
  const selected = entries.find(entry => entry.id === selectedId) ?? entries[0];
  if (!selected) return null;
  const image = (entry: CandidateSummary, alt = '') => (
    <SafeImage
      src={entry.image}
      alt={alt}
      fallback={<span className="mono">{entry.badge || '—'}</span>}
    />
  );

  return (
    <div className="candidate-picker" data-kind={kind}>
      <ul className="candidate-list" aria-label={label}>
        {entries.map((entry, index) => (
          <li key={entry.id}>
            <button
              type="button"
              className="candidate-row"
              aria-pressed={entry.id === selected.id}
              data-testid={rowTestId?.(index)}
              onClick={() => (selection?.onChange ?? setPickedId)(entry.id)}
            >
              <span className="candidate-thumbnail" aria-hidden="true">{image(entry)}</span>
              <span className="candidate-copy">
                <strong>{entry.title}</strong>
                <span>{entry.caption}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="candidate-detail" data-testid={`${kind}-candidate-detail`}>
        <div className="candidate-detail-content">
          <span className="candidate-thumbnail">{detailImage?.(selected.item) ?? image(selected, `${selected.title} 缩略图`)}</span>
          <div className="candidate-copy">
            <strong>{selected.title}</strong>
            <span>{selected.detail}</span>
          </div>
        </div>
        <div className="candidate-actions">{actions(selected.item)}</div>
      </div>
    </div>
  );
}
