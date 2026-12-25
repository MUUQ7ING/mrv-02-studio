import * as THREE from 'three';

export interface WorkstationMaterials {
  face: THREE.MeshBasicMaterial;
  upperShell: THREE.MeshPhysicalMaterial;
  frontBevel: THREE.MeshPhysicalMaterial;
  gasket: THREE.MeshStandardMaterial;
  lowerPan: THREE.MeshPhysicalMaterial;
  rearPaint: THREE.MeshPhysicalMaterial;
  rubber: THREE.MeshStandardMaterial;
  metal: THREE.MeshPhysicalMaterial;
  metalDark: THREE.MeshPhysicalMaterial;
  knurledMetal: THREE.MeshPhysicalMaterial;
  cavity: THREE.MeshStandardMaterial;
  orange: THREE.MeshPhysicalMaterial;
  ringNeutral: THREE.MeshStandardMaterial;
  led: THREE.MeshStandardMaterial;
  screenGlass: THREE.ShaderMaterial;
  applyTheme: (dark: boolean) => void;
  dispose: () => void;
}

function disposeCanvasTexture(texture: THREE.Texture) {
  const image = texture.image;
  texture.dispose();
  if (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement) {
    image.width = 0;
    image.height = 0;
  }
}

function createAnodizedGrainTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    let seed = 4219;
    for (let i = 0; i < img.data.length; i += 4) {
      seed = (seed * 16807) % 2147483647;
      const n1 = seed % 256;
      seed = (seed * 16807) % 2147483647;
      const n2 = seed % 256;
      // Gaussian-like fine sandblast distribution centered around 196
      const v = Math.round(182 + ((n1 + n2) / 512) * 32);
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(0.026, 0.026);
  texture.anisotropy = 4;
  return texture;
}

function createKnurlTexture() {
  const width = 128;
  const height = 64;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Fine CNC vertical fluting + subtle cross micro-texture
        const groove = Math.sin((x / width) * Math.PI * 2 * 32) * 0.5 + 0.5;
        const v = Math.round(70 + groove * 175);
        const idx = (y * width + x) * 4;
        img.data[idx] = v;
        img.data[idx + 1] = v;
        img.data[idx + 2] = v;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

export function createContactShadowTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    // Layered rounded-rect soft shadow mimicking studio softbox contact AO.
    // Painted in white alpha so scene.ts can tint warm (#441204) on orange desk or black in dark mode.
    const layers = [
      { inset: 38, radius: 24, blur: 26, alpha: 0.26 },
      { inset: 45, radius: 20, blur: 13, alpha: 0.34 },
      { inset: 49, radius: 16, blur: 5, alpha: 0.42 },
    ];
    for (const layer of layers) {
      ctx.save();
      const x = layer.inset;
      const y = layer.inset;
      const w = size - layer.inset * 2;
      const h = size - layer.inset * 2;
      const r = layer.radius;
      // Offscreen shadow projection works identically across WebKit (WKWebView/Safari) and Chromium
      const offset = size * 2;
      ctx.shadowOffsetX = offset;
      ctx.shadowOffsetY = 0;
      ctx.shadowBlur = layer.blur * 1.35;
      ctx.shadowColor = `rgba(255, 255, 255, ${layer.alpha})`;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(x - offset + r, y);
      ctx.lineTo(x - offset + w - r, y);
      ctx.quadraticCurveTo(x - offset + w, y, x - offset + w, y + r);
      ctx.lineTo(x - offset + w, y + h - r);
      ctx.quadraticCurveTo(x - offset + w, y + h, x - offset + w - r, y + h);
      ctx.lineTo(x - offset + r, y + h);
      ctx.quadraticCurveTo(x - offset, y + h, x - offset, y + h - r);
      ctx.lineTo(x - offset, y + r);
      ctx.quadraticCurveTo(x - offset, y, x - offset + r, y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createStudioSoftboxScene() {
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x6e7074);

  const panelGeo = new THREE.PlaneGeometry(1, 1);
  const addLightPanel = (
    color: number,
    intensity: number,
    pos: [number, number, number],
    rot: [number, number, number],
    scale: [number, number],
  ) => {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(intensity),
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(panelGeo, mat);
    mesh.position.set(...pos);
    mesh.rotation.set(...rot);
    mesh.scale.set(scale[0], scale[1], 1);
    env.add(mesh);
  };

  // Large overhead diffused softbox (studio ceiling)
  addLightPanel(0xffffff, 2.0, [0, 12, 3], [Math.PI / 2, 0, 0], [24, 18]);
  addLightPanel(0xe5e3de, 1.35, [0, 11.5, -5], [Math.PI / 2, 0, 0], [24, 14]);
  // Front-top warm-neutral key softbox for clean anodized stone-silver sheen
  addLightPanel(0xfffdf9, 1.65, [-4, 8, 14], [0.45, -0.25, 0], [18, 12]);
  // Bright right studio bounce card so the 3D right wall & CNC chamfer match the front deck
  addLightPanel(0xf2efe9, 1.95, [15, 2, 3], [0, -Math.PI / 2 + 0.18, 0], [12, 20]);
  // Left fill bounce card to keep side aluminum bright & even
  addLightPanel(0xebe8e1, 1.55, [-15, 0, 5], [0, Math.PI / 2 - 0.15, 0], [12, 18]);
  // Neutral studio sweep bounce from below to lift lower bevel cleanly
  addLightPanel(0xeae7e0, 1.15, [0, -12, 2], [-Math.PI / 2, 0, 0], [26, 26]);
  // Bright multi-panel rear studio softbox so the brushed stone-silver rear unibody reads clean & cohesive
  addLightPanel(0xfcfbf8, 2.55, [3, 7, -14], [-0.38, Math.PI + 0.16, 0], [22, 16]);
  addLightPanel(0xf3f0ea, 2.15, [0, -1, -16], [0, Math.PI, 0], [24, 18]);
  addLightPanel(0xebe7df, 1.65, [-11, -3, -12], [0.22, Math.PI - 0.5, 0], [12, 16]);

  return {
    scene: env,
    dispose() {
      panelGeo.dispose();
      env.traverse(obj => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.Material) {
          obj.material.dispose();
        }
      });
    },
  };
}

