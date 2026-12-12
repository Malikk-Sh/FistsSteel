import { afterEach, describe, expect, it, vi } from 'vitest';
import * as T from 'three';
import { CanvasRenderer } from '../src/render/CanvasRenderer';
import { Trail } from '../src/render/Effects';

function target() {
  let image: ImageData;
  const canvas = { width: 0, height: 0 } as HTMLCanvasElement;
  const noop = () => {};
  const ctx = {
    canvas, beginPath: noop, closePath: noop, lineTo: noop, fill: noop, drawImage: noop, fillRect: noop, stroke: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createImageData: (width: number, height: number) => {
      image = { width, height, data: new Uint8ClampedArray(width * height * 4) } as ImageData;
      return image;
    },
    putImageData: noop,
  } as unknown as CanvasRenderingContext2D;
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  const renderer = new CanvasRenderer(canvas, ctx);
  renderer.setSize(120, 80);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(45, 1.5, 0.1, 100);
  camera.position.z = 4;
  return { renderer, canvas, scene, camera, sample: () => image.data.slice(4 * (40 * 120 + 60), 4 * (40 * 120 + 61)) };
}

afterEach(() => vi.unstubAllGlobals());

describe('Браузер без WebGL 2', () => {
  it('ближняя модель перекрывает дальнюю независимо от порядка, скрытая исчезает', () => {
    const { renderer, scene, camera, sample } = target();
    const box = (color: number) => new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ color }));
    const near = box(0xff0000), far = box(0x0000ff);
    near.position.z = 1;
    scene.add(near, far);
    renderer.render(scene, camera);
    expect(sample()[0]).toBeGreaterThan(100);
    expect(sample()[2]).toBe(0);
    near.visible = false;
    renderer.render(scene, camera);
    expect(sample()[2]).toBeGreaterThan(100);
    far.visible = false;
    renderer.render(scene, camera);
    expect(sample()[3]).toBe(0);
  });

  it('обновляет след из геометрии клинка и ограничивает размер буферов', () => {
    const { renderer, canvas, scene, camera, sample } = target();
    const trail = new Trail(0xffeaaa);
    scene.add(trail.mesh);
    trail.push(new T.Vector3(-1, -1, 0), new T.Vector3(-1, 1, 0), 0, true, 1);
    trail.push(new T.Vector3(1, -1, 0), new T.Vector3(1, 1, 0), 0.02, true, 1);
    renderer.render(scene, camera);
    expect(sample()[3]).toBeGreaterThan(0);
    trail.clear();
    renderer.render(scene, camera);
    expect(sample()[3]).toBe(0);
    renderer.setSize(3200, 1440);
    expect(canvas.width * canvas.height).toBeLessThan(541500);
    expect(canvas.width / canvas.height).toBeCloseTo(3200 / 1440, 2);
  });
});
