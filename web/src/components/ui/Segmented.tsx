import { Segmented as AndeusSegmented } from '@andeus/ui';
import { Icon, type IconName } from './Icon';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  testId?: string;
  icon?: IconName;
  tooltip?: string;
}

export interface SegmentedProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
  size?: 's' | 'm';
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className = '',
  size = 's',
}: SegmentedProps<T>) {
  return (
    <div className={`andeus-tabs ${className}`}>
      <AndeusSegmented
        size={size}
        value={value}
        onChange={onChange}
        options={options.map(option => ({
          value: option.value,
          label: option.icon ? (
            <span className="segment-icon" data-testid={option.testId} data-control-tooltip={option.tooltip ?? option.label}>
              <Icon name={option.icon} />
              <span className="segment-icon-label">{option.label}</span>
            </span>
          ) : (
            <span className="segment-text" data-testid={option.testId} data-control-tooltip={option.tooltip}>
              {option.label}
            </span>
          ),
        }))}
      />
    </div>
  );
}