export function setupStudioLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.96;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const studio = createStudioSoftboxScene();
  const envTarget = pmrem.fromScene(studio.scene, 0.04);
  studio.dispose();
  pmrem.dispose();
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.38;

  const hemi = new THREE.HemisphereLight(0xffffff, 0x9ea2a8, 1.28);
  const key = new THREE.DirectionalLight(0xffffff, 1.38);
  key.position.set(-380, 660, 1220);
  key.castShadow = true;
  Object.assign(key.shadow.camera, {
    left: -1350,
    right: 1350,
    top: 1350,
    bottom: -1350,
    near: 1,
    far: 3600,
  });
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.00004;
  key.shadow.normalBias = 1.4;
  key.shadow.radius = 4.2;

  const rim = new THREE.DirectionalLight(0xf6f7f9, 0.52);
  rim.position.set(780, 260, 480);

  const fill = new THREE.DirectionalLight(0xf4f5f7, 0.45);
  fill.position.set(-680, -240, 520);

  const backKey = new THREE.DirectionalLight(0xfafaf8, 1.15);
  backKey.position.set(260, 420, -1120);

  scene.add(hemi, key, rim, fill, backKey);

  return {
    key,
    setTheme(dark: boolean) {
      renderer.toneMappingExposure = dark ? 1.02 : 0.96;
      scene.environmentIntensity = dark ? 0.76 : 0.38;
      hemi.intensity = dark ? 0.86 : 1.28;
      hemi.groundColor.set(dark ? 0x4b515c : 0x9ea2a8);
      key.intensity = dark ? 1.72 : 1.38;
      rim.intensity = dark ? 1.08 : 0.52;
      rim.position.z = dark ? -260 : 480;
      fill.intensity = dark ? 0.24 : 0.45;
      backKey.intensity = dark ? 1.25 : 1.15;
    },
    dispose() {
      key.shadow.dispose();
      if (key.shadow.map) {
        key.shadow.map.dispose();
        key.shadow.map = null;
      }
      envTarget.dispose();
      scene.environment = null;
      scene.remove(hemi, key, rim, fill, backKey);
      hemi.dispose();
      key.dispose();
      rim.dispose();
      fill.dispose();
      backKey.dispose();
    },
  };
}

function createScreenGlassMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    uniforms: {
      uIntensity: { value: 0.34 },
      uBaseSheen: { value: 0.065 },
      uTint: { value: new THREE.Color(0xf6f7f9) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      uniform float uIntensity;
      uniform float uBaseSheen;
      uniform vec3 uTint;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        vec3 R = reflect(-V, N);

        // Near 0 when dead-on FRONT; blooms smoothly as the workstation tilts/orbits
        float tilt = smoothstep(0.012, 0.14, 1.0 - ndotv);

        // Dual studio softbox reflection lobes so both left & right orbits catch silky satin sheen
        vec3 softboxLeft = normalize(vec3(-0.55, -0.35, 0.76));
        vec3 softboxRight = normalize(vec3(0.55, -0.35, 0.76));
        float lobe1 = pow(clamp(dot(R, softboxLeft), 0.0, 1.0), 3.0);
        float lobe2 = pow(clamp(dot(R, softboxRight), 0.0, 1.0), 3.5) * 0.85;
        float softboxLobe = max(lobe1, lobe2);

        // Broad diagonal satin sheen fading gently from upper-right to deep pitch-black lower-left
        // Shifts dynamically with reflection vector R as you orbit
        float diag = vUv.x * 0.65 + vUv.y * 0.55 - 0.14 + R.x * 0.18 - R.y * 0.12;
        float softBand = smoothstep(0.14, 0.92, diag);
        float softTaper = 1.0 - smoothstep(0.92, 1.32, diag) * 0.25;
        float primary = softBand * softTaper * (0.42 + 0.68 * softboxLobe);

        // Smooth Schlick Fresnel grazing sheen
        float fresnel = pow(1.0 - ndotv, 3.0);

        // Delicate 1.5% top/right glass bevel edge catchlight
        float topRim = smoothstep(0.984, 0.998, vUv.y) * smoothstep(0.08, 0.85, vUv.x);
        float rightRim = smoothstep(0.985, 0.998, vUv.x) * smoothstep(0.12, 0.9, vUv.y);
        float edgeCatch = max(topRim, rightRim) * (0.12 + 0.24 * tilt);

        float strength = mix(uBaseSheen, uIntensity, tilt);
        float sheen = primary * strength + fresnel * (uIntensity * 0.45) + edgeCatch * (0.4 + 0.6 * uIntensity);
        sheen = clamp(sheen, 0.0, 0.42);

        gl_FragColor = vec4(uTint, sheen);
      }
    `,
  });
}

export function createWorkstationMaterials(): WorkstationMaterials {
  const grain = createAnodizedGrainTexture();
  const knurl = createKnurlTexture();

  const face = new THREE.MeshBasicMaterial({ colorWrite: false });
  const upperShell = new THREE.MeshPhysicalMaterial({
    color: 0xe3e0d8,
    roughness: 0.72,
    metalness: 0.05,
    envMapIntensity: 0.4,
    clearcoat: 0,
    roughnessMap: grain,
    bumpMap: grain,
    bumpScale: 0.06,
  });
  const frontBevel = new THREE.MeshPhysicalMaterial({
    color: 0xe3e0d8,
    roughness: 0.72,
    metalness: 0.05,
    envMapIntensity: 0.4,
    clearcoat: 0,
    roughnessMap: grain,
    bumpMap: grain,
    bumpScale: 0.05,
  });
  const gasket = new THREE.MeshStandardMaterial({
    color: 0x2b2d30,
    roughness: 0.88,
    metalness: 0.04,
  });
  const lowerPan = new THREE.MeshPhysicalMaterial({
    color: 0xd8d5cc,
    roughness: 0.74,
    metalness: 0.06,
    envMapIntensity: 0.4,
    clearcoat: 0,
    roughnessMap: grain,
    bumpMap: grain,
    bumpScale: 0.06,
  });
  const rearPaint = new THREE.MeshPhysicalMaterial({
    color: 0xd8d5cc,
    roughness: 0.74,
    metalness: 0.06,
    envMapIntensity: 0.4,
    clearcoat: 0,
    roughnessMap: grain,
    bumpMap: grain,
    bumpScale: 0.06,
  });
  const rubber = new THREE.MeshStandardMaterial({
    color: 0x26282b,
    roughness: 0.92,
    metalness: 0.0,
  });
  const metal = new THREE.MeshPhysicalMaterial({
    color: 0xc8c5bc,
    roughness: 0.48,
    metalness: 0.35,
    clearcoat: 0,
  });
  const metalDark = new THREE.MeshPhysicalMaterial({
    color: 0x3a3c40,
    roughness: 0.52,
    metalness: 0.32,
  });
  const knurledMetal = new THREE.MeshPhysicalMaterial({
    color: 0xc6c3ba,
    roughness: 0.48,
    metalness: 0.35,
    bumpMap: knurl,
    bumpScale: 0.55,
    roughnessMap: knurl,
  });
  const cavity = new THREE.MeshStandardMaterial({
    color: 0x101112,
    roughness: 0.9,
    metalness: 0.0,
    envMapIntensity: 0.05,
  });
  const orange = new THREE.MeshPhysicalMaterial({
    color: 0xe05324,
    roughness: 0.54,
    metalness: 0.02,
    clearcoat: 0,
  });
  const ringNeutral = new THREE.MeshStandardMaterial({
    color: 0xe8e6df,
    roughness: 0.62,
    metalness: 0.04,
  });
  const led = new THREE.MeshStandardMaterial({
    color: 0xe05324,
    emissive: 0xe05324,
    emissiveIntensity: 1.4,
    roughness: 0.22,
    metalness: 0.0,
  });
  const screenGlass = createScreenGlassMaterial();

  const all = [
    face, upperShell, frontBevel, gasket, lowerPan, rearPaint, rubber,
    metal, metalDark, knurledMetal, cavity, orange, ringNeutral, led,
    screenGlass,
  ];

  return {
    face,
    upperShell,
    frontBevel,
    gasket,
    lowerPan,
    rearPaint,
    rubber,
    metal,
    metalDark,
    knurledMetal,
    cavity,
    orange,
    ringNeutral,
    led,
    screenGlass,
    applyTheme(dark: boolean) {
      upperShell.color.set(dark ? 0x9aa4b2 : 0xe3e0d8);
      upperShell.metalness = dark ? 0.78 : 0.05;
      upperShell.roughness = dark ? 0.42 : 0.72;
      upperShell.clearcoat = dark ? 0.08 : 0;
      upperShell.envMapIntensity = dark ? 0.85 : 0.4;

      frontBevel.color.set(dark ? 0xbec7d2 : 0xe3e0d8);
      frontBevel.metalness = dark ? 0.86 : 0.05;
      frontBevel.roughness = dark ? 0.26 : 0.72;
      frontBevel.clearcoat = dark ? 0.16 : 0;
      frontBevel.envMapIntensity = dark ? 0.85 : 0.4;

      gasket.color.set(dark ? 0x0b0c0e : 0x2b2d30);
      gasket.roughness = dark ? 0.9 : 0.88;

      lowerPan.color.set(dark ? 0x525a66 : 0xd8d5cc);
      lowerPan.metalness = dark ? 0.82 : 0.06;
      lowerPan.roughness = dark ? 0.34 : 0.74;
      lowerPan.clearcoat = dark ? 0.1 : 0;
      lowerPan.envMapIntensity = dark ? 0.85 : 0.4;

      rearPaint.color.set(dark ? 0x2a2f37 : 0xd8d5cc);
      rearPaint.metalness = dark ? 0.82 : 0.06;
      rearPaint.roughness = dark ? 0.32 : 0.74;
      rearPaint.clearcoat = dark ? 0.1 : 0;
      rearPaint.envMapIntensity = dark ? 0.85 : 0.4;

      rubber.color.set(dark ? 0x16181b : 0x26282b);
      rubber.roughness = dark ? 0.94 : 0.92;

      metal.color.set(dark ? 0xb8bec6 : 0xc8c5bc);
      metal.metalness = dark ? 0.86 : 0.35;
      metal.roughness = dark ? 0.28 : 0.48;

      metalDark.color.set(dark ? 0x2d3137 : 0x3a3c40);
      metalDark.metalness = dark ? 0.78 : 0.32;
      metalDark.roughness = dark ? 0.38 : 0.52;

      knurledMetal.color.set(dark ? 0xa9b1bb : 0xc6c3ba);
      knurledMetal.metalness = dark ? 0.74 : 0.35;
      knurledMetal.roughness = dark ? 0.42 : 0.48;

      orange.color.set(dark ? 0x7a838f : 0xe05324);
      led.color.set(dark ? 0xff4d60 : 0xe05324);
      led.emissive.set(dark ? 0xc6293e : 0xe05324);
      ringNeutral.color.set(dark ? 0x8e9299 : 0xe8e6df);
      screenGlass.uniforms.uIntensity.value = dark ? 0.28 : 0.34;
      screenGlass.uniforms.uBaseSheen.value = dark ? 0.05 : 0.065;
      screenGlass.uniforms.uTint.value.set(dark ? 0xe6edf8 : 0xf6f7f9);
    },
    dispose() {
      disposeCanvasTexture(grain);
      disposeCanvasTexture(knurl);
      for (const material of all) material.dispose();
    },
  };
}
