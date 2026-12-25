import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import sideMarkingsUrl from '../../assets/side-markings.webp';
import { BACK_PANEL_Z, UPPER_MID_Z } from './chassis';
import type { WorkstationMaterials } from './materials';

const sideMarkingsHeight = 92;

function stadiumShape(length: number, height: number) {
  const r = height / 2;
  const half = Math.max(0, length / 2 - r);
  const shape = new THREE.Shape();
  shape.absarc(-half, 0, r, Math.PI / 2, (3 * Math.PI) / 2, false);
  shape.absarc(half, 0, r, -Math.PI / 2, Math.PI / 2, false);
  shape.closePath();
  return shape;
}

interface PartHandle {
  object: THREE.Object3D;
  dispose: () => void;
}

function createPowerSwitch(materials: WorkstationMaterials): PartHandle {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];

  const trackGeo = new RoundedBoxGeometry(2.2, 34, 12.5, 2, 0.7);
  const track = new THREE.Mesh(trackGeo, materials.metalDark);
  track.position.x = 0.4;

  const slotGeo = new THREE.BoxGeometry(1.4, 28, 8.2);
  const slot = new THREE.Mesh(slotGeo, materials.cavity);
  slot.position.x = 1.1;

  const nubGeo = new RoundedBoxGeometry(5.6, 13.5, 8.6, 2, 1.1);
  const nub = new THREE.Mesh(nubGeo, materials.orange);
  nub.position.set(3.2, 6.2, 0);
  nub.castShadow = true;

  const ribGeo = new THREE.BoxGeometry(0.8, 1.1, 6.4);
  for (const offset of [-3.2, 0, 3.2]) {
    const rib = new THREE.Mesh(ribGeo, materials.orange);
    rib.position.set(6.0, 6.2 + offset, 0);
    group.add(rib);
  }

  geometries.push(trackGeo, slotGeo, nubGeo, ribGeo);
  group.add(track, slot, nub);

  return {
    object: group,
    dispose() {
      for (const geo of geometries) geo.dispose();
    },
  };
}

function createStatusLed(materials: WorkstationMaterials): PartHandle {
  const group = new THREE.Group();

  const bezelGeo = new THREE.CylinderGeometry(3.2, 3.5, 1.4, 20);
  bezelGeo.rotateZ(-Math.PI / 2);
  const bezel = new THREE.Mesh(bezelGeo, materials.metalDark);
  bezel.position.x = 0.5;

  const lensGeo = new THREE.SphereGeometry(2.0, 16, 12);
  lensGeo.scale(0.55, 1, 1);
  const lens = new THREE.Mesh(lensGeo, materials.led);
  lens.position.x = 1.1;

  group.add(bezel, lens);

  return {
    object: group,
    dispose() {
      bezelGeo.dispose();
      lensGeo.dispose();
    },
  };
}

function createAudioJack(
  materials: WorkstationMaterials,
  ringMaterial: THREE.Material,
): PartHandle {
  const group = new THREE.Group();

  const face = new THREE.Shape();
  face.absarc(0, 0, 7.1, 0, Math.PI * 2, false);
  const opening = new THREE.Path();
  opening.absarc(0, 0, 4.6, 0, Math.PI * 2, true);
  face.holes.push(opening);
  const collarGeo = new THREE.ExtrudeGeometry(face, {
    depth: 1.35,
    bevelEnabled: true,
    bevelThickness: 0.25,
    bevelSize: 0.25,
    bevelSegments: 2,
    curveSegments: 20,
  });
  collarGeo.rotateY(Math.PI / 2);
  const collar = new THREE.Mesh(collarGeo, [materials.metal, materials.metalDark]);
  collar.position.x = 0.28;

  const ringGeo = new THREE.TorusGeometry(4.55, 0.3, 8, 28);
  ringGeo.rotateY(Math.PI / 2);
  const ring = new THREE.Mesh(ringGeo, ringMaterial);
  ring.position.x = 0.8;

  const boreGeo = new THREE.CylinderGeometry(4.95, 4.95, 0.4, 28);
  boreGeo.rotateZ(-Math.PI / 2);
  const bore = new THREE.Mesh(boreGeo, materials.cavity);
  bore.position.x = 0.1;

  group.add(collar, ring, bore);

  return {
    object: group,
    dispose() {
      collarGeo.dispose();
      ringGeo.dispose();
      boreGeo.dispose();
    },
  };
}

