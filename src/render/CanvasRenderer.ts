import * as T from 'three';
import { ARENA_THEMES, type ArenaId } from './arenas';

/**
 * Программный запасной путь, если браузер не даёт WebGL 2.
 * Те же матрицы камеры, модели и положения из FighterView. Пол и эффекты
 * рисуются проще. Буферы пикселей и глубины переиспользуются между кадрами.
 */
export class CanvasRenderer {
  private readonly layer = document.createElement('canvas').getContext('2d')!;
  private image!: ImageData;
  private depth!: Float32Array;
  private readonly pv = new T.Matrix4();
  private readonly mvp = new T.Matrix4();
  private readonly instance = new T.Matrix4();
  private readonly tint = new T.Color();
  private readonly a = new T.Vector3();
  private readonly b = new T.Vector3();
  private readonly c = new T.Vector3();
  private readonly normal = new T.Vector3();
  private readonly normals = new T.Matrix3();
  private readonly light = new T.Vector3(-0.45, 1, 0.55).normalize();
  private readonly sprites: T.Sprite[] = [];
  private readonly sparks: T.Points[] = [];
  private theme = ARENA_THEMES.yard;
  private radius = 6.5;

  constructor(readonly domElement: HTMLCanvasElement, private ctx: CanvasRenderingContext2D) {}

  setArena(id: ArenaId, radius: number) {
    this.theme = ARENA_THEMES[id];
    this.radius = radius;
    this.light.fromArray(this.theme.sunDir).normalize();
  }

  setSize(width: number, height: number) {
    const k = Math.min(1, Math.sqrt(540000 / Math.max(1, width * height)));
    const w = Math.max(1, Math.round(width * k)), h = Math.max(1, Math.round(height * k));
    if (this.image && w === this.image.width && h === this.image.height) return;
    this.domElement.width = this.layer.canvas.width = w;
    this.domElement.height = this.layer.canvas.height = h;
    this.image = this.layer.createImageData(w, h);
    this.depth = new Float32Array(w * h);
  }

