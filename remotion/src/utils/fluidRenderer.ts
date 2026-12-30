import type { CoverField } from './coverField';
import type { FluidLevels } from './fluidMotion';

export interface FluidFrame {
  field: CoverField;
  /** Distance travelled by the layers, in seconds (see `flowDistance`). */
  flow: number;
  levels: FluidLevels;
  /** 1 = as graded. */
  saturation: number;
  brightness: number;
  /** Added to every channel, for stages that need the backdrop darker or lighter. */
  lift: number;
  /** Seeds the dither so its pattern does not sit still on screen. */
  ditherSeed: number;
}

/** Short side of the working buffers. Little on them is in focus, so they can be tiny. */
const WORK_SIZE = 144;
/** Radius of the out-of-focus disc far from the crease, as a share of the short side. */
const APERTURE = 0.22;

const VERTEX = `#version 300 es
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

// Cubic B-spline, so tiny images stretch over the screen without visible texel facets.
const SMOOTH_SAMPLE = `
vec3 smoothSample(sampler2D image, vec2 uv) {
  vec2 size = vec2(textureSize(image, 0));
  vec2 st = uv * size - 0.5;
  vec2 base = floor(st);
  vec2 f = st - base;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 p0 = (base - 0.5 + w1 / g0) / size;
  vec2 p1 = (base + 1.5 + w3 / g1) / size;
  return g0.y * (g0.x * texture(image, p0).rgb + g1.x * texture(image, vec2(p1.x, p0.y)).rgb)
       + g1.y * (g0.x * texture(image, vec2(p0.x, p1.y)).rgb + g1.x * texture(image, p1).rgb);
}
`;

// Pass 1: enlarged copies of the cover stacked on each other, swaying, bending and drifting freely.
// The bends are all longer than the screen: shorter ones show up as ripples and read as water.
// Alpha carries how far out of focus each point is, 0..1.
const LAYERS = `#version 300 es
precision highp float;

uniform sampler2D uImage;
uniform vec2 uSize;
uniform float uAngle[3];
uniform vec4 uBend;     // phases of the bends
uniform vec2 uDrift;    // of the middle layer, as a share of the screen
uniform float uTwist;
uniform vec2 uFold;    // from the center, as a share of the screen, y down
uniform vec4 uLevels;   // beat, bass, high, energy

out vec4 outColor;

/** Distance from a layer's center to its edge, as a share of its side. */
const float RIM = 0.48;
${SMOOTH_SAMPLE}
mat2 rotation(float angle) {
  float c = cos(angle), s = sin(angle);
  return mat2(c, s, -s, c);
}

vec2 twist(vec2 p, vec2 center, float amount, float radius) {
  vec2 d = p - center;
  float reach = max(0.0, 1.0 - dot(d, d) / (radius * radius));
  return center + rotation(amount * reach * reach) * d;
}

vec3 stack(vec3 under, vec2 q) {
  vec2 rim = abs(q);
  float inside = 1.0 - smoothstep(RIM - 0.015, RIM + 0.015, max(rim.x, rim.y));
  return mix(under, smoothSample(uImage, q + 0.5), inside);
}

void main() {
  float beat = uLevels.x, bass = uLevels.y;
  // Screen units: the short side is 1. The cover's first texel row is its top edge, so y runs downward.
  float shortSide = min(uSize.x, uSize.y);
  vec2 p = (gl_FragCoord.xy - 0.5 * uSize) / shortSide * vec2(1.0, -1.0);
  vec2 extent = uSize / shortSide;
  float longSide = max(extent.x, extent.y);

  p *= 1.0 - 0.022 * beat;
  p += 0.17 * vec2(
    sin(1.5 * p.y + uBend.x) + 0.6 * sin(1.1 * p.x + 0.9 * p.y + uBend.y),
    sin(1.3 * p.x + uBend.z) + 0.6 * sin(0.8 * p.x - 1.2 * p.y + uBend.w));
  vec2 fold = uFold * extent;
  p = twist(p, fold, uTwist, 0.80 * longSide);

  vec3 color = smoothSample(uImage, 0.5 + rotation(uAngle[0]) * p / (1.9 * longSide));
  color = stack(color, rotation(uAngle[1]) * (p - extent * uDrift) / (1.15 * longSide));
  // The top layer sways around its own rim, which stays pinned to the fold: that rim is the crease.
  float side = (0.95 + 0.03 * bass) * longSide;
  vec2 fromCrease = rotation(uAngle[2]) * (p - fold);
  color = stack(color, fromCrease / side - vec2(RIM, 0.0));

  // Shallow depth of field: the lens is focused on the crease, and focus falls off faster across it than along it.
  // The beat lives here and in the slight zoom above: it stops the lens down a little, so more of the picture
  // comes into focus and melts again.
  float away = length(fromCrease * vec2(1.0, 0.45));
  float depth = 0.09 + 0.85 * beat * beat;
  outColor = vec4(color, 0.07 + 0.93 * away / (away + depth));
}`;

// Pass 2: a wide-open lens. Every point spreads into a disc, not a bell curve, and light adds up in linear
// space, so bright patches bloom outward the way real bokeh does.
const LENS = `#version 300 es
precision highp float;

