import React from 'react';
import { createSmoothSvgPath } from '@remotion/media-utils';

interface WaveformSource {
  samples: Float32Array;
  sampleRate: number;
  time: number;
}

function waveformGain({ samples, sampleRate, time }: WaveformSource, window: number) {
  const start = Math.max(0, Math.floor((time - window / 2) * sampleRate));
  const end = Math.min(samples.length, Math.ceil((time + window / 2) * sampleRate));
  let sumOfSquares = 0;
  let count = 0;
  for (let index = start; index < end; index += 8) {
    sumOfSquares += samples[index] ** 2;
    count++;
  }
  const rms = Math.sqrt(sumOfSquares / Math.max(1, count));
  return 1 / Math.max(0.085, rms * 1.65);
}

export const AuraWaveform: React.FC<{
  source: WaveformSource;
  spectrum?: number[];
  sampleRate?: number;
  width: number;
  amplitude: number;
  glow?: number;
  waveStyle?: number;
}> = ({
  source,
  spectrum,
  sampleRate,
  width,
  amplitude,
  glow = 1,
  waveStyle = 0,
}) => {
  const height = 310;
  const center = height / 2;
  const gain = waveformGain(source, 0.32);

  if (waveStyle === 1) {
    const spikeCount = 136;
    const half = spikeCount / 2;
    const sr = sampleRate || source.sampleRate;
    const rawHalf = spectrum && spectrum.length > 0
      ? logarithmicBands(spectrum, sr, half, 55, 9000)
      : Array.from({ length: half }, (_, i) => {
          const progress = i / (half - 1);
          const idx = Math.floor((source.time + (progress - 0.5) * 0.16) * source.sampleRate);
          return Math.min(1, Math.abs(source.samples[idx] ?? 0) * gain);
        });
    const tilted = rawHalf.map((v, i) => v * (1 + (i / Math.max(1, half - 1)) * 1.4));
    const sorted = [...tilted].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.42)] ?? 0;
    const peakMax = Math.max(0.18, sorted[sorted.length - 1] ?? 0.18);
    const span = Math.max(0.12, peakMax - floor);
    const halfBursts = tilted.map((_, i) => {
      const a = tilted[Math.max(0, i - 1)] ?? 0;
      const b = tilted[i] ?? 0;
      const c = tilted[Math.min(half - 1, i + 1)] ?? 0;
      const val = a * 0.18 + b * 0.64 + c * 0.18;
      const contrast = Math.max(0, (val - floor) / span);
      return Math.pow(Math.min(1, contrast), 2.1);
    });
    const coords = Array.from({ length: spikeCount }, (_, index) => {
      const progress = index / (spikeCount - 1);
      const isRight = index >= half;
      const localIdx = isRight ? index - half : half - 1 - index;
      const shiftedIdx = isRight
        ? Math.min(half - 1, Math.max(0, half - 1 - ((localIdx * 3 + 5) % half)))
        : localIdx;
      const burst = halfBursts[shiftedIdx] ?? 0;
      const edgeFade = Math.min(1, progress * 16, (1 - progress) * 16);
      const sign = index % 2 === 0 ? -1 : 1;
      const subtleRipple = 5 + Math.sin(index * 0.55 + source.time * 9) * 3.5;
      const extent = (subtleRipple + burst * 136 * amplitude) * edgeFade;
      return `${(progress * width).toFixed(1)},${(center + sign * extent).toFixed(1)}`;
    });
    const d = `M${coords.join(' L')}`;
    return (
      <svg aria-hidden="true" data-testid="aura-waveform" data-wave-style="sharp_pulse" width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ overflow: 'visible' }}>
        <path d={d} fill="none" stroke="#cfe8ff" strokeWidth={14} opacity={Math.min(0.4, 0.16 * glow)} strokeLinejoin="miter" strokeMiterlimit={4} />
        <path d={d} fill="none" stroke="#cfe8ff" strokeWidth={7} opacity={Math.min(0.65, 0.32 * glow)} strokeLinejoin="miter" strokeMiterlimit={4} />
        <path d={d} fill="none" stroke="#ffffff" strokeWidth={2.6} opacity={0.96} strokeLinejoin="miter" strokeMiterlimit={4} />
      </svg>
    );
  }

  if (waveStyle === 2) {
    const sampleCount = 160;
    const upperPts = Array.from({ length: sampleCount }, (_, index) => {
      const progress = index / (sampleCount - 1);
      const sampleIndex = (source.time + (progress - 0.5) * 0.08) * source.sampleRate;
      const base = Math.floor(sampleIndex);
      const fraction = sampleIndex - base;
      const sample = (source.samples[base] ?? 0) * (1 - fraction) + (source.samples[base + 1] ?? 0) * fraction;
      const taper = 0.4 + 0.6 * Math.sin(progress * Math.PI);
      const mag = Math.abs(Math.tanh(sample * gain * 1.3)) * 124 * taper * amplitude;
      return { x: progress * width, y: center - mag - 3 };
    });
    const lowerPts = upperPts.map(pt => ({ x: pt.x, y: center + (center - pt.y) }));
    const upperPath = createSmoothSvgPath({ points: upperPts });
    const lowerPath = createSmoothSvgPath({ points: lowerPts });
    const combinedGlowPath = upperPath + lowerPath;
    return (
      <svg aria-hidden="true" data-testid="aura-waveform" data-wave-style="dual_mirror" width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ overflow: 'visible' }}>
        <path d={combinedGlowPath} fill="none" stroke="#a5d8ff" strokeWidth={18} opacity={Math.min(0.35, 0.14 * glow)} strokeLinejoin="round" />
        <path d={combinedGlowPath} fill="none" stroke="#a5d8ff" strokeWidth={9} opacity={Math.min(0.6, 0.28 * glow)} strokeLinejoin="round" />
        <path d={upperPath} fill="none" stroke="#ffffff" strokeWidth={2.4} opacity={0.94} strokeLinejoin="round" />
        <path d={lowerPath} fill="none" stroke="#d8f0ff" strokeWidth={2.2} opacity={0.78} strokeLinejoin="round" />
      </svg>
    );
  }

  const sampleCount = 192;
  const points = Array.from({ length: sampleCount }, (_, index) => {
    const progress = index / (sampleCount - 1);
    const sampleIndex = (source.time + (progress - 0.5) * 0.062) * source.sampleRate;
    const base = Math.floor(sampleIndex);
    const fraction = sampleIndex - base;
    const sample = (source.samples[base] ?? 0) * (1 - fraction) +
      (source.samples[base + 1] ?? 0) * fraction;
    const taper = 0.58 + 0.42 * Math.sin(progress * Math.PI);
    return {
      x: progress * width,
      y: center - Math.tanh(sample * gain * 1.35) * 137 * taper * amplitude,
    };
  });
  const path = createSmoothSvgPath({ points });

  return (
    <svg aria-hidden="true" data-testid="aura-waveform" data-wave-style="smooth_aura" width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ overflow: 'visible' }}>
      <path d={path} fill="none" stroke="#87c6ff" strokeWidth={28} opacity={Math.min(0.35, 0.14 * glow)} strokeLinejoin="round" />
      <path d={path} fill="none" stroke="#87c6ff" strokeWidth={14} opacity={Math.min(0.6, 0.28 * glow)} strokeLinejoin="round" />
      <path d={path} fill="none" stroke="#a5dbe9" strokeWidth={5} opacity={0.64} strokeLinejoin="round" />
      <path d={path} fill="none" stroke="#f0ffff" strokeWidth={2.4} strokeLinejoin="round" />
    </svg>
  );
};

