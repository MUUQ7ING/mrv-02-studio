import * as THREE from 'three';
import { CHASSIS_DEPTH, createChassis, FLOOR_Z } from './chassis';
import { createFrontControls } from './controls';
import { facePosition, viewportOrigin, workstationProjections } from './coordinates';
import { createSideHardware } from './hardware';
import { createContactShadowTexture, createWorkstationMaterials, setupStudioLighting } from './materials';

export type WorkstationPose = { yaw: number; pitch: number; zoom: number; x: number; y: number };
export const initialPose: WorkstationPose = { yaw: -24, pitch: 14, zoom: 1, x: 0, y: 0 };

interface ProjectionScratch {
  viewport: THREE.Matrix4;
  face: THREE.Matrix4;
  projectionMatrix: THREE.Matrix4;
  transform: THREE.Matrix4;
  corner: THREE.Vector3;
}

function updateProjection(
  shell: HTMLElement,
  camera: THREE.PerspectiveCamera,
  body: THREE.Group,
  width: number,
  height: number,
  scratch: ProjectionScratch,
) {
  const origin = viewportOrigin(shell);
  scratch.viewport.set(
    width / 2, 0, 0, width / 2,
    0, -height / 2, 0, height / 2,
    0, 0, 1, 0,
    0, 0, 0, 1,
  );
  scratch.face.set(
    1, 0, 0, -shell.offsetWidth / 2,
    0, -1, 0, shell.offsetHeight / 2,
    0, 0, 1, 0,
    0, 0, 0, 1,
  );
  const matrix = scratch.projectionMatrix
    .copy(scratch.viewport)
    .multiply(camera.projectionMatrix)
    .multiply(camera.matrixWorldInverse)
    .multiply(body.matrixWorld)
    .multiply(scratch.face);
  const m = matrix.elements;
  const factor = m[15];
  workstationProjections.set(shell, (x, y) => {
    const a = m[0] - x * m[3];
    const b = m[4] - x * m[7];
    const c = m[1] - y * m[3];
    const d = m[5] - y * m[7];
    const tx = x * m[15] - m[12];
    const ty = y * m[15] - m[13];
    const determinant = a * d - b * c;
    return { x: (tx * d - b * ty) / determinant, y: (a * ty - tx * c) / determinant };
  });
  const transform = scratch.transform.makeTranslation(-origin.x, -origin.y, 0).multiply(matrix);
  const projection = `matrix3d(${transform.elements.map(entry => entry / factor).join(',')})`;
  const panel = shell.querySelector<HTMLElement>('.task-console');
  if (!panel) return { projection, canvasClip: '' };

  const { x, y } = facePosition(panel, shell);
  const right = x + panel.offsetWidth;
  const bottom = y + panel.offsetHeight;
  const panelCorners = [[x, y], [right, y], [right, bottom], [x, bottom]]
    .map(([px, py]) => {
      const point = scratch.corner.set(px, py, 0).applyMatrix4(matrix);
      return `${point.x.toFixed(2)}px ${point.y.toFixed(2)}px`;
    });
  const canvasClip = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${panelCorners.join(', ')}, ${panelCorners[0]})`;
  return { projection, canvasClip };
}

export function createWorkstationScene(canvas: HTMLCanvasElement, shell: HTMLElement, onTextureLoad: () => void) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'default' });
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 1, 9000);
  const body = new THREE.Group();
  scene.add(body);

  const lighting = setupStudioLighting(renderer, scene);
  renderer.shadowMap.autoUpdate = false;
  const materials = createWorkstationMaterials();
  const chassis = createChassis(materials);
  const hardware = createSideHardware(materials, onTextureLoad);
  const controls = createFrontControls(shell, materials);

  const floorGeometry = new THREE.PlaneGeometry(1, 1);
  const floorMaterial = new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.28 });
  const floor = new THREE.Mesh(floorGeometry, floorMaterial);
  floor.position.z = FLOOR_Z;
  floor.receiveShadow = true;

  const contactTexture = createContactShadowTexture();
  const contactMaterial = new THREE.MeshBasicMaterial({
    color: 0x000000,
    map: contactTexture,
    transparent: true,
    opacity: 0.52,
    depthWrite: false,
  });
  const contactShadow = new THREE.Mesh(floorGeometry, contactMaterial);
  contactShadow.position.z = FLOOR_Z + 0.4;

  body.add(floor, contactShadow, chassis.group, hardware.group, controls.group);

  let lastWidth = 0;
  let lastHeight = 0;
  let lastDark: boolean | null = null;
  let lastViewportWidth = 0;
  let lastViewportHeight = 0;
  let lastPixelRatio = 0;
  let lastProjection = '';
  let lastShadowKey = '';

  const scratchCorners = Array.from({ length: 8 }, () => new THREE.Vector3());
  const scratchPoint = new THREE.Vector3();
  const scratchCameraLocal = new THREE.Vector3();
  const scratchInvMatrix = new THREE.Matrix4();
  const projectionScratch: ProjectionScratch = {
    viewport: new THREE.Matrix4(),
    face: new THREE.Matrix4(),
    projectionMatrix: new THREE.Matrix4(),
    transform: new THREE.Matrix4(),
    corner: new THREE.Vector3(),
  };

  return {
    render(pose: WorkstationPose, width: number, height: number, moving: boolean) {
      const w = shell.offsetWidth;
      const h = shell.offsetHeight;
      if (!w || !h || !width || !height) return;
      const dpr = window.devicePixelRatio || 1;
      const pixelRatio = Math.min(dpr, moving ? 1.25 : 1.5);
      if (width !== lastViewportWidth || height !== lastViewportHeight || pixelRatio !== lastPixelRatio) {
        renderer.setPixelRatio(pixelRatio);
        renderer.setSize(width, height, false);
        lastPixelRatio = pixelRatio;
        if (width !== lastViewportWidth || height !== lastViewportHeight) {
          camera.aspect = width / height;
          camera.position.z = height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
          camera.updateProjectionMatrix();
          camera.updateMatrixWorld();
          lastViewportWidth = width;
          lastViewportHeight = height;
        }
      }
      const dark = document.documentElement.dataset.theme === 'dark';
      const themeChanged = dark !== lastDark;
      if (w !== lastWidth || h !== lastHeight || themeChanged) {
        chassis.rebuild(w, h, dark);
        hardware.layout(w, h);
        floor.scale.set(w + 360, h + 360, 1);
        contactShadow.scale.set(w * 1.46, h * 1.46, 1);
        lastWidth = w;
        lastHeight = h;
      }
      if (themeChanged) {
        lighting.setTheme(dark);
        materials.applyTheme(dark);
        hardware.applyTheme(dark);
        floorMaterial.color.set(0x000000);
        floorMaterial.opacity = dark ? 0.36 : 0.28;
        contactMaterial.color.set(0x000000);
        contactMaterial.opacity = dark ? 0.62 : 0.52;
        lastDark = dark;
      }

      body.rotation.set(THREE.MathUtils.degToRad(pose.pitch), THREE.MathUtils.degToRad(pose.yaw), 0, 'YXZ');
      body.position.set(0, 0, 0);
      const halfW = w / 2 + 8;
      const halfH = h / 2 + 2;
      scratchCorners[0].set(-halfW, -halfH, 14);
      scratchCorners[1].set(-halfW, -halfH, -CHASSIS_DEPTH);
      scratchCorners[2].set(-halfW, halfH, 14);
      scratchCorners[3].set(-halfW, halfH, -CHASSIS_DEPTH);
      scratchCorners[4].set(halfW, -halfH, 14);
      scratchCorners[5].set(halfW, -halfH, -CHASSIS_DEPTH);
      scratchCorners[6].set(halfW, halfH, 14);
      scratchCorners[7].set(halfW, halfH, -CHASSIS_DEPTH);
      const projectedBounds = () => {
        body.updateMatrixWorld();
        let maxX = 0;
        let maxY = 0;
        for (let i = 0; i < 8; i++) {
          scratchPoint.copy(scratchCorners[i]).applyMatrix4(body.matrixWorld).project(camera);
          const ax = Math.abs(scratchPoint.x);
          const ay = Math.abs(scratchPoint.y);
          if (ax > maxX) maxX = ax;
          if (ay > maxY) maxY = ay;
        }
        return { x: maxX * width / 2, y: maxY * height / 2 };
      };
      let scale = Math.min(1, (width - 56) / w, (height - 100) / h);
      for (let pass = 0; pass < 4; pass++) {
        body.scale.setScalar(scale);
        const bounds = projectedBounds();
        scale *= Math.min(1, (width / 2 - 26) / bounds.x, (height / 2 - 48) / bounds.y);
      }
      body.scale.setScalar(scale * pose.zoom);
      const bounds = projectedBounds();
      const limitX = Math.max(0, width / 2 - bounds.x - 16);
      const limitY = Math.max(0, height / 2 - bounds.y - 40);
      body.position.set(
        THREE.MathUtils.clamp(pose.x, -limitX, limitX),
        THREE.MathUtils.clamp(-pose.y, -limitY, limitY),
        0,
      );
      body.updateMatrixWorld();
      scratchInvMatrix.copy(body.matrixWorld).invert();
      const cameraLocal = scratchCameraLocal.copy(camera.position).applyMatrix4(scratchInvMatrix);
      const facingFront = cameraLocal.z > 1e-6;
      controls.update(w, h, dark, cameraLocal);
      let canvasClip = '';
      if (facingFront) {
        delete shell.dataset.workstationBackside;
        const mapping = updateProjection(shell, camera, body, width, height, projectionScratch);
        canvasClip = mapping.canvasClip;
        if (mapping.projection !== lastProjection) {
          lastProjection = mapping.projection;
          shell.style.setProperty('--workstation-projection', mapping.projection);
        }
      } else {
        shell.dataset.workstationBackside = '';
        workstationProjections.delete(shell);
      }
      if (canvas.style.clipPath !== canvasClip) canvas.style.clipPath = canvasClip;
      const showFloor = !moving && facingFront && pose.pitch > -12;
      floor.visible = showFloor;
      contactShadow.visible = facingFront && pose.pitch > -24;
      lighting.key.shadow.intensity = showFloor ? 1 : 0;
      if (showFloor) {
        const shadowKey = `${width}:${height}:${w}:${h}:${pose.yaw}:${pose.pitch}:${pose.zoom}:${pose.x}:${pose.y}:${dark ? 1 : 0}`;
        if (shadowKey !== lastShadowKey) {
          lastShadowKey = shadowKey;
          renderer.shadowMap.needsUpdate = true;
        }
      }
      renderer.render(scene, camera);
    },
    dispose() {
      workstationProjections.delete(shell);
      shell.style.removeProperty('--workstation-projection');
      canvas.style.removeProperty('clip-path');
      delete shell.dataset.workstationBackside;

      scene.traverse(obj => {
        if (obj instanceof THREE.InstancedMesh) {
          obj.dispose();
        }
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (!mat) continue;
            for (const value of Object.values(mat)) {
              if (value instanceof THREE.Texture) {
                const img = value.image;
                value.dispose();
                if (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) {
                  img.width = 0;
                  img.height = 0;
                }
              }
            }
            mat.dispose();
          }
        }
      });

      controls.dispose();
      chassis.dispose();
      hardware.dispose();
      materials.dispose();
      lighting.dispose();
      floorGeometry.dispose();
      floorMaterial.dispose();
      contactMaterial.dispose();
      const contactImage = contactTexture.image;
      contactTexture.dispose();
      if (typeof HTMLCanvasElement !== 'undefined' && contactImage instanceof HTMLCanvasElement) {
        contactImage.width = 0;
        contactImage.height = 0;
      }

      body.clear();
      scene.clear();
      renderer.renderLists.dispose();
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        // Ignore in mocked or headless environments without WEBGL_lose_context
      }
    },
  };
}
