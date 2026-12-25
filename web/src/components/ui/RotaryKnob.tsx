import { captureEditingCoordinates } from '../workstation3d/coordinates';
import { useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import '../../styles/op1/knob.css';

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: string;
  tone: 'blue' | 'green' | 'orange' | 'ivory';
  compact?: boolean;
  hideValue?: boolean;
  disabled?: boolean;
  exactMax?: number;
  valueText?: string;
  testId?: string;
  onConfirm?: (source: 'pointer' | 'keyboard') => void;
  onCancel?: () => void;
  onChange: (value: number) => void;
}

export function RotaryKnob({ label, value, min, max, step, defaultValue, unit, tone, compact = false, hideValue = false, disabled = false, exactMax = max, valueText, testId, onConfirm, onCancel, onChange }: RotaryKnobProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const drag = useRef<{ y: number; value: number; moved: boolean; local: ReturnType<typeof captureEditingCoordinates> } | null>(null);
  const degrees = -135 + 270 * (value - min) / (max - min);
  const update = (next: number) => {
    if (disabled) return;
    const snapped = min + Math.round((next - min) / step) * step;
    onChange(Number(Math.min(max, Math.max(min, snapped)).toFixed(8)));
  };

  return (
    <div className={compact ? 'hardware-knob hardware-knob-compact' : 'hardware-knob'} data-tone={tone}>
      <span className="hardware-label" id={id}>{label}</span>
      <div className="knob-dial" style={{ '--angle': `${degrees}deg` } as CSSProperties}>
        <div
          className="knob-grip"
          role="slider"
          data-testid={testId}
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled || undefined}
          aria-labelledby={id}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={valueText ?? `${value} ${unit}`}
          title={onConfirm ? '拖拽或方向键调节，点击确认' : '拖拽调节数值，双击复位'}
          onPointerDown={event => {
            if (disabled || event.button !== 0) return;
            const local = captureEditingCoordinates(event.currentTarget);
            drag.current = { y: local(event.clientX, event.clientY).y, value, moved: false, local };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
              const delta = drag.current.y - drag.current.local(event.clientX, event.clientY).y;
              if (Math.abs(delta) > 3) drag.current.moved = true;
              if (drag.current.moved || !onConfirm) {
                update(drag.current.value + delta * (max - min) / 160);
              }
            }
          }}
          onPointerUp={() => {
            if (drag.current && !drag.current.moved) onConfirm?.('pointer');
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onWheel={event => {
            if (document.activeElement === event.currentTarget && event.deltaY !== 0) {
              update(value - Math.sign(event.deltaY) * step);
            }
          }}
          onDoubleClick={onConfirm ? undefined : () => update(defaultValue)}
          onKeyDown={event => {
            if (disabled) return;
            if ((event.key === 'Enter' || event.key === ' ') && onConfirm) {
              event.preventDefault();
              onConfirm('keyboard');
              return;
            }
            if (event.key === 'Escape' && onCancel) {
              event.preventDefault();
              onCancel();
              return;
            }
            const adjustments: Record<string, number> = {
              ArrowUp: value + step,
              ArrowRight: value + step,
              ArrowDown: value - step,
              ArrowLeft: value - step,
              Home: min,
              End: max,
            };
            if (!Object.hasOwn(adjustments, event.key)) return;
            event.preventDefault();
            update(adjustments[event.key]);
          }}
        />
      </div>
      {!hideValue && (
        <label className="knob-value">
          <input
            disabled={disabled}
            aria-label={`${label} exact value`}
            type="number"
            min={min}
            max={Number.isFinite(exactMax) ? exactMax : undefined}
            step={step}
            value={draft ?? value}
            onChange={event => setDraft(event.currentTarget.value)}
            onBlur={event => {
              if (Number.isFinite(event.currentTarget.valueAsNumber)) {
                onChange(Math.min(exactMax, Math.max(min, event.currentTarget.valueAsNumber)));
              }
              setDraft(null);
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
          <span>{unit}</span>
        </label>
      )}
    </div>
  );
}