export const HudSpectrum: React.FC<{ spectrum: number[]; sampleRate: number; amplitude: number; glow?: number }> = ({
  spectrum,
  sampleRate,
  amplitude,
  glow = 1,
}) => {
  const width = 1200;
  const height = 224;
  const center = height / 2;
  const barCount = 46;
  const lowestHz = 45;
  const highestHz = Math.min(12000, sampleRate / 2);
  const binsPerHz = spectrum.length * 2 / sampleRate;
  const bars = Array.from({ length: barCount }, (_, index) => {
    const start = lowestHz * (highestHz / lowestHz) ** (index / barCount);
    const end = lowestHz * (highestHz / lowestHz) ** ((index + 1) / barCount);
    const first = Math.max(1, Math.round(start * binsPerHz));
    const last = Math.min(spectrum.length, Math.max(first + 1, Math.round(end * binsPerHz)));
    let peak = 0;
    for (let bin = first; bin < last; bin++) {
      peak = Math.max(peak, spectrum[bin]);
    }
    const tilt = 1 + index / (barCount - 1) * 1.4;
    const drive = Math.max(0, peak * tilt - 0.002) * 20;
    const level = drive / (1 + drive);
    return { x: (index + 0.5) * width / barCount, extent: 2 + Math.min(1, level * amplitude) * (center - 10) };
  });
  const upper = bars.map(({ x, extent }) => `M${x},${center - 3}V${(center - 3 - extent).toFixed(1)}`).join('');
  const lower = bars.map(({ x, extent }) => `M${x},${center + 3}V${(center + 3 + extent).toFixed(1)}`).join('');

  return (
    <svg
      aria-hidden="true"
      data-testid="hud-spectrum"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ position: 'absolute', left: '50%', bottom: 218, transform: 'translateX(-50%)', pointerEvents: 'none' }}
    >
      <path d={`M0,44H${width}M0,${center}H${width}M0,180H${width}`} stroke="#38bdf8" strokeOpacity={0.34} strokeDasharray="4 8" />
      <path d={upper + lower} fill="none" stroke="#38bdf8" strokeWidth={18} opacity={Math.min(0.32, 0.13 * glow)} />
      <path d={upper + lower} fill="none" stroke="#38bdf8" strokeWidth={10} opacity={Math.min(0.55, 0.26 * glow)} />
      <path d={upper} fill="none" stroke="#7fe9ff" strokeWidth={5} opacity={0.9} />
      <path d={lower} fill="none" stroke="#749fff" strokeWidth={5} opacity={0.67} />
    </svg>
  );
};

