import { useEditorSave } from '../state/editorSave';
import { shortcutLabel, useShortcuts } from '../state/shortcuts';
import { isPublicDemo } from '../api/publicDemo';
import { EditModeSwitch } from './DeckEditControls';
import { useEffect, useRef, useState } from 'react';
import { Icon } from './ui/Icon';
import { IconKey } from './ui/IconKey';
import { useStudioStatus, useStudioStore } from '../state/useStudioStore';
import { TactileButton } from './ui/TactileButton';
import { useWorkstationMove } from './useWorkstationMove';

export function Topbar({
  fullEdit,
  onFullEditChange,
}: {
  fullEdit: boolean;
  onFullEditChange: (fullEdit: boolean) => void;
}) {
  const { hasDrafts, flush, save } = useEditorSave();
  const { binding } = useShortcuts();
  const status = useStudioStatus();
  const {
    dirty,
    saveState,
    isSaving,
    openingStudio,
    openRemotionStudio,
    renderRemotionVideo,
    cancelRemotionRender,
  } = useStudioStore();
  const hasUnsaved = dirty || hasDrafts;
  const saveLedClass = saveState === 'error'
    ? 'te-led red'
    : hasUnsaved
      ? 'te-led amber'
      : 'te-led off';

  const [studioUrl, setStudioUrl] = useState<string>();
  const studioDialog = useRef<HTMLDialogElement>(null);
  const workstationHandle = useWorkstationMove();

  useEffect(() => {
    if (studioUrl && !studioDialog.current?.open) studioDialog.current?.showModal();
  }, [studioUrl]);

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div
          className="brand-plate"
          data-testid="brand-plate"
          role="group"
          aria-label="MRV–02 workstation position"
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home"
          tabIndex={0}
          title="拖动移动工作台，双击居中复位"
          {...workstationHandle}
        >
          <span className="brand-name"><span className="brand-letters">MRV</span><span>–</span>02</span>
          <span className="brand-caption">{isPublicDemo ? 'Workstation · Online Demo' : 'Music Video Workstation'}</span>
          <span className="brand-print-jp" lang="ja" aria-hidden="true">ミュージックビデオ ワークステーション</span>
        </div>
      </div>

      <div className="topbar-right" role="group" aria-label="Output">
        <EditModeSwitch fullEdit={fullEdit} onFullEditChange={onFullEditChange} />
        <TactileButton
          className={hasUnsaved ? 'topbar-save-key is-dirty' : 'topbar-save-key'}
          data-testid="topbar-save-btn"
          aria-label={isSaving ? '正在保存修改' : hasUnsaved ? '保存未保存的修改' : '保存修改'}
          aria-busy={isSaving}
          disabled={isPublicDemo || isSaving}
          title={isPublicDemo
            ? '当前为在线演示模式，编辑实时保存在浏览器本地'
            : `保存当前修改 (${shortcutLabel(binding('save'))})`}
          onClick={() => void save()}
        >
          <span className={saveLedClass} data-testid="topbar-dirty-led" aria-hidden="true" />
          <Icon name="save" size={14} />
          <span>SAVE</span>
        </TactileButton>

        <IconKey
          icon={openingStudio ? 'clock' : 'play'}
          label={openingStudio ? '正在启动 Remotion Studio…' : '在 Remotion Studio 中预览时间轴'}
          readout="Studio"
          variant="dark"
          className="studio-key"
          data-testid="studio-btn"
          aria-busy={openingStudio}
          disabled={isPublicDemo || openingStudio || isSaving}
          onClick={async () => {
            flush();
            const url = await openRemotionStudio();
            if (url) setStudioUrl(url);
          }}
        />

        {!status.is_rendering ? (
          <TactileButton
            variant="accent"
            className="output-key"
            data-testid="export-btn"
            aria-label="导出 MP4 成片"
            disabled={isPublicDemo || status.is_downloading || isSaving}
            title={isPublicDemo ? '离线 1080p60 MP4 渲染需启动本地 MRV-02 服务' : '渲染并导出 MP4 成片'}
            onClick={() => { flush(); void renderRemotionVideo(); }}
          >
            <Icon name="download" size={16} /> MP4
          </TactileButton>
        ) : (
          <IconKey
            icon="stop"
            label="停止当前渲染导出"
            className="output-key render-stop-key"
            variant="danger"
            data-testid="cancel-render-btn"
            onClick={cancelRemotionRender}
          />
        )}
      </div>
      <dialog className="studio-dialog" ref={studioDialog} onClose={() => setStudioUrl(undefined)} aria-labelledby="studio-dialog-title">
        <div className="studio-dialog-head">
          <strong id="studio-dialog-title">Remotion Studio</strong>
          <TactileButton title="关闭 Studio 并返回工作台" onClick={() => studioDialog.current?.close()}>WORKSTATION</TactileButton>
        </div>
        {studioUrl && <iframe title="Remotion Studio" src={studioUrl} allow="fullscreen" />}
      </dialog>
    </header>
  );
}
