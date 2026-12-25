import React from 'react';
import { Img } from 'remotion';

export interface VinylSleeveCoverProps {
  coverUrl: string;
  vinylDeg: number;
  sleeveSize: number;
  discSize: number;
  discLeft: number;
  discTop?: number;
  spindleSize?: number;
  discShadow: string;
  sleeveShadow: string;
  sleevePosition?: 'absolute' | 'relative';
}

export const VinylSleeveCover: React.FC<VinylSleeveCoverProps> = ({
  coverUrl,
  vinylDeg,
  sleeveSize,
  discSize,
  discLeft,
  discTop = 12,
  spindleSize = 24,
  discShadow,
  sleeveShadow,
  sleevePosition = 'absolute',
}) => (
  <>
    <div
      style={{
        position: 'absolute',
        left: discLeft,
        top: discTop,
        width: discSize,
        height: discSize,
        borderRadius: '50%',
        overflow: 'hidden',
        background:
          'radial-gradient(circle, #141418 0%, #09090c 54%, #1d1d24 64%, #0b0b0e 76%, #1b1b22 88%, #08080a 100%)',
        boxShadow: discShadow,
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: '50%',
          background:
            'repeating-radial-gradient(circle at center, rgba(255, 255, 255, 0.05) 0px, rgba(255, 255, 255, 0.05) 1px, transparent 1px, transparent 5px)',
          transform: `rotate(${vinylDeg.toFixed(2)}deg)`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            width: '38%',
            height: '38%',
            borderRadius: '50%',
            overflow: 'hidden',
            boxShadow: '0 0 0 4px rgba(10, 10, 14, 0.92), 0 0 0 6px rgba(255, 255, 255, 0.18)',
          }}
        >
          <Img
            src={coverUrl}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        </div>
      </div>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: '50%',
          background:
            'conic-gradient(from 32deg, transparent 0deg, rgba(255, 255, 255, 0.12) 26deg, transparent 56deg, transparent 182deg, rgba(255, 255, 255, 0.08) 212deg, transparent 244deg)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: spindleSize,
          height: spindleSize,
          borderRadius: '50%',
          transform: 'translate(-50%, -50%)',
          backgroundColor: '#09090b',
          border: '3px solid rgba(255, 255, 255, 0.36)',
          boxShadow: 'inset 0 2px 5px rgba(0, 0, 0, 0.9)',
        }}
      />
    </div>

    <div
      style={{
        position: sleevePosition,
        ...(sleevePosition === 'absolute' ? { left: 0, top: 0 } : undefined),
        width: sleeveSize,
        height: sleeveSize,
        borderRadius: 14,
        overflow: 'hidden',
        boxShadow: sleeveShadow,
      }}
    >
      <Img
        src={coverUrl}
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
      />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'linear-gradient(90deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.04) 2.5%, rgba(0, 0, 0, 0.18) 4%, transparent 8%, transparent 94%, rgba(0, 0, 0, 0.26) 100%)',
        }}
      />
    </div>
  </>
);
