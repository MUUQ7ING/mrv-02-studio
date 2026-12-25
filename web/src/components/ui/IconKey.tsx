import { Icon, type IconName } from './Icon';
import { TactileButton, type TactileButtonProps } from './TactileButton';

export function IconKey({ icon, label, className, readout, title = label, ...props }: Omit<TactileButtonProps, 'children'> & {
  icon: IconName;
  label: string;
  readout?: string;
}) {
  return (
    <TactileButton
      {...props}
      className={className ? `icon-key ${className}` : 'icon-key'}
      aria-label={label}
      title={title}
    >
      <Icon name={icon} />
      {readout && <span className="icon-key-readout">{readout}</span>}
    </TactileButton>
  );
}
