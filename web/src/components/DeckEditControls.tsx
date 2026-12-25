import { shortcutAria, shortcutLabel, useShortcuts } from '../state/shortcuts';
import { Redo2, Undo2 } from 'lucide-react';
import { useEditorSave } from '../state/editorSave';
import { Segmented } from './ui/Segmented';
import { TactileButton } from './ui/TactileButton';

export function EditModeSwitch({
  fullEdit,
  onFullEditChange,
}: {
  fullEdit: boolean;
  onFullEditChange: (fullEdit: boolean) => void;
}) {
  const { binding } = useShortcuts();
  const modeShortcut = binding('mode');
  const modeHint = modeShortcut ? ` · ${shortcutLabel(modeShortcut)}` : '';

  return (
    <Segmented
      className="edit-mode-keys"
      size="m"
      value={fullEdit ? 'sequence' : 'track'}
      onChange={mode => onFullEditChange(mode === 'sequence')}
      options={[
        { value: 'track', label: 'Track Edit', tooltip: `单曲剪辑模式${modeHint}`, icon: 'sliders', testId: 'mode-track' },
        { value: 'sequence', label: 'Sequence Edit', tooltip: `全片串联模式${modeHint}`, icon: 'layout', testId: 'mode-sequence' },
      ]}
    />
  );
}

export function DeckHistoryControls() {
  const { binding } = useShortcuts();
  const undoShortcut = binding('undo');
  const redoShortcut = binding('redo');
  const { canUndo, canRedo, undo, redo } = useEditorSave();

  return (
    <div className="deck-history" role="group" aria-label="History">
      <TactileButton
        className="icon-key"
        data-testid="undo-btn"
        aria-label="撤销"
        aria-keyshortcuts={shortcutAria(undoShortcut)}
        title={undoShortcut ? `撤销 · ${shortcutLabel(undoShortcut)}` : '撤销'}
        disabled={!canUndo}
        onClick={undo}
      >
        <Undo2 size={16} strokeWidth={2} aria-hidden="true" />
      </TactileButton>

      <TactileButton
        className="icon-key"
        data-testid="redo-btn"
        aria-label="重做"
        aria-keyshortcuts={shortcutAria(redoShortcut)}
        title={redoShortcut ? `重做 · ${shortcutLabel(redoShortcut)}` : '重做'}
        disabled={!canRedo}
        onClick={redo}
      >
        <Redo2 size={16} strokeWidth={2} aria-hidden="true" />
      </TactileButton>
    </div>
  );
}