  private project(p: T.Vector3, m: T.Matrix4) {
    const e = m.elements, { x, y, z } = p;
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    const k = 1 / Math.max(w, 0.05);
    p.x = (1 + (e[0] * x + e[4] * y + e[8] * z + e[12]) * k) * this.image.width * 0.5;
    p.y = (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) * k) * this.image.height * 0.5;
    p.z = (e[2] * x + e[6] * y + e[10] * z + e[14]) * k;
    return k;
  }

  // Упрощённая перспектива слоя арены в программном рендере.
  private drawStains(mesh: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>) {
    const { ctx, a, b, c } = this;
    const canvas = mesh.material.map!.image as HTMLCanvasElement;
    const grid = 18, d = mesh.geometry.parameters.width / grid, s = canvas.width / grid;
    for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) {
      const x = (i - grid / 2) * d, z = (j - grid / 2) * d;
      this.project(a.set(x, 0, z), this.pv);
      this.project(b.set(x + d, 0, z), this.pv);
      this.project(c.set(x, 0, z + d), this.pv);
      if (Math.abs(a.z) > 1 || Math.abs(b.z) > 1 || Math.abs(c.z) > 1) continue;
      ctx.setTransform((b.x - a.x) / s, (b.y - a.y) / s, (c.x - a.x) / s, (c.y - a.y) / s, a.x, a.y);
      ctx.drawImage(canvas, i * s, j * s, s, s, 0, 0, s, s);
    }
    ctx.resetTransform();
  }

  private floor() {
    const { ctx, theme: t, radius: r, a } = this;
    const { width, height } = this.image;
    const css = (hex: number) => '#' + hex.toString(16).padStart(6, '0');
    const g = ctx.createLinearGradient(0, 0, 0, height);
    g.addColorStop(0, css(t.background));
    g.addColorStop(0.7, css(t.floorOuter));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
    const ring = (radius: number, y: number) => {
      ctx.beginPath();
      for (let i = 0; i < 96; i++) {
        const angle = i * Math.PI / 48;
        this.project(a.set(radius * Math.cos(angle), y, radius * Math.sin(angle)), this.pv);
        ctx.lineTo(a.x, a.y);
      }
      ctx.closePath();
    };
    ring(r + 0.22, 0.14);
    ctx.fillStyle = css(t.rim);
    ctx.fill();
    ring(r, 0);
    ctx.fillStyle = css(t.floor);
    ctx.fill();
    ctx.strokeStyle = css(t.line);
    ctx.lineWidth = Math.max(1, height / 240);
    ctx.globalAlpha = 0.72;
    for (const rad of [r - 0.23, r - 0.33, 2.2, 0.35]) {
      ring(rad, 0);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // Достаточно одной нормали на грань и линейной интерполяции глубины в NDC.
  private drawMesh(mesh: T.Mesh, world: T.Matrix4, tint?: T.Color) {
    const g = mesh.geometry, attr = g.attributes;
    if (Array.isArray(mesh.material) || !mesh.material.visible) return;
    const mat = mesh.material as T.MeshStandardMaterial | T.ShaderMaterial;
    const { a, b, c, normal, mvp, image, depth } = this;
    const { width, height, data } = image;
    const { position, color, normal: n, alpha } = attr;
    const base: T.Color = tint ?? ('color' in mat ? mat.color : mat.uniforms.color.value);
    const flash = 'emissive' in mat ? mat.emissive : null;
    const end = Math.min(g.index?.count ?? position.count, g.drawRange.start + g.drawRange.count);
    mvp.multiplyMatrices(this.pv, world);
    this.normals.getNormalMatrix(world);
    for (let i = g.drawRange.start; i + 2 < end; i += 3) {
      const ia = g.index ? g.index.getX(i) : i;
      const ib = g.index ? g.index.getX(i + 1) : i + 1;
      const ic = g.index ? g.index.getX(i + 2) : i + 2;
      this.project(a.fromBufferAttribute(position, ia), mvp);
      this.project(b.fromBufferAttribute(position, ib), mvp);
      this.project(c.fromBufferAttribute(position, ic), mvp);
      if (Math.min(a.z, b.z, c.z) < -1 || Math.max(a.z, b.z, c.z) > 1) continue;
      const u = b.x - a.x, v = b.y - a.y, s = c.x - a.x, t = c.y - a.y, area = u * t - s * v;
      if (Math.abs(area) < 0.001 || (area > 0 && mat.side === T.FrontSide)) continue;
      const x0 = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)));
      const x1 = Math.min(width - 1, Math.floor(Math.max(a.x, b.x, c.x)));
      const y0 = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y)));
      const y1 = Math.min(height - 1, Math.floor(Math.max(a.y, b.y, c.y)));
      if (x1 < x0 || y1 < y0) continue;
      let lum = 1;
      if (n) {
        normal.fromBufferAttribute(n, ia).applyNormalMatrix(this.normals);
        lum = 0.52 + 0.61 * Math.max(0, normal.dot(this.light)) + 0.1 * normal.y;
      }
      const red = 255 * Math.sqrt(base.r * lum * (color?.getX(ia) ?? 1) + (flash?.r ?? 0));
      const green = 255 * Math.sqrt(base.g * lum * (color?.getY(ia) ?? 1) + (flash?.g ?? 0));
      const blue = 255 * Math.sqrt(base.b * lum * (color?.getZ(ia) ?? 1) + (flash?.b ?? 0));
      const rgba = color?.itemSize === 4 ? color.getW(ia) : 1;
      if (rgba <= 0.01) continue;
      const opacity = alpha ? 50 * (alpha.getX(ia) + alpha.getX(ib) + alpha.getX(ic)) : 255 * mat.opacity * rgba;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const p = ((x - a.x) * t - (y - a.y) * s) / area;
          const q = ((y - a.y) * u - (x - a.x) * v) / area;
          if (p < 0 || q < 0 || p + q > 1) continue;
          const z = a.z + (b.z - a.z) * p + (c.z - a.z) * q;
          const j = y * width + x;
          if (depth[j] <= z) continue;
          if (alpha && data[j * 4 + 3] > 0) {
            const k = opacity / 255;
            data[j * 4] += (red - data[j * 4]) * k;
            data[j * 4 + 1] += (green - data[j * 4 + 1]) * k;
            data[j * 4 + 2] += (blue - data[j * 4 + 2]) * k;
            continue;
          }
          depth[j] = z;
          data[j * 4] = red;
          data[j * 4 + 1] = green;
          data[j * 4 + 2] = blue;
          data[j * 4 + 3] = opacity;
        }
      }
    }
  }

  render(scene: T.Scene, camera: T.PerspectiveCamera) {
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const { ctx, image, a } = this;
    const scale = image.height * camera.projectionMatrix.elements[5] / 2;
    this.floor();
    this.depth.fill(1);
    image.data.fill(0);
    this.sprites.length = this.sparks.length = 0;
    scene.traverseVisible(o => {
      if (o.name === 'blood-floor') this.drawStains(o as T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>);
      else if (o instanceof T.Points) this.sparks.push(o);
      else if (o instanceof T.Sprite) this.sprites.push(o);
      else if (o instanceof T.InstancedMesh) {
        for (let i = 0; i < o.count; i++) {
          o.getMatrixAt(i, this.instance);
          o.getColorAt(i, this.tint);
          this.drawMesh(o, this.instance.premultiply(o.matrixWorld), this.tint);
        }
      } else if (o instanceof T.Mesh && o.material.map && o.material.transparent) {
        const size = scale * o.scale.x * this.project(a.setFromMatrixPosition(o.matrixWorld), this.pv);
        ctx.globalAlpha = o.material.opacity;
        ctx.drawImage(o.material.map.image, a.x - size / 2, a.y - size / 4, size, size / 2);
        ctx.globalAlpha = 1;
      } else if (o instanceof T.Mesh) this.drawMesh(o, o.matrixWorld);
    });
    this.layer.putImageData(image, 0, 0);
    ctx.drawImage(this.layer.canvas, 0, 0);
    for (const points of this.sparks) {
      const { position, size, color } = points.geometry.attributes;
      const count = Math.min(points.geometry.drawRange.count, position.count);
      this.mvp.multiplyMatrices(this.pv, points.matrixWorld);
      for (let i = 0; i < count; i++) {
        const k = this.project(a.fromBufferAttribute(position, i), this.mvp);
        const r = k * image.height * size.getX(i) * 0.46;
        if (a.z > 1 || a.z < -1 || r < 0.4) continue;
        ctx.fillStyle = '#' + this.tint.fromBufferAttribute(color, i).getHexString();
        ctx.beginPath();
        ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const sprite of this.sprites) {
      const k = scale * this.project(a.setFromMatrixPosition(sprite.matrixWorld), this.pv);
      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(sprite.material.rotation);
      ctx.scale(sprite.scale.x * k, sprite.scale.y * k);
      ctx.globalAlpha = sprite.material.opacity;
      ctx.drawImage(sprite.material.map!.image as HTMLCanvasElement, -0.5, -0.5, 1, 1);
      ctx.restore();
    }
  }
}