function logarithmicBands(spectrum: number[], sampleRate: number, bandCount: number, lowestHz = 45, highestHz = 12000) {
  if (!spectrum.length || !sampleRate) {
    return Array.from({ length: bandCount }, () => 0);
  }
  const maxHz = Math.min(highestHz, sampleRate / 2);
  const binsPerHz = spectrum.length * 2 / sampleRate;
  return Array.from({ length: bandCount }, (_, index) => {
    const start = lowestHz * (maxHz / lowestHz) ** (index / bandCount);
    const end = lowestHz * (maxHz / lowestHz) ** ((index + 1) / bandCount);
    const first = Math.max(1, Math.round(start * binsPerHz));
    const last = Math.min(spectrum.length, Math.max(first + 1, Math.round(end * binsPerHz)));
    let peak = 0;
    for (let bin = first; bin < last; bin++) {
      peak = Math.max(peak, spectrum[bin]);
    }
    const tilt = 1 + index / Math.max(1, bandCount - 1) * 1.65;
    const drive = Math.max(0, peak * tilt - 0.002) * 19;
    return drive / (1 + drive);
  });
}

export const RadialSpectrum: React.FC<{
  spectrum: number[];
  sampleRate: number;
  amplitude: number;
  timeSec: number;
  centerX: number;
  centerY: number;
  scale?: number;
  spinSpeed?: number;
  glow?: number;
}> = ({ spectrum, sampleRate, amplitude, timeSec, centerX, centerY, scale = 1, spinSpeed = 1, glow = 1 }) => {
  const size = 960;
  const half = size / 2;
  const barCount = 64;
  const innerRadius = 332;
  const bands = logarithmicBands(spectrum, sampleRate, barCount, 48, 11000);
  const rotation = timeSec * 0.12 * spinSpeed;
  const outerLines: string[] = [];
  const innerLines: string[] = [];
  const haloPoints: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < barCount; i++) {
    const mirrored = i < barCount / 2 ? i * 2 : (barCount - 1 - i) * 2;
    const level = Math.min(1, (bands[mirrored % barCount] ?? 0) * amplitude);
    const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2 + rotation;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const outerLen = 10 + level * 118;
    const innerLen = 6 + level * 26;
    const x1 = half + cos * innerRadius;
    const y1 = half + sin * innerRadius;
    const x2 = half + cos * (innerRadius + outerLen);
    const y2 = half + sin * (innerRadius + outerLen);
    const ix = half + cos * (innerRadius - innerLen);
    const iy = half + sin * (innerRadius - innerLen);
    outerLines.push(`M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}`);
    innerLines.push(`M${x1.toFixed(1)},${y1.toFixed(1)}L${ix.toFixed(1)},${iy.toFixed(1)}`);
    haloPoints.push({
      x: half + cos * (innerRadius + outerLen * 0.58),
      y: half + sin * (innerRadius + outerLen * 0.58),
    });
  }
  const closedHalo = createSmoothSvgPath({ points: [...haloPoints, haloPoints[0]] });

  return (
    <svg
      aria-hidden="true"
      data-testid="radial-spectrum"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      style={{
        position: 'absolute',
        left: centerX,
        top: centerY,
        transform: `translate(-50%, -50%) scale(${scale.toFixed(4)})`,
        pointerEvents: 'none',
        overflow: 'visible',
      }}
    >
      <circle cx={half} cy={half} r={innerRadius - 2} fill="none" stroke="rgba(255, 255, 255, 0.16)" strokeWidth={1.5} strokeDasharray="4 8" />
      <path d={closedHalo} fill="none" stroke="#ff7a3d" strokeWidth={24} opacity={Math.min(0.24, 0.1 * glow)} strokeLinejoin="round" />
      <path d={closedHalo} fill="none" stroke="#ff7a3d" strokeWidth={12} opacity={Math.min(0.4, 0.18 * glow)} strokeLinejoin="round" />
      <path d={outerLines.join('')} fill="none" stroke="#ff7a3d" strokeWidth={13} strokeLinecap="round" opacity={Math.min(0.28, 0.13 * glow)} />
      <path d={outerLines.join('')} fill="none" stroke="#ff7a3d" strokeWidth={7} strokeLinecap="round" opacity={Math.min(0.5, 0.24 * glow)} />
      <path d={outerLines.join('')} fill="none" stroke="#fff2e6" strokeWidth={3.4} strokeLinecap="round" opacity={0.92} />
      <path d={innerLines.join('')} fill="none" stroke="#7fe9ff" strokeWidth={2.2} strokeLinecap="round" opacity={0.62} />
    </svg>
  );
};

