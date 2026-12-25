import * as THREE from 'three';
import type { WorkstationMaterials } from './materials';

const depthScale = 1.2;
export const CHASSIS_DEPTH = 72 * depthScale;
export const UPPER_MID_Z = -19 * depthScale;
export const BACK_PANEL_Z = -67.2 * depthScale;
export const FLOOR_Z = -72.5 * depthScale;

export function roundedRectShape(width: number, height: number, radius: number) {
  const x = width / 2;
  const y = height / 2;
  const r = Math.min(radius, x, y);
  const shape = new THREE.Shape();
  shape.moveTo(-x + r, -y);
  shape.lineTo(x - r, -y);
  shape.quadraticCurveTo(x, -y, x, -y + r);
  shape.lineTo(x, y - r);
  shape.quadraticCurveTo(x, y, x - r, y);
  shape.lineTo(-x + r, y);
  shape.quadraticCurveTo(-x, y, -x, y - r);
  shape.lineTo(-x, -y + r);
  shape.quadraticCurveTo(-x, -y, -x + r, -y);
  return shape;
}

function assignFrontBevel(geometry: THREE.ExtrudeGeometry, depth: number) {
  const [caps, walls] = geometry.groups;
  const position = geometry.getAttribute('position');
  const capIndices = Array.from({ length: caps.count }, (_, offset) => caps.start + offset);
  const wallIndices: number[] = [];
  const bevelIndices: number[] = [];
  for (let index = walls.start; index < walls.start + walls.count; index += 3) {
    const minZ = Math.min(position.getZ(index), position.getZ(index + 1), position.getZ(index + 2));
    const indices = minZ >= depth - 0.001 ? bevelIndices : wallIndices;
    indices.push(index, index + 1, index + 2);
  }
  geometry.setIndex([...capIndices, ...wallIndices, ...bevelIndices]);
  geometry.clearGroups();
  geometry.addGroup(0, capIndices.length, 0);
  geometry.addGroup(capIndices.length, wallIndices.length, 1);
  geometry.addGroup(capIndices.length + wallIndices.length, bevelIndices.length, 2);
}

function assignRearBevel(geometry: THREE.ExtrudeGeometry) {
  const [caps, walls] = geometry.groups;
  const position = geometry.getAttribute('position');
  const capIndices = Array.from({ length: caps.count }, (_, offset) => caps.start + offset);
  const wallIndices: number[] = [];
  const bevelIndices: number[] = [];
  for (let index = walls.start; index < walls.start + walls.count; index += 3) {
    const maxZ = Math.max(position.getZ(index), position.getZ(index + 1), position.getZ(index + 2));
    const indices = maxZ <= 0.001 ? bevelIndices : wallIndices;
    indices.push(index, index + 1, index + 2);
  }
  geometry.setIndex([...capIndices, ...wallIndices, ...bevelIndices]);
  geometry.clearGroups();
  geometry.addGroup(0, capIndices.length, 0);
  geometry.addGroup(capIndices.length, wallIndices.length, 1);
  geometry.addGroup(capIndices.length + wallIndices.length, bevelIndices.length, 2);
}

export function createChassis(materials: WorkstationMaterials) {
  const group = new THREE.Group();
  group.scale.z = depthScale;

  const upperMesh = new THREE.Mesh(
    new THREE.BufferGeometry(),
    [materials.face, materials.upperShell, materials.frontBevel],
  );
  upperMesh.castShadow = true;
  upperMesh.receiveShadow = true;

  const seamMesh = new THREE.Mesh(
    new THREE.BufferGeometry(),
    [materials.gasket, materials.gasket],
  );

  const lowerMesh = new THREE.Mesh(
    new THREE.BufferGeometry(),
    [materials.rearPaint, materials.lowerPan, materials.frontBevel],
  );
  lowerMesh.castShadow = true;
  lowerMesh.receiveShadow = true;

  const footGeometry = new THREE.CylinderGeometry(15, 13.5, 4.8, 28);
  footGeometry.rotateX(Math.PI / 2);
  const feet = new THREE.InstancedMesh(footGeometry, materials.rubber, 4);
  feet.castShadow = true;

  const footRingGeometry = new THREE.CylinderGeometry(18.5, 17.5, 1.6, 32);
  footRingGeometry.rotateX(Math.PI / 2);
  const footRings = new THREE.InstancedMesh(footRingGeometry, materials.metal, 4);

  group.add(upperMesh, seamMesh, lowerMesh, footRings, feet);

  const footMatrix = new THREE.Matrix4();

  return {
    group,
    rebuild(width: number, height: number, dark: boolean) {
      upperMesh.geometry.dispose();
      seamMesh.geometry.dispose();
      lowerMesh.geometry.dispose();

      const upperDepth = dark ? 38.5 : 37.0;
      const upperBevel = dark ? 1.4 : 2.1;
      const upper = new THREE.ExtrudeGeometry(
        roundedRectShape(width - 3.6, height - 3.6, 16.5),
        {
          depth: upperDepth,
          bevelEnabled: true,
          bevelThickness: upperBevel,
          bevelSize: 1.9,
          bevelSegments: 5,
          curveSegments: 24,
        },
      );
      assignFrontBevel(upper, upperDepth);
      upperMesh.geometry = upper.translate(0, 0, -upperDepth - upperBevel);

      const seamInset = dark ? 4.0 : 4.1;
      seamMesh.geometry = new THREE.ExtrudeGeometry(
        roundedRectShape(width - seamInset, height - seamInset, 15.0),
        {
          depth: dark ? 2.9 : 2.6,
          bevelEnabled: false,
          curveSegments: 20,
        },
      ).translate(0, 0, dark ? -42.15 : -41.5);

      const lower = new THREE.ExtrudeGeometry(
        roundedRectShape(width - 4.4, height - 4.4, 15.2),
        {
          depth: dark ? 21.9 : 21.0,
          bevelEnabled: true,
          bevelThickness: 2.2,
          bevelSize: 1.7,
          bevelSegments: 5,
          curveSegments: 24,
        },
      );
      assignRearBevel(lower);
      lowerMesh.geometry = lower.translate(0, 0, -65);

      const insetX = Math.max(24, Math.min(54, width * 0.08));
      const insetY = Math.max(24, Math.min(48, height * 0.08));
      const fx = width / 2 - insetX;
      const fy = height / 2 - insetY;
      const coords: [number, number][] = [
        [-fx, fy],
        [fx, fy],
        [-fx, -fy],
        [fx, -fy],
      ];
      coords.forEach(([x, y], index) => {
        footMatrix.makeTranslation(x, y, -67.6);
        footRings.setMatrixAt(index, footMatrix);
        footMatrix.makeTranslation(x, y, -69.5);
        feet.setMatrixAt(index, footMatrix);
      });
      footRings.instanceMatrix.needsUpdate = true;
      feet.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      upperMesh.geometry.dispose();
      seamMesh.geometry.dispose();
      lowerMesh.geometry.dispose();
      footGeometry.dispose();
      footRingGeometry.dispose();
    },
  };
}