function createUsbCPort(materials: WorkstationMaterials): PartHandle {
  const group = new THREE.Group();

  const frameShape = stadiumShape(22, 9.2);
  const opening = stadiumShape(18.6, 6.3);
  frameShape.holes.push(opening);
  const frameGeo = new THREE.ExtrudeGeometry(frameShape, {
    depth: 1.35,
    bevelEnabled: true,
    bevelThickness: 0.4,
    bevelSize: 0.4,
    bevelSegments: 2,
    curveSegments: 12,
  });
  frameGeo.rotateY(Math.PI / 2);
  frameGeo.rotateX(Math.PI / 2);
  const frame = new THREE.Mesh(frameGeo, [materials.metal, materials.metalDark]);
  frame.position.x = 0.25;

  const recessGeo = new THREE.ShapeGeometry(stadiumShape(19, 6.7), 12);
  recessGeo.rotateY(Math.PI / 2);
  recessGeo.rotateX(Math.PI / 2);
  const recess = new THREE.Mesh(recessGeo, materials.cavity);
  recess.position.x = 0.45;

  const tongueGeo = new THREE.BoxGeometry(0.6, 13.4, 1.5);
  const tongue = new THREE.Mesh(tongueGeo, materials.metalDark);
  tongue.position.x = 0.65;

  group.add(frame, recess, tongue);

  return {
    object: group,
    dispose() {
      frameGeo.dispose();
      recessGeo.dispose();
      tongueGeo.dispose();
    },
  };
}