uniform sampler2D uImage;
uniform float uAperture; // disc radius in texels, fully out of focus

out vec4 outColor;

const int RAYS = 160;
const float GOLDEN_ANGLE = 2.39996323;

void main() {
  vec2 size = vec2(textureSize(uImage, 0));
  float radius = uAperture * texelFetch(uImage, ivec2(gl_FragCoord.xy), 0).a;
  vec3 light = vec3(0.0);
  for (int i = 0; i < RAYS; i++) {
    float turn = float(i) * GOLDEN_ANGLE;
    float reach = radius * sqrt((float(i) + 0.5) / float(RAYS));
    vec3 seen = texture(uImage, (gl_FragCoord.xy + reach * vec2(cos(turn), sin(turn))) / size).rgb;
    light += seen * seen;
  }
  outColor = vec4(sqrt(light / float(RAYS)), 1.0);
}`;

// Pass 3: enlarge to the output size and grade.
const GRADE = `#version 300 es
precision highp float;

uniform sampler2D uImage;
uniform vec2 uSize;
uniform vec4 uLevels;   // beat, bass, high, energy
uniform vec3 uTrim;    // saturation, brightness, lift
uniform float uSeed;

out vec4 outColor;

// Apple Music's grade, fitted from screenshots: every cover is dimmed to about a third over a charcoal
// veil, which keeps vivid artwork quiet and white copy readable. SATURATION restores what blurring averages away.
const float VEIL = 0.138;
const float GAIN = 0.36;
const float SATURATION = 1.5;

${SMOOTH_SAMPLE}
float hash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

