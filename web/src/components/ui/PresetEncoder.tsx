import type { ReactNode } from 'react';
import { FxMenuReadout } from './FxMenuReadout';
import { RotaryKnob } from './RotaryKnob';

export function PresetEncoder<T extends string>({ label, tone, status, options, value, preview, testId, action, onBrowse, onConfirm, onCancel }: {
  label: string;
  tone: 'blue' | 'orange';
  status: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  preview?: T;
  testId: string;
  action?: ReactNode;
  onBrowse: (value: T) => void;
  onConfirm: (value: T, source: 'pointer' | 'keyboard') => void;
  onCancel: () => void;
}) {
  const index = Math.max(0, options.findIndex(option => option.value === (preview ?? value)));
  const current = options[index];
  const pending = preview !== undefined && preview !== value;
  const tag = <span className="te-tag">{pending ? 'PREVIEW' : status}</span>;

  return (
    <div className={status === 'CUSTOM' ? 'fx-select-field active' : 'fx-select-field'} data-tone={tone}>
      <div className="fx-block-head">
        <span className="fx-block-title">{label}</span>
        {action ? <div className="fx-encoder-head-actions">{tag}{action}</div> : tag}
      </div>
      <div className="fx-encoder">
        <RotaryKnob
          label={label}
          tone={tone}
          value={index}
          min={0}
          max={options.length - 1}
          step={1}
          defaultValue={0}
          unit=""
          compact
          hideValue
          valueText={current.label}
          testId={testId}
          onChange={next => onBrowse(options[next].value)}
          onConfirm={source => { if (pending) onConfirm(current.value, source); }}
          onCancel={onCancel}
        />
        <FxMenuReadout
          label={label}
          readout={current.label}
          index={`${String(index + 1).padStart(2, '0')} / ${String(options.length).padStart(2, '0')}`}
          testId={`${testId}-readout`}
          current={current.value}
          pending={pending}
          options={options.map(option => ({ ...option, checked: option.value === value }))}
          onSelect={(selected, source) => {
            if (selected !== value) {
              onBrowse(selected);
              onConfirm(selected, source);
            } else if (pending) onCancel();
          }}
        />
      </div>
    </div>
  );
}