function createVentGrille(materials: WorkstationMaterials): PartHandle {
  const count = 9;
  const slotGeo = new THREE.ExtrudeGeometry(stadiumShape(15, 2.4), {
    depth: 1.2,
    bevelEnabled: false,
    curveSegments: 8,
  });
  slotGeo.rotateY(-Math.PI / 2);
  const mesh = new THREE.InstancedMesh(slotGeo, materials.cavity, count);
  const matrix = new THREE.Matrix4();
  const spacing = 7.2;
  const startY = ((count - 1) * spacing) / 2;
  for (let i = 0; i < count; i++) {
    matrix.makeTranslation(-0.1, startY - i * spacing, 0);
    mesh.setMatrixAt(i, matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;

  return {
    object: mesh,
    dispose() {
      slotGeo.dispose();
    },
  };
}

function createStrapAnchor(materials: WorkstationMaterials): PartHandle {
  const group = new THREE.Group();

  const recessGeo = new THREE.ExtrudeGeometry(stadiumShape(28, 7.5), {
    depth: 1.4,
    bevelEnabled: false,
    curveSegments: 10,
  });
  recessGeo.rotateY(-Math.PI / 2);
  recessGeo.rotateX(Math.PI / 2);
  const recess = new THREE.Mesh(recessGeo, materials.cavity);
  recess.position.x = -0.25;

  const pinGeo = new THREE.CylinderGeometry(1.5, 1.5, 24, 14);
  const pin = new THREE.Mesh(pinGeo, materials.metal);
  pin.position.x = -0.95;

  group.add(recess, pin);

  return {
    object: group,
    dispose() {
      recessGeo.dispose();
      pinGeo.dispose();
    },
  };
}

function createTopAccentPlate(materials: WorkstationMaterials): PartHandle {
  const group = new THREE.Group();

  const plateGeo = new RoundedBoxGeometry(66, 1.4, 11, 2, 0.5);
  const plate = new THREE.Mesh(plateGeo, materials.metalDark);
  plate.position.y = 0.35;

  const stripeGeo = new THREE.BoxGeometry(16, 1.7, 3.2);
  const stripe = new THREE.Mesh(stripeGeo, materials.orange);
  stripe.position.set(-21, 0.45, 0);

  group.add(plate, stripe);

  return {
    object: group,
    dispose() {
      plateGeo.dispose();
      stripeGeo.dispose();
    },
  };
}

function createBackplateEngraving() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 384;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  const draw = (dark: boolean) => {
    if (!ctx) return;
    ctx.clearRect(0, 0, 1024, 384);
    const inkStrong = dark ? 'rgba(235, 239, 245, 0.72)' : 'rgba(28, 26, 23, 0.68)';
    const inkMid = dark ? 'rgba(225, 230, 238, 0.44)' : 'rgba(34, 31, 27, 0.46)';
    const inkHair = dark ? 'rgba(225, 230, 238, 0.2)' : 'rgba(28, 26, 23, 0.2)';

    // Minimalist TE-style direct laser etching (no boxy sticker border)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Subtle precision alignment crosshairs flanking the center title
    ctx.strokeStyle = inkHair;
    ctx.lineWidth = 1.5;
    for (const cx of [140, 884]) {
      ctx.beginPath();
      ctx.moveTo(cx - 12, 118);
      ctx.lineTo(cx + 12, 118);
      ctx.moveTo(cx, 106);
      ctx.lineTo(cx, 130);
      ctx.stroke();
    }

    // Small signature accent dot next to model code
    ctx.fillStyle = '#e05324';
    ctx.beginPath();
    ctx.arc(386, 118, 7.5, 0, Math.PI * 2);
    ctx.fill();

    // Clean wide-tracked model code
    ctx.fillStyle = inkStrong;
    ctx.font = '600 44px system-ui, -apple-system, sans-serif';
    ctx.fillText('M R V — 0 2', 524, 118);

    // Hairline precision ruler with subtle tick marks
    ctx.strokeStyle = inkHair;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(140, 174);
    ctx.lineTo(884, 174);
    ctx.stroke();
    for (let i = 0; i <= 24; i++) {
      const x = 140 + (744 / 24) * i;
      const len = i % 6 === 0 ? 9 : 4;
      ctx.beginPath();
      ctx.moveTo(x, 174);
      ctx.lineTo(x, 174 + len);
      ctx.stroke();
    }

    // Ultra-clean micro technical typography
    ctx.fillStyle = inkMid;
    ctx.font = '500 18px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('FIELD EDITION   ·   CNC 6061-T6 ALUMINUM   ·   5V DC USB-C', 512, 224);

    ctx.font = '500 15px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('REMOTION 60FPS ENGINE   ·   EBU R128 -14 LUFS   ·   SN 02-2026-0042', 512, 260);

    // Minimal regulatory icons
    ctx.font = '600 17px system-ui, -apple-system, sans-serif';
    ctx.fillText('CE     FC     RoHS', 512, 314);

    texture.needsUpdate = true;
  };
  draw(false);

  const geo = new THREE.PlaneGeometry(360, 135);
  const mat = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.y = Math.PI;

  return {
    object: mesh,
    applyTheme: draw,
    dispose() {
      geo.dispose();
      mat.dispose();
      texture.dispose();
    },
  };
}

function createBackFieldRings(materials: WorkstationMaterials): PartHandle {
  // Subtle OP-1 Field inspired twin machined circular micro-recess rings
  const group = new THREE.Group();
  const outerRingGeo = new THREE.TorusGeometry(62, 0.85, 10, 64);
  const innerRingGeo = new THREE.TorusGeometry(46, 0.55, 8, 56);
  const centerDotGeo = new THREE.CylinderGeometry(2.2, 2.2, 0.6, 16);
  centerDotGeo.rotateX(Math.PI / 2);

  for (const side of [-1, 1]) {
    const ringGroup = new THREE.Group();
    const outer = new THREE.Mesh(outerRingGeo, materials.metalDark);
    const inner = new THREE.Mesh(innerRingGeo, materials.metal);
    const dot = new THREE.Mesh(centerDotGeo, materials.metalDark);
    outer.position.z = -0.35;
    inner.position.z = -0.3;
    dot.position.z = -0.3;
    ringGroup.add(outer, inner, dot);
    ringGroup.userData.side = side;
    group.add(ringGroup);
  }

  return {
    object: group,
    dispose() {
      outerRingGeo.dispose();
      innerRingGeo.dispose();
      centerDotGeo.dispose();
    },
  };
}

function createSideMarkings(onTextureLoad: () => void) {
  const texture = new THREE.TextureLoader().load(sideMarkingsUrl, onTextureLoad);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  const geometry = new THREE.PlaneGeometry(12, sideMarkingsHeight);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.y = Math.PI / 2;

  return {
    object: mesh,
    applyTheme(dark: boolean) {
      material.color.set(dark ? 0x343d47 : 0x3a3733);
      material.opacity = dark ? 0.78 : 0.67;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      texture.dispose();
    },
  };
}

function createKnurledSideWheel(materials: WorkstationMaterials): PartHandle {
  const group = new THREE.Group();
  const collarGeo = new THREE.CylinderGeometry(11.2, 11.8, 2.2, 32);
  collarGeo.rotateZ(-Math.PI / 2);
  const collar = new THREE.Mesh(collarGeo, materials.metalDark);
  collar.position.x = 0.6;

  const drumGeo = new THREE.CylinderGeometry(10.0, 10.2, 11.5, 48, 1, true);
  drumGeo.rotateZ(-Math.PI / 2);
  const drum = new THREE.Mesh(drumGeo, materials.knurledMetal);
  drum.position.x = 7.2;
  drum.castShadow = true;

  const capGeo = new THREE.CylinderGeometry(9.2, 10.0, 1.4, 36);
  capGeo.rotateZ(-Math.PI / 2);
  const cap = new THREE.Mesh(capGeo, materials.metal);
  cap.position.x = 13.4;

  const accentRingGeo = new THREE.TorusGeometry(9.6, 0.35, 8, 36);
  accentRingGeo.rotateY(Math.PI / 2);
  const accentRing = new THREE.Mesh(accentRingGeo, materials.orange);
  accentRing.position.x = 1.9;

  group.add(collar, drum, cap, accentRing);

  return {
    object: group,
    dispose() {
      collarGeo.dispose();
      drumGeo.dispose();
      capGeo.dispose();
      accentRingGeo.dispose();
    },
  };
}

function createBottomEdgeVents(materials: WorkstationMaterials): PartHandle {
  const perGroup = 10;
  const slotGeo = new THREE.ExtrudeGeometry(stadiumShape(2.6, 15), {
    depth: 1.2,
    bevelEnabled: false,
    curveSegments: 8,
  });
  slotGeo.rotateX(Math.PI / 2);
  const mesh = new THREE.InstancedMesh(slotGeo, materials.cavity, perGroup * 2);
  const matrix = new THREE.Matrix4();
  const spacing = 9.5;
  const halfSpan = ((perGroup - 1) * spacing) / 2;
  let idx = 0;
  for (const groupCenter of [-150, 150]) {
    for (let i = 0; i < perGroup; i++) {
      matrix.makeTranslation(groupCenter - halfSpan + i * spacing, 0.2, 0);
      mesh.setMatrixAt(idx++, matrix);
    }
  }
  mesh.instanceMatrix.needsUpdate = true;

  return {
    object: mesh,
    dispose() {
      slotGeo.dispose();
    },
  };
}

export function createSideHardware(materials: WorkstationMaterials, onTextureLoad: () => void) {
  const group = new THREE.Group();

  const powerSwitch = createPowerSwitch(materials);
  const statusLed = createStatusLed(materials);
  const jackOut = createAudioJack(materials, materials.orange);
  const jackIn = createAudioJack(materials, materials.ringNeutral);
  const usbC = createUsbCPort(materials);
  const sideMarkings = createSideMarkings(onTextureLoad);
  const ventGrille = createVentGrille(materials);
  const strapAnchor = createStrapAnchor(materials);
  const topPlate = createTopAccentPlate(materials);
  const backEngraving = createBackplateEngraving();
  const backRings = createBackFieldRings(materials);
  const bottomVents = createBottomEdgeVents(materials);
  const sideWheel = createKnurledSideWheel(materials);

  const parts: PartHandle[] = [
    powerSwitch,
    statusLed,
    jackOut,
    jackIn,
    usbC,
    sideMarkings,
    ventGrille,
    strapAnchor,
    topPlate,
    backEngraving,
    backRings,
    bottomVents,
    sideWheel,
  ];
  for (const part of parts) group.add(part.object);

  const screwHeadGeo = new THREE.CylinderGeometry(3.4, 3.4, 1.2, 18);
  const screwSocketGeo = new THREE.CylinderGeometry(1.5, 1.5, 1.45, 6);
  const screwHeads = new THREE.InstancedMesh(screwHeadGeo, materials.metal, 10);
  const screwSockets = new THREE.InstancedMesh(screwSocketGeo, materials.cavity, 10);
  group.add(screwHeads, screwSockets);

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3(1, 1, 1);
  const p = new THREE.Vector3();

  return {
    group,
    applyTheme(dark: boolean) {
      sideMarkings.applyTheme(dark);
      backEngraving.applyTheme(dark);
    },
    layout(width: number, height: number) {
      const rightX = width / 2;
      const leftX = -width / 2;
      const topY = height / 2;
      const bottomY = -height / 2;
      const z = UPPER_MID_Z;
      const backZ = BACK_PANEL_Z;

      const clusterTop = Math.min(height * 0.24, height / 2 - 90);
      const usbY = clusterTop - 120;
      statusLed.object.position.set(rightX, clusterTop + 28, z);
      powerSwitch.object.position.set(rightX, clusterTop, z);
      jackOut.object.position.set(rightX, clusterTop - 52, z);
      jackIn.object.position.set(rightX, clusterTop - 80, z);
      usbC.object.position.set(rightX, usbY, z);
      sideMarkings.object.position.set(rightX + 0.4, usbY - 24 - sideMarkingsHeight / 2, z);
      sideWheel.object.position.set(rightX, -Math.min(height * 0.28, height / 2 - 72), z);

      ventGrille.object.position.set(leftX, height * 0.1, z);
      strapAnchor.object.position.set(leftX, -height * 0.14, z);

      topPlate.object.position.set(width * 0.26, topY, z);
      bottomVents.object.position.set(0, bottomY, z);

      backEngraving.object.position.set(0, -height * 0.14, backZ - 0.9);
      backRings.object.position.set(0, height * 0.08, backZ - 0.25);
      const ringSpan = Math.min(260, width * 0.24);
      for (const child of backRings.object.children) {
        child.position.x = (child.userData.side as number) * ringSpan;
      }

      const screwY = Math.max(60, height / 2 - 44);
      const screwX = Math.max(80, width / 2 - 72);
      const backScrewX = Math.max(80, width / 2 - 92);
      const backScrewY = Math.max(60, height / 2 - 46);
      const placements: Array<{ pos: [number, number, number]; rot: [number, number, number] }> = [
        { pos: [rightX + 0.2, screwY, z], rot: [0, 0, -Math.PI / 2] },
        { pos: [rightX + 0.2, -screwY, z], rot: [0, 0, -Math.PI / 2] },
        { pos: [leftX - 0.2, screwY, z], rot: [0, 0, Math.PI / 2] },
        { pos: [leftX - 0.2, -screwY, z], rot: [0, 0, Math.PI / 2] },
        { pos: [-screwX, topY + 0.2, z], rot: [0, 0, 0] },
        { pos: [screwX, topY + 0.2, z], rot: [0, 0, 0] },
        { pos: [-backScrewX, backScrewY, backZ - 0.2], rot: [-Math.PI / 2, 0, 0] },
        { pos: [backScrewX, backScrewY, backZ - 0.2], rot: [-Math.PI / 2, 0, 0] },
        { pos: [-backScrewX, -backScrewY, backZ - 0.2], rot: [-Math.PI / 2, 0, 0] },
        { pos: [backScrewX, -backScrewY, backZ - 0.2], rot: [-Math.PI / 2, 0, 0] },
      ];
      placements.forEach(({ pos, rot }, idx) => {
        p.set(pos[0], pos[1], pos[2]);
        q.setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
        m.compose(p, q, s);
        screwHeads.setMatrixAt(idx, m);
        screwSockets.setMatrixAt(idx, m);
      });
      screwHeads.instanceMatrix.needsUpdate = true;
      screwSockets.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      for (const part of parts) part.dispose();
      screwHeadGeo.dispose();
      screwSocketGeo.dispose();
    },
  };
}
