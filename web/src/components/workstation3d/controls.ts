import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { facePosition } from './coordinates';
import type { WorkstationMaterials } from './materials';

const KNOB_POOL_SIZE = 8;
const BUTTON_POOL_SIZE = 112;
const LIGHT_KEY_SIDE_COLOR = 0xd4d0c7;

const BUTTON_SELECTOR = [
  '.topbar button',
  '.deck-edit-controls [role="tab"]',
  '.deck-bar button',
  '.deck-bar [role="tab"]',
  '.rack-header button',
  '.rack-footer button',
  '.rack-filter button',
  '.monitor-col button',
  '.sequence-monitor button',
  '.full-inspector button',
  '.lyrics-col button',
  '.reason-col button',
  '.stage-layout button',
  '.source-panels button',
  '.intro-grid button',
  '.te-switch',
].join(', ');

const BUTTON_EXCLUDE = [
  '[data-testid="exit-fullscreen-btn"]',
  '.fx-encoder-screen *',
  '.task-console button',
  '.tools-menu button',
  '.workstation-resize',
  '.column-divider',
  '.rack-item',
  '.candidate-row',
  '.stage-drop-hero',
  '.te-btn-ghost',
  '.fullscreen-controls button',
  '.sequence-trim-handle',
  '.sequence-trim-bridge *',
  '.sequence-tape *',
  '.sequence-scrub *',
  '.scrubber-track *',
  '.scrubber-handle',
  '.scrubber-handle-in',
  '.scrubber-handle-out',
].join(', ');

function createKnobLatheGeometry() {
  const points = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.5, 0.0),
    new THREE.Vector2(0.5, 0.22),
    new THREE.Vector2(0.45, 0.28),
    new THREE.Vector2(0.45, 0.88),
    new THREE.Vector2(0.41, 0.98),
    new THREE.Vector2(0.32, 1.0),
    new THREE.Vector2(0.18, 0.94),
    new THREE.Vector2(0.0, 0.92),
  ];
  const geo = new THREE.LatheGeometry(points, 36);
  geo.rotateX(Math.PI / 2);
  return geo;
}

function createUnitKeycapGeometry() {
  const r = 0.15;
  const h = 0.47;
  const shape = new THREE.Shape();
  shape.moveTo(-h + r, -h);
  shape.lineTo(h - r, -h);
  shape.quadraticCurveTo(h, -h, h, -h + r);
  shape.lineTo(h, h - r);
  shape.quadraticCurveTo(h, h, h - r, h);
  shape.lineTo(-h + r, h);
  shape.quadraticCurveTo(-h, h, -h, h - r);
  shape.lineTo(-h, -h + r);
  shape.quadraticCurveTo(-h, -h, -h + r, -h);

  // Normalized to [0, 1] depth with smooth top/bottom chamfered bevels
  const bevelThickness = 0.12;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 1 - bevelThickness * 2,
    bevelEnabled: true,
    bevelThickness,
    bevelSize: 0.03,
    bevelSegments: 3,
    curveSegments: 8,
  });
  geo.translate(0, 0, bevelThickness);
  return geo;
}

function createUnitWellGeometry() {
  const r = 0.16;
  const h = 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-h + r, -h);
  shape.lineTo(h - r, -h);
  shape.quadraticCurveTo(h, -h, h, -h + r);
  shape.lineTo(h, h - r);
  shape.quadraticCurveTo(h, h, h - r, h);
  shape.lineTo(-h + r, h);
  shape.quadraticCurveTo(-h, h, -h, h - r);
  shape.lineTo(-h, -h + r);
  shape.quadraticCurveTo(-h, -h, -h + r, -h);
  return new THREE.ExtrudeGeometry(shape, {
    depth: 1,
    bevelEnabled: false,
    curveSegments: 6,
  });
}

function isInsideClip(element: HTMLElement, shell: HTMLElement, location: { x: number; y: number }, w: number, h: number) {
  const clip = element.closest<HTMLElement>('.full-edit, .song-inspector, .side-stack, .deck, .lyrics-list, .rack-list');
  if (!clip) return true;
  const clipPos = facePosition(clip, shell);
  return (
    location.x >= clipPos.x - 2 &&
    location.y >= clipPos.y - 2 &&
    location.x + w <= clipPos.x + clip.clientWidth + 2 &&
    location.y + h <= clipPos.y + clip.clientHeight + 2
  );
}

function pointerToneColor(tone: string | null, dark: boolean) {
  switch (tone) {
    case 'orange':
      return dark ? 0xff6229 : 0xf4561c;
    case 'blue':
      return dark ? 0x4594e6 : 0x2573c2;
    case 'green':
      return dark ? 0x3bb57e : 0x239460;
    default:
      return dark ? 0x26292e : 0x1e2024;
  }
}

