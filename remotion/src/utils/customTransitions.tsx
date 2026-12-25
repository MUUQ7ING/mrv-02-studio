import React, { useId } from 'react';
import { AbsoluteFill, Img, interpolate, useVideoConfig } from 'remotion';
import type { TransitionPresentation, TransitionPresentationComponentProps } from '@remotion/transitions';
import { SPRING, glide, snap, spring, whip } from './motion';

type EmptyProps = Record<string, never>;

const DEFAULT_ACCENT_COLOR = '#ff5a1f';

export interface ColorFloodProps extends Record<string, unknown> {
  accentColor?: string;
}

export interface CoverMatchProps extends Record<string, unknown> {
  outgoingCoverUrl?: string;
  incomingCoverUrl?: string;
  accentColor?: string;
}

export interface TitleMaskProps extends Record<string, unknown> {
  title?: string;
  accentColor?: string;
}

const SMEAR_ALPHAS = [0.24, 0.14, 0.07] as const;

/**
 * Computes normalized smear intensity in [0, 1] only within ±3 frames of peak velocity.
 */
function smearIntensity(progress: number, peakProgress: number, fps: number): number {
  const halfWindow = Math.min(0.16, 3 / Math.max(18, fps * 0.6));
  const dist = Math.abs(progress - peakProgress);
  if (dist >= halfWindow) return 0;
  return glide(1 - dist / halfWindow);
}