void main() {
  float high = uLevels.z, energy = uLevels.w;
  vec3 color = smoothSample(uImage, gl_FragCoord.xy / uSize);

  float luma = dot(color, vec3(0.299, 0.587, 0.114));
  // Midtones and near-whites give way so dark shapes stay dark and pale covers do not wash out the copy.
  float dimmed = luma * mix(0.7, 0.92, smoothstep(0.0, 0.6, luma)) * mix(1.0, 0.86, smoothstep(0.6, 1.0, luma));
  color = dimmed + (color - luma) * SATURATION * uTrim.x;
  float bright = smoothstep(0.35, 0.8, luma);
  color = VEIL + color * GAIN * (1.0 + 0.12 * energy + 0.16 * high * bright);
  color = color * uTrim.y + uTrim.z;

  float noise = hash(vec3(gl_FragCoord.xy, uSeed)) - hash(vec3(gl_FragCoord.yx + 17.0, uSeed + 5.0));
  outColor = vec4(color + noise * (1.4 / 255.0), 1.0);
}`;

const TAU = Math.PI * 2;
/** Scales every rate below: how lively the drift is at 100% speed. */
const TEMPO = 0.6;
/**
 * Everything wanders around a resting value and nothing goes round in circles. Each entry is
 * [rest, reach, rate, start]; rates are radians per second of flow, unrelated so no loop shows.
 */
type Wander = readonly [rest: number, reach: number, rate: number, start: number];
const ANGLES: readonly Wander[] = [[0.5, 0.55, 0.13, 0.3], [0.15, 0.6, 0.17, 2.0], [2.4, 0.85, 0.11, 4.4]];
const TWIST: Wander = [-0.95, 0.4, 0.15, 1.1];
const FOLD: readonly Wander[] = [[0, 0.22, 0.16, 2.2], [0, 0.2, 0.21, 0.6]];
const DRIFT: readonly Wander[] = [[-0.22, 0.16, 0.19, 1.7], [-0.16, 0.18, 0.14, 3.9]];
const BEND_RATES = [0.27, -0.33, 0.23, 0.37] as const;
const BEND_STARTS = [0.4, 2.6, 4.1, 1.2] as const;

type Uniforms = Record<string, WebGLUniformLocation | null>;
interface Pass { program: WebGLProgram; uniforms: Uniforms }
interface Buffer { texture: WebGLTexture; target: WebGLFramebuffer }

class FluidRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly layers: Pass;
  private readonly lens: Pass;
  private readonly grade: Pass;
  private readonly buffers: [Buffer, Buffer];
  private readonly covers = new WeakMap<CoverField, WebGLTexture>();
  private workSize = [0, 0];

  constructor() {
    this.canvas = document.createElement('canvas');
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    gl.bindVertexArray(gl.createVertexArray());
    this.layers = this.compile(LAYERS, ['uSize', 'uAngle', 'uBend', 'uDrift', 'uTwist', 'uFold', 'uLevels']);
    this.lens = this.compile(LENS, ['uAperture']);
    this.grade = this.compile(GRADE, ['uSize', 'uLevels', 'uTrim', 'uSeed']);
    this.buffers = [this.createBuffer(), this.createBuffer()];
  }

  get lost(): boolean {
    return this.gl.isContextLost();
  }

  private compile(fragment: string, names: string[]): Pass {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Could not create fluid shader');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(`Fluid shader: ${gl.getShaderInfoLog(shader)}`);
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Fluid program: ${gl.getProgramInfoLog(program)}`);
    }
    return {
      program,
      uniforms: Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)])),
    };
  }

  private createTexture(): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    return texture;
  }

  private createBuffer(): Buffer {
    const { gl } = this;
    const texture = this.createTexture();
    const target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, target };
  }

  private coverTexture(field: CoverField): WebGLTexture {
    const known = this.covers.get(field);
    if (known) return known;
    const { gl } = this;
    const texture = this.createTexture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, field);
    this.covers.set(field, texture);
    return texture;
  }

  private draw(source: WebGLTexture, target: WebGLFramebuffer | null, width: number, height: number) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, width, height);
    gl.bindTexture(gl.TEXTURE_2D, source);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  render(width: number, height: number, frame: FluidFrame) {
    const { gl, canvas, layers, lens, grade } = this;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const scale = WORK_SIZE / Math.min(width, height);
    const workWidth = Math.round(width * scale);
    const workHeight = Math.round(height * scale);
    if (this.workSize[0] !== workWidth || this.workSize[1] !== workHeight) {
      for (const { texture } of this.buffers) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, workWidth, workHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      }
      this.workSize = [workWidth, workHeight];
    }

    const { flow, levels } = frame;
    // Wrapped in double precision here: late in a song the raw phases would lose accuracy on the GPU.
    const phase = (rate: number, start: number) => (flow * TEMPO * rate + start) % TAU;
    // Two sines at an irrational ratio: smooth like one, but never the same swing twice.
    const wander = ([rest, reach, rate, start]: Wander) =>
      rest + reach * (0.65 * Math.sin(phase(rate, start)) + 0.35 * Math.sin(phase(rate * 1.618, start * 2.3)));
    const [sharp, blurred] = this.buffers;
    const cover = this.coverTexture(frame.field);

    gl.useProgram(layers.program);
    gl.uniform2f(layers.uniforms.uSize, workWidth, workHeight);
    gl.uniform1fv(layers.uniforms.uAngle, ANGLES.map(wander));
    gl.uniform4fv(layers.uniforms.uBend, BEND_RATES.map((rate, i) => phase(rate, BEND_STARTS[i])));
    gl.uniform2fv(layers.uniforms.uDrift, DRIFT.map(wander));
    gl.uniform1f(layers.uniforms.uTwist, wander(TWIST));
    gl.uniform2fv(layers.uniforms.uFold, FOLD.map(wander));
    gl.uniform4f(layers.uniforms.uLevels, levels.beat, levels.bass, levels.high, levels.energy);
    this.draw(cover, sharp.target, workWidth, workHeight);

    gl.useProgram(lens.program);
    gl.uniform1f(lens.uniforms.uAperture, WORK_SIZE * APERTURE);
    this.draw(sharp.texture, blurred.target, workWidth, workHeight);

    gl.useProgram(grade.program);
    gl.uniform2f(grade.uniforms.uSize, width, height);
    gl.uniform4f(grade.uniforms.uLevels, levels.beat, levels.bass, levels.high, levels.energy);
    gl.uniform3f(grade.uniforms.uTrim, frame.saturation, frame.brightness, frame.lift);
    gl.uniform1f(grade.uniforms.uSeed, frame.ditherSeed);
    this.draw(blurred.texture, null, width, height);
  }
}

let shared: FluidRenderer | null = null;

/**
 * Draws one frame into `target`. Every fluid layer on the page shares one WebGL context,
 * because browsers drop the oldest contexts once a long playlist has mounted enough of them.
 */
export function drawFluid(target: HTMLCanvasElement, frame: FluidFrame) {
  if (!shared || shared.lost) shared = new FluidRenderer();
  shared.render(target.width, target.height, frame);
  const context = target.getContext('2d', { alpha: false });
  if (!context) throw new Error('2D canvas unavailable');
  context.drawImage(shared.canvas, 0, 0);
}
