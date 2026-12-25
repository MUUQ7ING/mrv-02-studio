import { TrackDetailsCover } from './TrackDetailsCover';
import { IconKey } from './ui/IconKey';
import { useStudioStore } from '../state/useStudioStore';

export function TrackDeleteKey() {
  const { activeIdx, deleteSong } = useStudioStore();
  return (
    <IconKey
      icon="trash"
      label="删除此曲"
      variant="danger"
      size="xs"
      data-testid="meta-delete-btn"
      onClick={() => deleteSong(activeIdx)}
    />
  );
}

export function TrackMetaFields({ testId }: { testId?: string } = {}) {
  const { activeSong, updateActiveSongField } = useStudioStore();
  if (!activeSong) return null;

  return (
    <div className="track-metadata" data-testid={testId}>
      <div className="cover-row">
        <div className="cover-box">
          <TrackDetailsCover song={activeSong} />
        </div>
        <div className="track-meta-primary">
          {(['title', 'artist', 'album'] as const).map((field) => (
            <label className="field" key={field}>
              <span className="field-label">{field.toUpperCase()}</span>
              <input
                type="text"
                className="te-input"
                data-testid={`meta-${field}-input`}
                value={activeSong[field] || ''}
                onChange={(e) => updateActiveSongField(field, e.target.value)}
              />
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

export const TrackDetailsFields = TrackMetaFields;
