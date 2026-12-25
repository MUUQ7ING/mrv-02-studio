import { useShortcutActions } from '../state/shortcuts';
import { useEffect, useRef, type MouseEvent } from 'react';
import { useStudioStore } from '../state/useStudioStore';
import { IconKey } from './ui/IconKey';

export function MonitorFullscreenKey({ target }: { target: '.monitor-col' | '.sequence-monitor' }) {
  const { notifyError } = useStudioStore();
  const trigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const restoreFocus = () => {
      if (document.fullscreenElement || !trigger.current) return;
      trigger.current.focus({ preventScroll: true });
      trigger.current = null;
    };
    document.addEventListener('fullscreenchange', restoreFocus);
    return () => document.removeEventListener('fullscreenchange', restoreFocus);
  }, []);

  useShortcutActions({
    fullscreen: () => {
      if (document.fullscreenElement?.matches(`${target} .screen-stage`)) {
        void document.exitFullscreen();
      } else {
        document.querySelector<HTMLButtonElement>(`${target} [data-testid="fullscreen-btn"]`)?.click();
      }
    },
  });

  const enterFullscreen = async (event: MouseEvent<HTMLButtonElement>) => {
    const stage = event.currentTarget.closest(target)?.querySelector<HTMLElement>('.screen-stage');
    if (!stage) return;
    trigger.current = event.currentTarget;
    try {
      await stage.requestFullscreen();
      stage.focus({ preventScroll: true });
    } catch {
      trigger.current = null;
      notifyError('无法切换视频全屏');
    }
  };

  return (
    <IconKey
      icon="fullscreen"
      label="全屏预览画面"
      data-testid="fullscreen-btn"
      onClick={enterFullscreen}
    />
  );
}
