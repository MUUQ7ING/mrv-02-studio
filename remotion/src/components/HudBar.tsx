import React from 'react';
import { Img, interpolate } from 'remotion';
import type { LyricLine, SongItem } from '../types';
import type { HudStyleConfig } from '../utils/hudStyle';
import { visualWidth } from '../utils/time';
import { AudioSpectrum } from './AudioSpectrum';

export interface HudBarProps {
  hud: HudStyleConfig;
  song: SongItem;
  coverUrl: string;
  mediaAudioUrl: string;
  startSec: number;
  visualEffect?: string;
  activeLyric: LyricLine | null;
  progressPct: number;
  uiOpacity: number;
  barTranslateY: number;
  uiBlurFilter?: string;
  uiElapsed: number;
  uiDuration: number;
  fps: number;
}

const ELLIPSIS_STYLE: React.CSSProperties = {
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

function buildCardSurfaceStyle(
  hud: HudStyleConfig,
  backdropFilter: string | undefined,
): React.CSSProperties {
  return {
    borderRadius: hud.barRadius,
    overflow: 'hidden',
    backgroundColor: hud.barBackground,
    backdropFilter,
    WebkitBackdropFilter: backdropFilter,
    border: `1px solid ${hud.barBorderColor}`,
    boxShadow: hud.barShadow,
  };
}

interface HudCoverWithSpectrumProps {
  coverUrl: string;
  mediaAudioUrl: string;
  startSec: number;
  showSpectrum: boolean;
  size: number;
  spectrumHeight: number;
  barCount?: number;
  containerStyle: React.CSSProperties;
}

const HudCoverWithSpectrum: React.FC<HudCoverWithSpectrumProps> = ({
  coverUrl,
  mediaAudioUrl,
  startSec,
  showSpectrum,
  size,
  spectrumHeight,
  barCount,
  containerStyle,
}) => (
  <div
    style={{
      width: size,
      height: size,
      backgroundColor: '#18181b',
      overflow: 'hidden',
      ...containerStyle,
    }}
  >
    {coverUrl ? (
      <Img src={coverUrl} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
    ) : null}
    {showSpectrum && mediaAudioUrl ? (
      <div style={{ position: 'absolute', left: 0, bottom: 0, width: size, height: spectrumHeight }}>
        <AudioSpectrum
          audioSrc={mediaAudioUrl}
          startSec={startSec}
          width={size}
          height={spectrumHeight}
          {...(barCount !== undefined ? { barCount } : {})}
        />
      </div>
    ) : null}
  </div>
);

interface HudProgressBarProps {
  show: boolean;
  left: number;
  progressPct: number;
  trackColor: string;
  fillColor: string;
}

const HudProgressBar: React.FC<HudProgressBarProps> = ({
  show,
  left,
  progressPct,
  trackColor,
  fillColor,
}) => {
  if (!show) {
    return null;
  }
  return (
    <div
      style={{
        position: 'absolute',
        left,
        right: 0,
        bottom: 0,
        height: 4,
        backgroundColor: trackColor,
      }}
    >
      <div
        style={{
          width: `${progressPct}%`,
          height: '100%',
          backgroundColor: fillColor,
          boxShadow: `0 0 8px ${fillColor}`,
        }}
      />
    </div>
  );
};

interface HudLyricStripProps {
  lyric: LyricLine | null;
  show: boolean;
  fontFamily: string;
  lyricScale: number;
  origBaseSize: number;
  transBaseSize: number;
  origColor: string;
  transColor: string;
  textAlign: 'right' | 'center';
  textShadow: string;
  containerStyle: React.CSSProperties;
}

const HudLyricStrip: React.FC<HudLyricStripProps> = ({
  lyric,
  show,
  fontFamily,
  lyricScale,
  origBaseSize,
  transBaseSize,
  origColor,
  transColor,
  textAlign,
  textShadow,
  containerStyle,
}) => {
  if (!show || !lyric) {
    return null;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', ...containerStyle }}>
      <div
        style={{
          fontFamily,
          fontSize: Math.round(origBaseSize * lyricScale),
          fontWeight: 500,
          lineHeight: 1.25,
          color: origColor,
          textAlign,
          textShadow,
        }}
      >
        {lyric.orig}
      </div>
      {lyric.trans ? (
        <div
          style={{
            fontFamily,
            fontSize: Math.round(transBaseSize * lyricScale),
            fontWeight: 400,
            lineHeight: 1.25,
            color: transColor,
            textAlign,
            textShadow,
          }}
        >
          {lyric.trans}
        </div>
      ) : null}
    </div>
  );
};

interface HudTrackMetaProps {
  variant: 'wide_bar' | 'compact_float' | 'minimal_center';
  hud: HudStyleConfig;
  song: SongItem;
  uiElapsed: number;
  uiDuration: number;
  fps: number;
}

const HudTrackMeta: React.FC<HudTrackMetaProps> = ({
  variant,
  hud,
  song,
  uiElapsed,
  uiDuration,
  fps,
}) => {
  const fontFamily = hud.fontFamily;

  if (variant === 'wide_bar') {
    const isLongTitle = visualWidth(song.title) > 34;
    const titleContainerW = 880;
    const estimatedTitleW = visualWidth(song.title) * 23;
    const overflowPx = Math.max(0, estimatedTitleW - titleContainerW + 40);
    const marqueeOffset =
      isLongTitle && overflowPx > 0
        ? interpolate(
            uiElapsed,
            [Math.round(1.8 * fps), Math.max(Math.round(2.5 * fps), uiDuration - Math.round(1.8 * fps))],
            [0, -overflowPx],
            { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
          )
        : 0;
    const maskGradient =
      isLongTitle && overflowPx > 0
        ? 'linear-gradient(to right, black 0%, black 93%, transparent 100%)'
        : undefined;

    return (
      <div
        style={{
          position: 'absolute',
          left: 214,
          top: 22,
          width: titleContainerW,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
      >
        <div
          style={{
            width: titleContainerW,
            overflow: 'hidden',
            whiteSpace: 'nowrap',
            paddingBottom: 6,
            maskImage: maskGradient,
            WebkitMaskImage: maskGradient,
          }}
        >
          <div
            style={{
              display: 'inline-block',
              fontFamily,
              fontSize: hud.titleFontSize,
              fontWeight: 600,
              lineHeight: 1.2,
              color: hud.barTextColor,
              letterSpacing: '0.015em',
              textShadow: hud.barTextShadow,
              transform: `translateX(${marqueeOffset}px)`,
            }}
          >
            {song.title}
          </div>
        </div>

        {hud.showAlbum && song.album ? (
          <div
            style={{
              fontFamily,
              fontSize: 26,
              fontWeight: 500,
              lineHeight: 1.25,
              color: hud.barSecondaryColor,
              letterSpacing: '0.02em',
              textShadow: hud.barTextShadow,
              paddingBottom: 6,
              ...ELLIPSIS_STYLE,
            }}
          >
            {song.album}
          </div>
        ) : null}

        <div
          style={{
            fontFamily,
            fontSize: 24,
            fontWeight: 500,
            lineHeight: 1.25,
            color: hud.barTertiaryColor,
            letterSpacing: '0.025em',
            textShadow: hud.barTextShadow,
            paddingBottom: 6,
            ...ELLIPSIS_STYLE,
          }}
        >
          {song.artist}
        </div>
      </div>
    );
  }

  if (variant === 'compact_float') {
    return (
      <div
        style={{
          position: 'absolute',
          left: 178,
          right: 24,
          top: 18,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
      >
        <div
          style={{
            fontFamily,
            fontSize: Math.min(48, Math.round(hud.titleFontSize * 0.9)),
            fontWeight: 600,
            lineHeight: 1.2,
            color: hud.barTextColor,
            letterSpacing: '0.015em',
            textShadow: hud.barTextShadow,
            ...ELLIPSIS_STYLE,
          }}
        >
          {song.title}
        </div>
        {hud.showAlbum && song.album ? (
          <div
            style={{
              fontFamily,
              fontSize: 22,
              fontWeight: 500,
              lineHeight: 1.25,
              color: hud.barSecondaryColor,
              textShadow: hud.barTextShadow,
              ...ELLIPSIS_STYLE,
            }}
          >
            {song.album}
          </div>
        ) : null}
        <div
          style={{
            fontFamily,
            fontSize: 21,
            fontWeight: 500,
            lineHeight: 1.25,
            color: hud.barTertiaryColor,
            textShadow: hud.barTextShadow,
            ...ELLIPSIS_STYLE,
          }}
        >
          {song.artist}
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        flex: '1 1 auto',
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 4,
        paddingRight: 84,
      }}
    >
      <div
        style={{
          maxWidth: '100%',
          fontFamily,
          fontSize: Math.min(48, Math.round(hud.titleFontSize * 0.88)),
          fontWeight: 600,
          lineHeight: 1.2,
          color: hud.barTextColor,
          textAlign: 'center',
          textShadow: hud.barTextShadow,
          ...ELLIPSIS_STYLE,
        }}
      >
        {song.title}
      </div>
      <div
        style={{
          maxWidth: '100%',
          fontFamily,
          fontSize: 22,
          fontWeight: 500,
          lineHeight: 1.25,
          color: hud.barSecondaryColor,
          textAlign: 'center',
          textShadow: hud.barTextShadow,
          ...ELLIPSIS_STYLE,
        }}
      >
        {hud.showAlbum && song.album ? `${song.artist} · ${song.album}` : song.artist}
      </div>
    </div>
  );
};

export const HudBar: React.FC<HudBarProps> = ({
  hud,
  song,
  coverUrl,
  mediaAudioUrl,
  startSec,
  visualEffect,
  activeLyric,
  progressPct,
  uiOpacity,
  barTranslateY,
  uiBlurFilter,
  uiElapsed,
  uiDuration,
  fps,
}) => {
  if (!hud.showBottomBar) {
    return null;
  }

  const backdropFilter =
    hud.barBlurPx > 0 ? `blur(${hud.barBlurPx}px) saturate(${hud.barSaturatePct}%)` : undefined;
  const showLyrics = Boolean(hud.showLyrics && activeLyric && visualEffect !== 'lyric_stage');
  const cardSurface = buildCardSurfaceStyle(hud, backdropFilter);

  if (hud.layout === 'wide_bar') {
    return (
      <div
        data-hud-part="card"
        data-hud-layout="wide_bar"
        data-hud-preset={hud.cardPreset}
        style={{
          position: 'absolute',
          left: 28,
          bottom: hud.barMarginBottom,
          width: 1864,
          height: 186,
          ...cardSurface,
          opacity: uiOpacity,
          transform: `translateY(${barTranslateY}px)`,
          filter: uiBlurFilter,
        }}
      >
        <HudCoverWithSpectrum
          coverUrl={coverUrl}
          mediaAudioUrl={mediaAudioUrl}
          startSec={startSec}
          showSpectrum={hud.showSpectrum}
          size={186}
          spectrumHeight={68}
          containerStyle={{ position: 'absolute', left: 0, top: 0 }}
        />

        <HudTrackMeta
          variant="wide_bar"
          hud={hud}
          song={song}
          uiElapsed={uiElapsed}
          uiDuration={uiDuration}
          fps={fps}
        />

        <HudLyricStrip
          lyric={activeLyric}
          show={showLyrics}
          fontFamily={hud.fontFamily}
          lyricScale={hud.lyricScale}
          origBaseSize={34}
          transBaseSize={27}
          origColor={hud.barTextColor}
          transColor={hud.barSecondaryColor}
          textAlign="right"
          textShadow={hud.barTextShadow}
          containerStyle={{
            position: 'absolute',
            right: 28,
            top: '50%',
            transform: 'translateY(-50%)',
            maxWidth: 740,
            alignItems: 'flex-end',
            gap: 6,
          }}
        />

        <HudProgressBar
          show={hud.showProgressBar}
          left={186}
          progressPct={progressPct}
          trackColor={hud.progressTrackColor}
          fillColor={hud.progressFillColor}
        />
      </div>
    );
  }

  if (hud.layout === 'compact_float') {
    return (
      <>
        <div
          data-hud-part="card"
          data-hud-layout="compact_float"
          data-hud-preset={hud.cardPreset}
          style={{
            position: 'absolute',
            left: 34,
            bottom: hud.barMarginBottom,
            width: 780,
            height: 156,
            ...cardSurface,
            opacity: uiOpacity,
            transform: `translateY(${barTranslateY}px)`,
            filter: uiBlurFilter,
          }}
        >
          <HudCoverWithSpectrum
            coverUrl={coverUrl}
            mediaAudioUrl={mediaAudioUrl}
            startSec={startSec}
            showSpectrum={hud.showSpectrum}
            size={156}
            spectrumHeight={56}
            barCount={20}
            containerStyle={{ position: 'absolute', left: 0, top: 0 }}
          />

          <HudTrackMeta
            variant="compact_float"
            hud={hud}
            song={song}
            uiElapsed={uiElapsed}
            uiDuration={uiDuration}
            fps={fps}
          />

          <HudProgressBar
            show={hud.showProgressBar}
            left={156}
            progressPct={progressPct}
            trackColor={hud.progressTrackColor}
            fillColor={hud.progressFillColor}
          />
        </div>

        <HudLyricStrip
          lyric={activeLyric}
          show={showLyrics}
          fontFamily={hud.fontFamily}
          lyricScale={hud.lyricScale}
          origBaseSize={36}
          transBaseSize={28}
          origColor="#ffffff"
          transColor="rgba(235, 240, 250, 0.9)"
          textAlign="right"
          textShadow={hud.reasonShadow}
          containerStyle={{
            position: 'absolute',
            right: 36,
            bottom: hud.barMarginBottom + 18,
            maxWidth: 960,
            alignItems: 'flex-end',
            gap: 6,
            opacity: uiOpacity,
            transform: `translateY(${barTranslateY}px)`,
            filter: uiBlurFilter,
          }}
        />
      </>
    );
  }

  if (hud.layout === 'minimal_center') {
    return (
      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: hud.barMarginBottom,
          transform: `translate(-50%, ${barTranslateY}px)`,
          width: 1080,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 14,
          opacity: uiOpacity,
          filter: uiBlurFilter,
        }}
      >
        <HudLyricStrip
          lyric={activeLyric}
          show={showLyrics}
          fontFamily={hud.fontFamily}
          lyricScale={hud.lyricScale}
          origBaseSize={34}
          transBaseSize={26}
          origColor="#ffffff"
          transColor="rgba(235, 240, 250, 0.88)"
          textAlign="center"
          textShadow={hud.reasonShadow}
          containerStyle={{
            alignItems: 'center',
            gap: 4,
            maxWidth: 1040,
          }}
        />

        <div
          data-hud-part="card"
          data-hud-layout="minimal_center"
          data-hud-preset={hud.cardPreset}
          style={{
            position: 'relative',
            width: 960,
            minHeight: 112,
            padding: '14px 24px 18px',
            boxSizing: 'border-box',
            ...cardSurface,
            display: 'flex',
            alignItems: 'center',
            gap: 20,
          }}
        >
          <HudCoverWithSpectrum
            coverUrl={coverUrl}
            mediaAudioUrl={mediaAudioUrl}
            startSec={startSec}
            showSpectrum={hud.showSpectrum}
            size={84}
            spectrumHeight={34}
            barCount={12}
            containerStyle={{
              position: 'relative',
              flex: 'none',
              borderRadius: Math.max(4, Math.round(hud.barRadius * 0.6)),
            }}
          />

          <HudTrackMeta
            variant="minimal_center"
            hud={hud}
            song={song}
            uiElapsed={uiElapsed}
            uiDuration={uiDuration}
            fps={fps}
          />

          <HudProgressBar
            show={hud.showProgressBar}
            left={0}
            progressPct={progressPct}
            trackColor={hud.progressTrackColor}
            fillColor={hud.progressFillColor}
          />
        </div>
      </div>
    );
  }

  return null;
};
