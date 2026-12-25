import { useEffect, useId, useRef, useState } from 'react';
import { shortcutChord, shortcutGroups, shortcutLabel, useShortcuts } from '../state/shortcuts';
import { IconKey } from './ui/IconKey';
import { TactileButton } from './ui/TactileButton';

type Action = (typeof shortcutGroups)[number]['commands'][number][0];

export function ShortcutSettings() {
  const { binding, rebind, reset, open, setOpen } = useShortcuts();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [recording, setRecording] = useState<Action>();
  const [conflict, setConflict] = useState('');

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  const stopRecording = () => {
    setRecording(undefined);
    setConflict('');
  };

  return (
    <>
      <IconKey size="xs" icon="keyboard" label="快捷键设置" onClick={() => setOpen(true)} />
      <dialog ref={dialog} className="shortcut-dialog outer-hardware-dialog" aria-labelledby={title} onClose={() => { stopRecording(); setOpen(false); }}>
        <div className="outer-dialog-head">
          <strong id={title} className="outer-dialog-title">SHORTCUTS</strong>
          <button
            type="button"
            className="outer-esc-key"
            aria-label="关闭快捷键设置"
            data-control-tooltip="关闭快捷键设置 (Esc)"
            onClick={() => setOpen(false)}
          >
            ESC
          </button>
        </div>
        <div className="shortcut-body">
          <p className="shortcut-hint">点击按键即可重新录制；录制时按 <kbd className="outer-inline-kbd">Backspace</kbd> 清除，按 <kbd className="outer-inline-kbd">Esc</kbd> 取消。</p>
          {recording && conflict && <p className="shortcut-conflict" role="alert">{conflict}</p>}
          {shortcutGroups.map(group => (
            <section key={group.label} className="shortcut-group" aria-label={group.label}>
              <h3>{group.label}</h3>
              {group.commands.map(([id, label]) => {
                const isRecording = recording === id;
                const chordText = shortcutLabel(binding(id));
                return (
                  <div className="shortcut-row" key={id}>
                    <span className="shortcut-row-label">{label}</span>
                    <button
                      type="button"
                      className={isRecording ? 'shortcut-keycap recording' : 'shortcut-keycap'}
                      aria-label={`修改快捷键：${label}`}
                      onClick={() => { setRecording(id); setConflict(''); }}
                      onBlur={() => { if (isRecording) stopRecording(); }}
                      onKeyDown={event => {
                        if (!isRecording || event.key === 'Tab') return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (event.key === 'Escape') { stopRecording(); return; }
                        const chord = event.key === 'Backspace' ? '' : shortcutChord(event);
                        if (event.key !== 'Backspace' && !chord) return;
                        const error = rebind(id, chord);
                        if (error) setConflict(error);
                        else stopRecording();
                      }}
                    >
                      {isRecording ? '按下快捷键…' : (chordText || '未绑定')}
                    </button>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
        <div className="shortcut-footer outer-dialog-foot">
          <TactileButton size="sm" variant="ghost" title="恢复所有快捷键为出厂默认" onClick={() => { reset(); stopRecording(); }}>恢复默认</TactileButton>
          <TactileButton size="sm" variant="accent" onClick={() => setOpen(false)}>完成</TactileButton>
        </div>
      </dialog>
    </>
  );
}