export const LedVuMatrix: React.FC<{
  spectrum: number[];
  sampleRate: number;
  amplitude: number;
  columns?: number;
}> = ({ spectrum, sampleRate, amplitude, columns = 28 }) => {
  const width = 1120;
  const height = 216;
  const cols = Math.max(12, Math.min(48, Math.round(columns)));
  const rows = 12;
  const padX = 24;
  const padY = 20;
  const colGap = cols > 34 ? 6 : 10;
  const rowGap = 5;
  const cellW = (width - padX * 2 - colGap * (cols - 1)) / cols;
  const cellH = (height - padY * 2 - rowGap * (rows - 1)) / rows;
  const bands = logarithmicBands(spectrum, sampleRate, cols, 45, 12000);

  const unlitPaths: string[] = [];
  const greenPaths: string[] = [];
  const amberPaths: string[] = [];
  const redPaths: string[] = [];
  const r = Math.min(2.5, cellW / 2, cellH / 2);
  const wInner = (cellW - 2 * r).toFixed(1);
  const hInner = (cellH - 2 * r).toFixed(1);
  const rStr = r.toFixed(1);

  for (let col = 0; col < bands.length; col++) {
    const level = Math.min(1, bands[col] * amplitude);
    const litCount = Math.round(level * rows);
    const peakRow = Math.min(rows - 1, Math.max(litCount, Math.ceil(level * rows)));
    const x = padX + col * (cellW + colGap);
    const xStart = (x + r).toFixed(1);
    for (let row = 0; row < rows; row++) {
      const y = height - padY - (row + 1) * cellH - row * rowGap;
      const cmd = `M${xStart},${y.toFixed(1)}h${wInner}a${rStr},${rStr} 0 0 1 ${rStr},${rStr}v${hInner}a${rStr},${rStr} 0 0 1 -${rStr},${rStr}h-${wInner}a${rStr},${rStr} 0 0 1 -${rStr},-${rStr}v-${hInner}a${rStr},${rStr} 0 0 1 ${rStr},-${rStr}z`;
      const isLit = row < litCount;
      const isPeak = litCount > 0 && row === peakRow;
      if (!isLit && !isPeak) {
        unlitPaths.push(cmd);
      } else if (row >= rows - 2) {
        redPaths.push(cmd);
      } else if (row >= rows - 5) {
        amberPaths.push(cmd);
      } else {
        greenPaths.push(cmd);
      }
    }
  }

  return (
    <svg
      aria-hidden="true"
      data-testid="led-vu-matrix"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{
        position: 'absolute',
        left: '50%',
        bottom: 204,
        transform: 'translateX(-50%)',
        pointerEvents: 'none',
      }}
    >
      <rect
        x={0}
        y={0}
        width={width}
        height={height}
        rx={14}
        fill="rgba(10, 12, 16, 0.52)"
        stroke="rgba(255, 255, 255, 0.14)"
        strokeWidth={1.5}
      />
      {unlitPaths.length > 0 && <path d={unlitPaths.join('')} fill="rgba(255, 255, 255, 0.08)" />}
      {greenPaths.length > 0 && <path d={greenPaths.join('')} fill="#34d399" opacity={0.93} />}
      {amberPaths.length > 0 && <path d={amberPaths.join('')} fill="#fbbf24" opacity={0.93} />}
      {redPaths.length > 0 && <path d={redPaths.join('')} fill="#ff5a1f" opacity={0.95} />}
    </svg>
  );
};