function resolveButtonSideColor(element: HTMLElement, dark: boolean) {
  if (element.matches('.te-btn-accent')) return dark ? 0x8f96a0 : 0xc8481d;
  if (element.matches('.te-btn-dark, .mod-key.on, .clip-pill.active, [aria-selected="true"], .seg-btn.active, .tab-btn.active')) {
    return dark ? 0x16181c : 0x26282c;
  }
  return dark ? 0x353940 : LIGHT_KEY_SIDE_COLOR;
}

export function createFrontControls(shell: HTMLElement, materials: WorkstationMaterials) {
  const group = new THREE.Group();
  const activeSolids = new Set<HTMLElement>();
  const activeButtons = new Set<HTMLElement>();
  const buttonOffsets = new WeakMap<HTMLElement, { x: string; y: string }>();

  const unitCapGeometry = createUnitKeycapGeometry();
  const unitWellGeometry = createUnitWellGeometry();
  const knobGeometry = createKnobLatheGeometry();
  const pointerGeometry = new THREE.BoxGeometry(2.6, 1, 1.3);
  const faderGeometry = new RoundedBoxGeometry(1, 1, 1, 3, 0.18);
  const bezelBarGeometry = new THREE.BoxGeometry(1, 1, 1);
  const screenGlassGeometry = new THREE.PlaneGeometry(1, 1);

  const buttonSideMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0.03,
    clearcoat: 0,
  });
  const buttonWellMaterial = new THREE.MeshStandardMaterial({
    color: 0xc7c3b9,
    roughness: 0.9,
    metalness: 0.0,
    envMapIntensity: 0.05,
  });

  const buttonWells = new THREE.InstancedMesh(
    unitWellGeometry,
    [materials.face, buttonWellMaterial],
    BUTTON_POOL_SIZE,
  );
  buttonWells.count = 0;

  const buttonCaps = new THREE.InstancedMesh(
    unitCapGeometry,
    [materials.face, buttonSideMaterial],
    BUTTON_POOL_SIZE,
  );
  buttonCaps.castShadow = true;
  buttonCaps.receiveShadow = true;
  buttonCaps.count = 0;
  group.add(buttonWells, buttonCaps);

  const knobPool = Array.from({ length: KNOB_POOL_SIZE }, () => {
    const knobGroup = new THREE.Group();
    const cap = new THREE.Mesh(
      knobGeometry,
      new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0.05 }),
    );
    cap.castShadow = true;
    const pointer = new THREE.Mesh(
      pointerGeometry,
      new THREE.MeshStandardMaterial({ roughness: 0.36, metalness: 0.04 }),
    );
    knobGroup.add(cap, pointer);
    knobGroup.visible = false;
    group.add(knobGroup);
    return { group: knobGroup, cap, pointer };
  });

  const modifierFader = new THREE.Group();
  const modifierCap = new THREE.Group();
  const grooveMaterial = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.78, metalness: 0.14 });
  const modifierRail = new THREE.Mesh(faderGeometry, grooveMaterial);
  const modifierDarkMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x353940,
    roughness: 0.38,
    metalness: 0.42,
    clearcoat: 0.12,
  });
  const modifierLightSide = buttonSideMaterial.clone();
  modifierLightSide.color.set(LIGHT_KEY_SIDE_COLOR);
  const modifierBody = new THREE.Mesh(faderGeometry, modifierDarkMaterial);
  modifierBody.scale.set(26, 22, 7.5);
  modifierBody.position.z = 3;
  modifierBody.castShadow = true;
  const modifierLightBody = new THREE.Mesh(unitCapGeometry, [materials.face, modifierLightSide]);
  modifierLightBody.scale.copy(modifierBody.scale);
  modifierLightBody.position.z = -0.75;
  modifierLightBody.castShadow = true;
  const modifierMarker = new THREE.Mesh(faderGeometry, materials.orange);
  modifierMarker.scale.set(2.1, 13.5, 0.8);
  modifierMarker.position.z = 6.85;
  const modifierGrips = new THREE.Group();
  for (const offset of [-8, -4, 4, 8]) {
    const ridge = new THREE.Mesh(faderGeometry, grooveMaterial);
    ridge.scale.set(1.1, 15, 0.7);
    ridge.position.set(offset, 0, 6.8);
    modifierGrips.add(ridge);
  }
  modifierCap.add(modifierBody, modifierLightBody, modifierMarker, modifierGrips);
  modifierFader.add(modifierRail, modifierCap);
  modifierFader.visible = false;
  group.add(modifierFader);
  let modeledFader: HTMLElement | null = null;

  const bezelMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x1d2026,
    roughness: 0.36,
    metalness: 0.44,
    clearcoat: 0.16,
    clearcoatRoughness: 0.28,
  });
  const bezels = Array.from({ length: 4 }, () => {
    const frame = new THREE.Group();
    const bars = Array.from({ length: 4 }, () => new THREE.Mesh(bezelBarGeometry, bezelMaterial));
    const glass = new THREE.Mesh(screenGlassGeometry, materials.screenGlass);
    glass.visible = false;
    frame.add(...bars, glass);
    frame.visible = false;
    group.add(frame);
    return { frame, bars, glass, element: null as HTMLElement | null };
  });

  const btnMatrix = new THREE.Matrix4();
  const wellMatrix = new THREE.Matrix4();
  const btnColor = new THREE.Color();
  const btnPos = new THREE.Vector3();
  const btnScale = new THREE.Vector3();
  const identityQuat = new THREE.Quaternion();

  function syncSolidAttrs(next: Set<HTMLElement>) {
    for (const el of activeSolids) {
      if (!next.has(el)) {
        el.removeAttribute('data-3d-solid');
        el.removeAttribute('data-3d-keycap');
        activeSolids.delete(el);
      }
    }
    for (const el of next) {
      if (!activeSolids.has(el)) {
        el.setAttribute('data-3d-solid', '');
        el.setAttribute('data-3d-keycap', '');
        activeSolids.add(el);
      }
    }
  }

  function syncButtonAttrs(next: Set<HTMLElement>) {
    for (const el of activeButtons) {
      if (!next.has(el)) {
        el.removeAttribute('data-3d-btn');
        el.removeAttribute('data-3d-keycap');
        el.style.removeProperty('--k3d-x');
        el.style.removeProperty('--k3d-y');
        buttonOffsets.delete(el);
        activeButtons.delete(el);
      }
    }
    for (const el of next) {
      if (!activeButtons.has(el)) {
        el.setAttribute('data-3d-btn', '');
        el.setAttribute('data-3d-keycap', '');
        activeButtons.add(el);
      }
    }
  }

  return {
    group,
    update(
      shellWidth: number,
      shellHeight: number,
      dark: boolean,
      cameraLocal: THREE.Vector3,
    ) {
      const nextSolids = new Set<HTMLElement>();
      const nextButtons = new Set<HTMLElement>();
      const pendingButtonOffsets: Array<{ element: HTMLElement; x: string; y: string }> = [];
      let pendingFaderCapOffset: { element: HTMLElement; x: string; y: string } | null = null;
      const pendingDisplayAttrs: Array<{ bezel: (typeof bezels)[number]; nextDisplay: HTMLElement | null }> = [];

      // --- Phase 1: DOM reads & Three.js geometry updates (no DOM writes) ---
      const menu = shell.querySelector<HTMLElement>('.fx-encoder-menu:not([hidden])');
      const menuLocation = menu ? facePosition(menu, shell) : null;
      const menuWidth = menu ? menu.offsetWidth : 0;
      const menuHeight = menu ? menu.offsetHeight : 0;
      const coveredByMenu = ({ x, y }: { x: number; y: number }, w: number, h: number) =>
        menu && menuLocation && x < menuLocation.x + menuWidth && x + w > menuLocation.x &&
        y < menuLocation.y + menuHeight && y + h > menuLocation.y;

      const knobElements = Array.from(shell.querySelectorAll<HTMLElement>('.hardware-knob .knob-grip'));
      let poolIndex = 0;
      for (const element of knobElements) {
        if (poolIndex >= knobPool.length) break;
        const w = element.offsetWidth;
        const h = element.offsetHeight;
        if (!w || !h) continue;
        const loc = facePosition(element, shell);
        if (!isInsideClip(element, shell, loc, w, h) || coveredByMenu(loc, w, h)) continue;
        const slot = knobPool[poolIndex++];
        slot.group.visible = true;
        nextSolids.add(element);
        const tone = element.closest<HTMLElement>('.hardware-knob')?.getAttribute('data-tone') ?? null;
        const thickness = Math.max(9.5, Math.min(14, w * 0.34));
        slot.group.position.set(loc.x + w / 2 - shellWidth / 2, shellHeight / 2 - loc.y - h / 2, 0);
        slot.cap.scale.set(w, h, thickness);
        slot.cap.position.z = -0.5;
        slot.cap.material.color.set(dark ? 0xdce1e8 : 0xf0f3f7);
        slot.pointer.material.color.set(pointerToneColor(tone, dark));
        slot.pointer.scale.set(1, h * 0.27, 1);
        const angle = Number.parseFloat(element.parentElement?.style.getPropertyValue('--angle') || '0');
        const radians = THREE.MathUtils.degToRad(angle || 0);
        slot.pointer.rotation.z = -radians;
        slot.pointer.position.set(
          Math.sin(radians) * h * 0.23,
          Math.cos(radians) * h * 0.23,
          thickness - 0.75,
        );
      }
      for (let i = poolIndex; i < knobPool.length; i++) {
        knobPool[i].group.visible = false;
      }

      const faderElement = shell.querySelector<HTMLElement>('.fx-modifier-fader');
      const track = faderElement?.querySelector<HTMLElement>('.fx-fader-track');
      const cap = track?.querySelector<HTMLElement>('.fx-fader-cap');
      const cz = Math.max(200, cameraLocal.z);
      modifierFader.visible = false;
      if (faderElement && track && cap && track.offsetWidth > 0) {
        const bounds = facePosition(faderElement, shell);
        const w = faderElement.offsetWidth;
        const h = faderElement.offsetHeight;
        if (isInsideClip(faderElement, shell, bounds, w, h) && !coveredByMenu(bounds, w, h)) {
          const loc = facePosition(track, shell);
          const trackW = track.offsetWidth;
          const trackH = track.offsetHeight;
          modifierFader.visible = true;
          modifierBody.visible = dark;
          modifierLightBody.visible = !dark;
          modifierMarker.visible = dark;
          modifierGrips.visible = dark;
          modifierFader.position.set(loc.x - shellWidth / 2, shellHeight / 2 - loc.y - trackH / 2, 0);
          modifierRail.position.set(trackW / 2, 0, 0);
          modifierRail.scale.set(trackW + 4, trackH, 1.3);
          modifierCap.position.x = cap.offsetLeft + cap.offsetWidth / 2;
          if (!dark) {
            const depth = modifierLightBody.position.z + modifierLightBody.scale.z;
            const ratio = depth / Math.max(100, cz - depth);
            const x = modifierFader.position.x + modifierCap.position.x;
            pendingFaderCapOffset = {
              element: cap,
              x: `${(ratio * (x - cameraLocal.x)).toFixed(2)}px`,
              y: `${(-ratio * (modifierFader.position.y - cameraLocal.y)).toFixed(2)}px`,
            };
          }
        }
      }
      const nextFader = modifierFader.visible ? faderElement : null;

      buttonWellMaterial.color.set(dark ? 0x101112 : 0xc7c3b9);
      const candidates = shell.querySelectorAll<HTMLElement>(BUTTON_SELECTOR);
      let btnCount = 0;
      for (const element of candidates) {
        if (btnCount >= BUTTON_POOL_SIZE) break;
        if (element.matches(BUTTON_EXCLUDE)) continue;
        if (element.closest('.modal-backdrop, .batch-menu, .project-menu, [hidden]')) continue;
        const w = element.offsetWidth;
        const h = element.offsetHeight;
        if (w < 14 || h < 14) continue;
        const loc = facePosition(element, shell);
        if (!isInsideClip(element, shell, loc, w, h) || coveredByMenu(loc, w, h)) continue;

        const pressed = element.matches(':active, .mod-key.on, [aria-pressed="true"]');
        const thickness = pressed ? 2.4 : 7.0;
        const bx = loc.x + w / 2 - shellWidth / 2;
        const by = shellHeight / 2 - loc.y - h / 2;

        // Subtle recessed grid well outline at key base
        btnPos.set(bx, by, -0.35);
        btnScale.set(w + 2.0, h + 2.0, 0.7);
        wellMatrix.compose(btnPos, identityQuat, btnScale);
        buttonWells.setMatrixAt(btnCount, wellMatrix);

        // Beveled 3D keycap body
        btnPos.set(bx, by, -0.35);
        btnScale.set(w, h, thickness);
        btnMatrix.compose(btnPos, identityQuat, btnScale);
        buttonCaps.setMatrixAt(btnCount, btnMatrix);
        btnColor.set(resolveButtonSideColor(element, dark));
        buttonCaps.setColorAt(btnCount, btnColor);
        btnCount++;

        const ratio = (thickness - 0.35) / Math.max(100, cz - thickness);
        const nextX = `${(ratio * (bx - cameraLocal.x)).toFixed(2)}px`;
        const nextY = `${(-ratio * (by - cameraLocal.y)).toFixed(2)}px`;
        const prev = buttonOffsets.get(element);
        if (!prev || prev.x !== nextX || prev.y !== nextY) {
          pendingButtonOffsets.push({ element, x: nextX, y: nextY });
          buttonOffsets.set(element, { x: nextX, y: nextY });
        }
        nextButtons.add(element);
      }
      buttonWells.count = btnCount;
      buttonWells.instanceMatrix.needsUpdate = true;
      buttonCaps.count = btnCount;
      buttonCaps.instanceMatrix.needsUpdate = true;
      if (buttonCaps.instanceColor) buttonCaps.instanceColor.needsUpdate = true;

      const displays = shell.querySelectorAll<HTMLElement>('.screen-bezel, .fx-encoder-readout');
      bezelMaterial.color.set(dark ? 0x14171c : 0x08090a);
      bezelMaterial.roughness = dark ? 0.3 : 0.25;
      bezelMaterial.metalness = dark ? 0.28 : 0.15;
      for (const [index, bezel] of bezels.entries()) {
        const display = displays[index];
        const w = display?.offsetWidth ?? 0;
        const h = display?.offsetHeight ?? 0;
        const loc = display ? facePosition(display, shell) : { x: 0, y: 0 };
        const show = display && w > 8 && h > 8 && isInsideClip(display, shell, loc, w, h) && !coveredByMenu(loc, w, h);
        const nextDisplay = show ? display : null;
        if (bezel.element !== nextDisplay) {
          pendingDisplayAttrs.push({ bezel, nextDisplay });
        }
        bezel.frame.visible = Boolean(show);
        if (!show) continue;
        const monitor = display.classList.contains('screen-bezel');
        const rim = monitor ? 4.5 : 1.5;
        const depth = monitor ? 4.0 : 1.0;
        bezel.frame.position.set(loc.x + w / 2 - shellWidth / 2, shellHeight / 2 - loc.y - h / 2, monitor ? depth / 2 - 0.6 : 0);
        const [top, bottom, left, right] = bezel.bars;
        top.scale.set(w, rim, depth);
        top.position.set(0, (h - rim) / 2, 0);
        bottom.scale.set(w, rim, depth);
        bottom.position.set(0, -(h - rim) / 2, 0);
        left.scale.set(rim, h - rim * 2, depth);
        left.position.set(-(w - rim) / 2, 0, 0);
        right.scale.set(rim, h - rim * 2, depth);
        right.position.set((w - rim) / 2, 0, 0);

        // View-dependent satin anti-glare OLED glass reflection on both primary monitor & mini FX readouts
        bezel.glass.visible = true;
        bezel.glass.scale.set(Math.max(1, w - rim * 2), Math.max(1, h - rim * 2), 1);
        bezel.glass.position.set(0, 0, monitor ? depth / 2 - 0.15 : depth / 2 + 0.15);
      }

      // --- Phase 2: Batched DOM writes (no layout reads) ---
      if (pendingFaderCapOffset) {
        pendingFaderCapOffset.element.style.setProperty('--k3d-x', pendingFaderCapOffset.x);
        pendingFaderCapOffset.element.style.setProperty('--k3d-y', pendingFaderCapOffset.y);
      }
      if (modeledFader !== nextFader) {
        modeledFader?.removeAttribute('data-3d-fader');
        nextFader?.setAttribute('data-3d-fader', '');
        modeledFader = nextFader;
      }
      for (const { element, x, y } of pendingButtonOffsets) {
        element.style.setProperty('--k3d-x', x);
        element.style.setProperty('--k3d-y', y);
      }
      for (const { bezel, nextDisplay } of pendingDisplayAttrs) {
        bezel.element?.removeAttribute('data-3d-display');
        nextDisplay?.setAttribute('data-3d-display', '');
        bezel.element = nextDisplay;
      }
      syncSolidAttrs(nextSolids);
      syncButtonAttrs(nextButtons);
    },
    dispose() {
      syncSolidAttrs(new Set());
      syncButtonAttrs(new Set());
      modeledFader?.removeAttribute('data-3d-fader');
      for (const bezel of bezels) bezel.element?.removeAttribute('data-3d-display');
      buttonSideMaterial.dispose();
      buttonWellMaterial.dispose();
      modifierDarkMaterial.dispose();
      modifierLightSide.dispose();
      grooveMaterial.dispose();
      for (const slot of knobPool) {
        slot.cap.material.dispose();
        slot.pointer.material.dispose();
      }
      bezelMaterial.dispose();
      for (const geo of [
        unitCapGeometry, unitWellGeometry, knobGeometry, pointerGeometry,
        faderGeometry, bezelBarGeometry, screenGlassGeometry,
      ]) {
        geo.dispose();
      }
    },
  };
}
