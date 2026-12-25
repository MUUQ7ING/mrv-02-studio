import type { ReactNode, Ref } from 'react';
import { IconKey } from './ui/IconKey';

export function MonitorScreen({ currentTime, duration, label, telemetry, draftBanner, zoomReset, meter, children, aspectRatio, stageRef, onTogglePlayback }: {
  currentTime: ReactNode;
  duration: string;
  label: string;
  telemetry?: ReactNode;
  draftBanner?: ReactNode;
  zoomReset?: ReactNode;
  meter: ReactNode;
  children: ReactNode;
  aspectRatio?: number;
  stageRef?: Ref<HTMLDivElement>;
  onTogglePlayback: () => void;
}) {
  return (
    <div className="screen-bezel">
      <div className="screen-frame" data-testid="monitor-screen">
        <div className="screen-bar monitor-glass-heading">
          <div className="monitor-time">
            <span className="monitor-playhead">{currentTime}</span>
            <span className="monitor-duration">/ {duration}</span>
          </div>
          <div className="monitor-label-area">
            {draftBanner}
            {zoomReset}
            {telemetry}
            <span>{label}</span>
          </div>
        </div>
        <div
          ref={stageRef}
          className="screen-stage"
          data-testid="monitor-stage"
          style={{ aspectRatio }}
          tabIndex={-1}
          onClick={event => {
            if (document.fullscreenElement === event.currentTarget &&
                event.target instanceof Element && !event.target.closest('button')) onTogglePlayback();
          }}
        >
          {children}
          <div className="fullscreen-controls">
            <IconKey
              icon="exit-fullscreen"
              label="退出全屏预览"
              data-testid="exit-fullscreen-btn"
              onClick={() => {
                if (document.fullscreenElement) void document.exitFullscreen();
              }}
            />
          </div>
        </div>
        {meter}
      </div>
    </div>
  );
}