export const NeonRibbons: React.FC<{
  spectrum: number[];
  sampleRate: number;
  amplitude: number;
  timeSec: number;
  width: number;
  waveform?: WaveformSource | null;
  speed?: number;
  glow?: number;
}> = ({ spectrum, sampleRate, amplitude, timeSec, width, waveform, speed = 1, glow = 1 }) => {
  const height = 420;
  const center = height / 2;
  const bands = logarithmicBands(spectrum, sampleRate, 24, 45, 10000);
  const avg = (from: number, to: number) => {
    const slice = bands.slice(from, to);
    return slice.reduce((acc, v) => acc + v, 0) / Math.max(1, slice.length);
  };
  const bass = avg(0, 6);
  const mid = avg(6, 14);
  const high = avg(14, 24);
  const gain = waveform ? waveformGain(waveform, 0.32) : 1;

  const layers = [
    { color: '#38bdf8', glow: 14, width: 3.2, energy: bass, freq: 2.2, speed: 1.5 * speed, phase: 0, offsetY: 16 },
    { color: '#c084fc', glow: 12, width: 2.8, energy: mid, freq: 3.4, speed: -2.1 * speed, phase: 1.7, offsetY: 0 },
    { color: '#fb923c', glow: 10, width: 2.4, energy: high, freq: 4.8, speed: 2.7 * speed, phase: 3.1, offsetY: -16 },
  ];

  const pointCount = 96;

  return (
    <svg
      aria-hidden="true"
      data-testid="neon-ribbons"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{
        position: 'absolute',
        left: 0,
        top: '50%',
        transform: 'translateY(-54%)',
        pointerEvents: 'none',
        overflow: 'visible',
      }}
    >
      {layers.map((layer, layerIdx) => {
        const points = Array.from({ length: pointCount }, (_, idx) => {
          const p = idx / (pointCount - 1);
          const env = Math.sin(p * Math.PI) ** 1.35;
          const waveCarrier = Math.sin(p * Math.PI * 2 * layer.freq + timeSec * layer.speed + layer.phase);
          const harmonic = Math.cos(p * Math.PI * 2 * (layer.freq * 1.65) - timeSec * layer.speed * 0.7 + layer.phase);
          let sampleMod = 0;
          if (waveform) {
            const sIdx = Math.floor((waveform.time + (p - 0.5) * 0.055) * waveform.sampleRate);
            sampleMod = Math.tanh((waveform.samples[sIdx] ?? 0) * gain * 1.1) * 48;
          }
          const displacement = (waveCarrier * 0.72 + harmonic * 0.28) * (24 + layer.energy * 145) + sampleMod * (0.45 + layer.energy * 0.55);
          return {
            x: p * width,
            y: center + layer.offsetY + displacement * env * amplitude,
          };
        });
        const path = createSmoothSvgPath({ points });
        return (
          <g key={layerIdx}>
            <path d={path} fill="none" stroke={layer.color} strokeWidth={layer.glow * 2.1} opacity={Math.min(0.26, 0.11 * glow)} strokeLinecap="round" />
            <path d={path} fill="none" stroke={layer.color} strokeWidth={layer.glow} opacity={Math.min(0.45, 0.22 * glow)} strokeLinecap="round" />
            <path d={path} fill="none" stroke={layer.color} strokeWidth={layer.width} opacity={0.9} strokeLinecap="round" />
          </g>
        );
      })}
    </svg>
  );
};
