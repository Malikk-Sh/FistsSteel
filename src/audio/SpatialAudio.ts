import { Vector3, type Camera } from 'three';
import type { Preset } from './AudioManifest';

/** Listener orientation is the camera's screen-right vector, including orbit and roll. */
export class SpatialAudio {
  private ear = new Vector3();
  private right = new Vector3(1, 0, 0);
  private delta = new Vector3();
  private started = false;

  reset() {
    this.started = false;
  }
  listen(camera: Camera, dt: number) {
    this.ear.lerp(camera.position, this.started ? 1 - Math.exp(-dt * 5) : 1);
    this.started = true;
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
  }

  level(pos: Vector3) {
    const d = this.ear.distanceTo(pos);
    return 1 / (1 + Math.max(0, d - 2.6) * 0.16);
  }

  pan(pos: Vector3, preset: Preset) {
    const v = this.delta.subVectors(pos, this.ear);
    const x = v.dot(this.right) / Math.max(2.4, v.length() * 0.54);
    return Math.max(-1, Math.min(1, x)) * (preset === 'headphones' ? 0.96 : preset === 'eco' ? 0.55 : 0.78);
  }
}