/** Pure-CSS Blur Slide with eased rhythm & subtle directional smear */
const BlurSlideComponent: React.FC<TransitionPresentationComponentProps<EmptyProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
}) => {
  const { fps } = useVideoConfig();
  const isEntering = presentationDirection === 'entering';

  if (!isEntering) {
    // Faster exit: completes within 0..0.6
    const x = interpolate(presentationProgress, [0, 0.6], [0, -140], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const opacity = interpolate(presentationProgress, [0.15, 0.6], [1, 0], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const smear = smearIntensity(presentationProgress, 0.25, fps);
    return (
      <AbsoluteFill style={{ opacity }}>
        {smear > 0.02
          ? SMEAR_ALPHAS.map((alpha, idx) => (
              <AbsoluteFill
                key={idx}
                style={{
                  transform: `translate3d(${x + (idx + 1) * 18 * smear}px, 0, 0)`,
                  opacity: alpha * smear,
                  pointerEvents: 'none',
                }}
              >
                {children}
              </AbsoluteFill>
            ))
          : null}
        <AbsoluteFill style={{ transform: `translate3d(${x}px, 0, 0)` }}>
          {children}
        </AbsoluteFill>
      </AbsoluteFill>
    );
  }

  // Entering: runs 0.2..1.0
  const x = interpolate(presentationProgress, [0.2, 1], [140, 0], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const opacity = interpolate(presentationProgress, [0.2, 0.55], [0, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const smear = smearIntensity(presentationProgress, 0.35, fps);

  return (
    <AbsoluteFill style={{ opacity }}>
      {smear > 0.02
        ? SMEAR_ALPHAS.map((alpha, idx) => (
            <AbsoluteFill
              key={idx}
              style={{
                transform: `translate3d(${x - (idx + 1) * 18 * smear}px, 0, 0)`,
                opacity: alpha * smear,
                pointerEvents: 'none',
              }}
            >
              {children}
            </AbsoluteFill>
          ))
        : null}
      <AbsoluteFill style={{ transform: `translate3d(${x}px, 0, 0)` }}>
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export function cssBlurSlide(): TransitionPresentation<EmptyProps> {
  return { component: BlurSlideComponent, props: {} };
}

/** Pure-CSS Zoom Blur with radial directional smear trails (no heavy full-frame blur) */
const ZoomBlurComponent: React.FC<TransitionPresentationComponentProps<EmptyProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
}) => {
  const { fps } = useVideoConfig();
  const isEntering = presentationDirection === 'entering';

  if (!isEntering) {
    const scale = interpolate(presentationProgress, [0, 0.6], [1, 0.86], {
      easing: whip,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const opacity = interpolate(presentationProgress, [0.15, 0.6], [1, 0], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const smear = smearIntensity(presentationProgress, 0.3, fps);
    return (
      <AbsoluteFill style={{ opacity }}>
        {smear > 0.02
          ? SMEAR_ALPHAS.map((alpha, idx) => (
              <AbsoluteFill
                key={idx}
                style={{
                  transform: `scale(${(scale + (idx + 1) * 0.024 * smear).toFixed(4)})`,
                  opacity: alpha * smear,
                  pointerEvents: 'none',
                }}
              >
                {children}
              </AbsoluteFill>
            ))
          : null}
        <AbsoluteFill style={{ transform: `scale(${scale.toFixed(4)})` }}>
          {children}
        </AbsoluteFill>
      </AbsoluteFill>
    );
  }

  const scale = interpolate(presentationProgress, [0.2, 1], [1.22, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const opacity = interpolate(presentationProgress, [0.2, 0.55], [0, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const smear = smearIntensity(presentationProgress, 0.4, fps);

  return (
    <AbsoluteFill style={{ opacity }}>
      {smear > 0.02
        ? SMEAR_ALPHAS.map((alpha, idx) => (
            <AbsoluteFill
              key={idx}
              style={{
                transform: `scale(${(scale + (idx + 1) * 0.028 * smear).toFixed(4)})`,
                opacity: alpha * smear,
                pointerEvents: 'none',
              }}
            >
              {children}
            </AbsoluteFill>
          ))
        : null}
      <AbsoluteFill style={{ transform: `scale(${scale.toFixed(4)})` }}>
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export function cssZoomBlur(): TransitionPresentation<EmptyProps> {
  return { component: ZoomBlurComponent, props: {} };
}

/** Pure-CSS Cross Zoom with radial smear trails around peak velocity */
const CrossZoomComponent: React.FC<TransitionPresentationComponentProps<EmptyProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
}) => {
  const { fps } = useVideoConfig();
  const isEntering = presentationDirection === 'entering';

  if (!isEntering) {
    const scale = interpolate(presentationProgress, [0, 0.6], [1, 1.2], {
      easing: whip,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const opacity = interpolate(presentationProgress, [0.2, 0.6], [1, 0], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const smear = smearIntensity(presentationProgress, 0.42, fps);
    return (
      <AbsoluteFill style={{ opacity }}>
        {smear > 0.02
          ? SMEAR_ALPHAS.map((alpha, idx) => (
              <AbsoluteFill
                key={idx}
                style={{
                  transform: `scale(${(scale - (idx + 1) * 0.022 * smear).toFixed(4)})`,
                  opacity: alpha * smear,
                  pointerEvents: 'none',
                }}
              >
                {children}
              </AbsoluteFill>
            ))
          : null}
        <AbsoluteFill style={{ transform: `scale(${scale.toFixed(4)})` }}>
          {children}
        </AbsoluteFill>
      </AbsoluteFill>
    );
  }

  const scale = interpolate(presentationProgress, [0.2, 1], [0.84, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const opacity = interpolate(presentationProgress, [0.3, 0.72], [0, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const smear = smearIntensity(presentationProgress, 0.5, fps);

  return (
    <AbsoluteFill style={{ opacity }}>
      {smear > 0.02
        ? SMEAR_ALPHAS.map((alpha, idx) => (
            <AbsoluteFill
              key={idx}
              style={{
                transform: `scale(${(scale - (idx + 1) * 0.02 * smear).toFixed(4)})`,
                opacity: alpha * smear,
                pointerEvents: 'none',
              }}
            >
              {children}
            </AbsoluteFill>
          ))
        : null}
      <AbsoluteFill style={{ transform: `scale(${scale.toFixed(4)})` }}>
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export function cssCrossZoom(): TransitionPresentation<EmptyProps> {
  return { component: CrossZoomComponent, props: {} };
}

/** Pure-CSS Dip to Black (faster exit 0..0.52, eased reveal 0.48..1.0) */
const DipToBlackComponent: React.FC<TransitionPresentationComponentProps<EmptyProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
}) => {
  const isEntering = presentationDirection === 'entering';
  const opacity = isEntering
    ? interpolate(presentationProgress, [0.48, 1], [0, 1], {
        easing: glide,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : interpolate(presentationProgress, [0, 0.52], [1, 0], {
        easing: snap,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  return (
    <AbsoluteFill style={{ backgroundColor: '#000000' }}>
      <AbsoluteFill style={{ opacity }}>{children}</AbsoluteFill>
    </AbsoluteFill>
  );
};

export function cssDipToBlack(): TransitionPresentation<EmptyProps> {
  return { component: DipToBlackComponent, props: {} };
}

/** Pure-CSS Flash White (great for energetic EDM/rock drops) */
const FlashWhiteComponent: React.FC<TransitionPresentationComponentProps<EmptyProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
}) => {
  const isEntering = presentationDirection === 'entering';
  const contentOpacity = isEntering
    ? interpolate(presentationProgress, [0.42, 0.65], [0, 1], {
        easing: glide,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : interpolate(presentationProgress, [0.25, 0.55], [1, 0], {
        easing: snap,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
  const flashIn = interpolate(presentationProgress, [0, 0.48], [0, 0.92], {
    easing: whip,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const flashOut = interpolate(presentationProgress, [0.52, 1], [0.92, 0], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const flashOpacity = presentationProgress <= 0.5 ? flashIn : flashOut;

  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ opacity: contentOpacity }}>{children}</AbsoluteFill>
      {isEntering ? (
        <AbsoluteFill
          style={{
            backgroundColor: '#ffffff',
            opacity: flashOpacity,
            pointerEvents: 'none',
          }}
        />
      ) : null}
    </AbsoluteFill>
  );
};

export function cssFlashWhite(): TransitionPresentation<EmptyProps> {
  return { component: FlashWhiteComponent, props: {} };
}

/** High-speed camera Whip Pan with directional smear trails (no heavy full-frame blur) */
const WhipPanComponent: React.FC<TransitionPresentationComponentProps<EmptyProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
}) => {
  const { fps } = useVideoConfig();
  const isEntering = presentationDirection === 'entering';

  if (!isEntering) {
    // Faster exit: completes within 0..0.6
    const tx = interpolate(presentationProgress, [0, 0.6], [0, -100], {
      easing: whip,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const smear = smearIntensity(presentationProgress, 0.35, fps);
    const scale = 1 - 0.05 * smear;
    return (
      <AbsoluteFill>
        {smear > 0.02
          ? SMEAR_ALPHAS.map((alpha, idx) => (
              <AbsoluteFill
                key={idx}
                style={{
                  transform: `translate3d(${(tx + (idx + 1) * 3.8 * smear).toFixed(2)}%, 0, 0) scale(${scale.toFixed(4)})`,
                  opacity: alpha * smear,
                  pointerEvents: 'none',
                }}
              >
                {children}
              </AbsoluteFill>
            ))
          : null}
        <AbsoluteFill
          style={{
            transform: `translate3d(${tx.toFixed(2)}%, 0, 0) scale(${scale.toFixed(4)})`,
            willChange: 'transform',
          }}
        >
          {children}
        </AbsoluteFill>
      </AbsoluteFill>
    );
  }

  // Entering: runs 0.2..1.0
  const tx = interpolate(presentationProgress, [0.2, 1], [100, 0], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const smear = smearIntensity(presentationProgress, 0.45, fps);
  const scale = 1 - 0.05 * smear;

  return (
    <AbsoluteFill>
      {smear > 0.02
        ? SMEAR_ALPHAS.map((alpha, idx) => (
            <AbsoluteFill
              key={idx}
              style={{
                transform: `translate3d(${(tx - (idx + 1) * 3.8 * smear).toFixed(2)}%, 0, 0) scale(${scale.toFixed(4)})`,
                opacity: alpha * smear,
                pointerEvents: 'none',
              }}
            >
              {children}
            </AbsoluteFill>
          ))
        : null}
      <AbsoluteFill
        style={{
          transform: `translate3d(${tx.toFixed(2)}%, 0, 0) scale(${scale.toFixed(4)})`,
          willChange: 'transform',
        }}
      >
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export function cssWhipPan(): TransitionPresentation<EmptyProps> {
  return { component: WhipPanComponent, props: {} };
}

/** Cinematic Curtain Split expanding from center horizontally */
const CurtainSplitComponent: React.FC<TransitionPresentationComponentProps<EmptyProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
}) => {
  if (presentationDirection === 'exiting') {
    const brightness = interpolate(presentationProgress, [0, 0.6], [1, 0.68], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    return (
      <AbsoluteFill style={{ filter: `brightness(${brightness.toFixed(3)})` }}>
        {children}
      </AbsoluteFill>
    );
  }

  const insetX = interpolate(presentationProgress, [0.05, 1], [50, 0], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const scale = interpolate(presentationProgress, [0.05, 1], [1.06, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill
      style={{
        clipPath: `inset(0% ${insetX.toFixed(2)}% 0% ${insetX.toFixed(2)}%)`,
        transform: `scale(${scale.toFixed(4)})`,
        willChange: 'clip-path, transform',
      }}
    >
      {children}
    </AbsoluteFill>
  );
};

export function cssCurtainSplit(): TransitionPresentation<EmptyProps> {
  return { component: CurtainSplitComponent, props: {} };
}

/**
 * Circular accent color flood from center, then reveals incoming scene (r ≈ 0.55).
 */
const ColorFloodComponent: React.FC<TransitionPresentationComponentProps<ColorFloodProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
  passedProps,
}) => {
  const accentColor = passedProps.accentColor || DEFAULT_ACCENT_COLOR;
  const isEntering = presentationDirection === 'entering';

  if (!isEntering) {
    if (presentationProgress <= 0.0001) {
      return <AbsoluteFill>{children}</AbsoluteFill>;
    }
    // Flood expands 0..0.55 to cover outgoing scene; outgoing fades by 0.58
    const floodRadius = interpolate(presentationProgress, [0, 0.52], [0, 82], {
      easing: whip,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const outOpacity = interpolate(presentationProgress, [0.48, 0.6], [1, 0], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    return (
      <AbsoluteFill style={{ opacity: outOpacity }}>
        <AbsoluteFill>{children}</AbsoluteFill>
        <AbsoluteFill
          style={{
            backgroundColor: accentColor,
            clipPath: `circle(${floodRadius.toFixed(2)}% at 50% 50%)`,
            pointerEvents: 'none',
          }}
        />
      </AbsoluteFill>
    );
  }

  if (presentationProgress >= 0.9999) {
    return <AbsoluteFill>{children}</AbsoluteFill>;
  }

  // Incoming scene reveals from center over 0.50..1.0 as flood recedes
  const revealRadius = interpolate(presentationProgress, [0.5, 1], [0, 82], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const enterScale = interpolate(presentationProgress, [0.5, 1], [1.05, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const floodBackingOpacity = interpolate(presentationProgress, [0.48, 0.54, 0.9, 1], [0, 1, 1, 0], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill>
      <AbsoluteFill
        style={{
          backgroundColor: accentColor,
          opacity: floodBackingOpacity,
          pointerEvents: 'none',
        }}
      />
      <AbsoluteFill
        style={{
          clipPath: `circle(${revealRadius.toFixed(2)}% at 50% 50%)`,
          transform: `scale(${enterScale.toFixed(4)})`,
          willChange: 'clip-path, transform',
        }}
      >
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export function cssColorFlood(props: ColorFloodProps = {}): TransitionPresentation<ColorFloodProps> {
  return { component: ColorFloodComponent, props };
}

/**
 * Outgoing cover shrinks to center, morphs with spring into incoming cover, then expands to full frame (r ≈ 0.6).
 */
const CoverMatchComponent: React.FC<TransitionPresentationComponentProps<CoverMatchProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
  passedProps,
}) => {
  const accentColor = passedProps.accentColor || DEFAULT_ACCENT_COLOR;
  const isEntering = presentationDirection === 'entering';

  if (!isEntering) {
    if (presentationProgress <= 0.0001) {
      return <AbsoluteFill>{children}</AbsoluteFill>;
    }
    const bgOpacity = interpolate(presentationProgress, [0, 0.45], [1, 0], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const bgScale = interpolate(presentationProgress, [0, 0.5], [1, 0.92], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const cardScale = interpolate(presentationProgress, [0, 0.45], [1.45, 1], {
      easing: glide,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const cardRadius = interpolate(presentationProgress, [0, 0.45], [0, 28], {
      easing: glide,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const cardOpacity = interpolate(presentationProgress, [0, 0.14, 0.45, 0.58], [0, 1, 1, 0], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });

    return (
      <AbsoluteFill style={{ backgroundColor: '#09090b' }}>
        <AbsoluteFill style={{ opacity: bgOpacity, transform: `scale(${bgScale.toFixed(4)})` }}>
          {children}
        </AbsoluteFill>
        {cardOpacity > 0.01 ? (
          <AbsoluteFill
            style={{
              justifyContent: 'center',
              alignItems: 'center',
              opacity: cardOpacity,
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                width: 440,
                height: 440,
                borderRadius: cardRadius,
                overflow: 'hidden',
                transform: `scale(${cardScale.toFixed(4)})`,
                background: `linear-gradient(135deg, #18181b 0%, ${accentColor} 100%)`,
                boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65)',
              }}
            >
              {passedProps.outgoingCoverUrl ? (
                <Img
                  src={passedProps.outgoingCoverUrl}
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : null}
            </div>
          </AbsoluteFill>
        ) : null}
      </AbsoluteFill>
    );
  }

  if (presentationProgress >= 0.9999) {
    return <AbsoluteFill>{children}</AbsoluteFill>;
  }

  // Spring morph at center around 0.45..0.65, then expand to full frame 0.6..1.0
  const morphElapsed = Math.max(0, (presentationProgress - 0.44) * 1.4);
  const morphSpring = spring(morphElapsed, SPRING.base);
  const expandP = interpolate(presentationProgress, [0.6, 1], [0, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const cardScale = 0.86 + 0.14 * morphSpring + expandP * 2.2;
  const cardRadius = Math.max(0, (36 - 12 * morphSpring) * (1 - expandP));
  const cardOpacity =
    presentationProgress < 0.44
      ? 0
      : interpolate(presentationProgress, [0.44, 0.52, 0.78, 0.95], [0, 1, 1, 0], {
          easing: glide,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
  const sceneOpacity = interpolate(presentationProgress, [0.56, 0.82], [0, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sceneScale = interpolate(presentationProgress, [0.56, 1], [0.92, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill>
      <AbsoluteFill
        style={{
          opacity: sceneOpacity,
          transform: `scale(${sceneScale.toFixed(4)})`,
        }}
      >
        {children}
      </AbsoluteFill>
      {cardOpacity > 0.01 ? (
        <AbsoluteFill
          style={{
            justifyContent: 'center',
            alignItems: 'center',
            opacity: cardOpacity,
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              width: 440,
              height: 440,
              borderRadius: cardRadius,
              overflow: 'hidden',
              transform: `scale(${cardScale.toFixed(4)})`,
              background: `linear-gradient(135deg, ${accentColor} 0%, #18181b 100%)`,
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65)',
            }}
          >
            {passedProps.incomingCoverUrl ? (
              <Img
                src={passedProps.incomingCoverUrl}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : null}
          </div>
        </AbsoluteFill>
      ) : null}
    </AbsoluteFill>
  );
};

export function cssCoverMatch(props: CoverMatchProps = {}): TransitionPresentation<CoverMatchProps> {
  return { component: CoverMatchComponent, props };
}

/**
 * Large incoming song title acts as a scaling stencil mask revealing incoming footage (r ≈ 0.3).
 */
const TitleMaskComponent: React.FC<TransitionPresentationComponentProps<TitleMaskProps>> = ({
  children,
  presentationDirection,
  presentationProgress,
  passedProps,
}) => {
  const maskId = `title-mask-${useId().replace(/:/g, '')}`;
  const isEntering = presentationDirection === 'entering';
  const rawTitle = (passedProps.title || 'NEXT').trim();
  const displayTitle = rawTitle.length > 16 ? rawTitle.slice(0, 16) : rawTitle;

  if (!isEntering) {
    if (presentationProgress <= 0.0001) {
      return <AbsoluteFill>{children}</AbsoluteFill>;
    }
    // Fast exit 0..0.45
    const opacity = interpolate(presentationProgress, [0, 0.45], [1, 0], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const scale = interpolate(presentationProgress, [0, 0.45], [1, 0.95], {
      easing: snap,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    return (
      <AbsoluteFill style={{ opacity, transform: `scale(${scale.toFixed(4)})` }}>
        {children}
      </AbsoluteFill>
    );
  }

  if (presentationProgress >= 0.9999) {
    return <AbsoluteFill>{children}</AbsoluteFill>;
  }

  // Incoming footage visible inside scaling title letters; reveals cleanly around r ≈ 0.3
  const enterOpacity = interpolate(presentationProgress, [0.12, 0.32], [0, 1], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const textScale = interpolate(presentationProgress, [0.15, 0.92], [0.75, 22], {
    easing: whip,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const stencilOpacity = interpolate(presentationProgress, [0.76, 0.96], [1, 0], {
    easing: glide,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const fontSize = displayTitle.length > 10 ? 140 : displayTitle.length > 6 ? 180 : 230;

  return (
    <AbsoluteFill style={{ opacity: enterOpacity }}>
      <AbsoluteFill>{children}</AbsoluteFill>
      {stencilOpacity > 0.01 ? (
        <AbsoluteFill style={{ opacity: stencilOpacity, pointerEvents: 'none' }}>
          <svg
            width="100%"
            height="100%"
            viewBox="0 0 1920 1080"
            preserveAspectRatio="xMidYMid slice"
          >
            <defs>
              <mask id={maskId}>
                <rect width="1920" height="1080" fill="white" />
                <text
                  x="960"
                  y="540"
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="black"
                  fontFamily='"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif'
                  fontWeight="900"
                  fontSize={fontSize}
                  transform={`translate(960 540) scale(${textScale.toFixed(4)}) translate(-960 -540)`}
                >
                  {displayTitle}
                </text>
              </mask>
            </defs>
            <rect width="1920" height="1080" fill="#07070a" mask={`url(#${maskId})`} />
          </svg>
        </AbsoluteFill>
      ) : null}
    </AbsoluteFill>
  );
};

export function cssTitleMask(props: TitleMaskProps = {}): TransitionPresentation<TitleMaskProps> {
  return { component: TitleMaskComponent, props };
}
