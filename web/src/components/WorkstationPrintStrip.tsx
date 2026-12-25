import { Fragment } from 'react';
import { isPublicDemo } from '../api/publicDemo';
import { useEditorSave } from '../state/editorSave';
import { useStudioStatus, useStudioStore } from '../state/useStudioStore';

const saveLabels = {
  saved: '已保存',
  dirty: '有未保存的修改，点击保存',
  saving: '正在保存',
  error: '保存失败，点击重试',
};

export function WorkstationPrintStrip() {
  const { save, hasDrafts } = useEditorSave();
  const status = useStudioStatus();
  const { dirty, isSaving, saveState, missingCount, playlist } = useStudioStore();
  let saveIndicator: keyof typeof saveLabels = 'saved';
  if (isSaving) saveIndicator = 'saving';
  else if (saveState === 'error') saveIndicator = 'error';
  else if (dirty || hasDrafts || saveState === 'dirty') saveIndicator = 'dirty';

  const labels = isPublicDemo ? [] : [
    { name: 'MEDIA', active: missingCount > 0 },
    { name: 'NORM', active: playlist.songs.some(song => song.has_file && !song.has_normalized) },
    { name: 'EXPORT', active: status.is_rendering, renderSignal: true },
  ];

  return (
    <div className="workstation-print-bay">
      <div className="workstation-print-strip" data-testid="workstation-print-strip">
        <span className="print-mark" aria-hidden="true" />
        <div className="print-labels">
          <button
            type="button"
            className="print-status print-save"
            data-testid="print-save"
            data-active={saveIndicator !== 'saved'}
            data-save-state={saveIndicator}
            aria-label={`保存 · ${saveLabels[saveIndicator]}`}
            aria-busy={isSaving}
            title={saveLabels[saveIndicator]}
            disabled={saveIndicator === 'saved' || isSaving}
            onClick={() => void save()}
          >
            SAVE
          </button>
          <span className="print-save-announcement" role="status">{saveLabels[saveIndicator]}</span>
          {labels.map(({ name, active, renderSignal }) => (
            <Fragment key={name}>
              <span className="print-hatch" aria-hidden="true" />
              <span className="print-status" data-testid={`print-${name.toLowerCase()}`} data-active={active} data-render-signal={renderSignal} aria-hidden="true">{name}</span>
            </Fragment>
          ))}
        </div>
        <span className="print-dot-grille" aria-hidden="true" />
      </div>
    </div>
  );
}
