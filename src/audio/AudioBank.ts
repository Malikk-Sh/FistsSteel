import { clips, cues, type Cue } from './AudioManifest';
import type { ArenaId } from '../render/arenas';

export type BankScene = ArenaId | 'lab' | 'menu';
export type LoadState = 'idle' | 'queued' | 'loading' | 'ready' | 'failed';
type Sample = { file: string; buffer: AudioBuffer };
export type Range = readonly [number, number];

/** No event callbacks here. Finishing a download can never replay a past one-shot. */
export class AudioBank {
  readonly buffers = new Map<string, Sample>();
  private wanted = new Set<string>();
  private loading = new Set<string>();
  private failed = new Set<string>();
  private queue: string[] = [];
  private prior = new Map<string, string>();
  private scene?: BankScene;
  constructor(private ctx: AudioContext) {}

  prepare(scene: BankScene) {
    if (scene === this.scene) return;
    this.scene = scene;
    this.wanted.clear();
    this.failed.clear();
    this.queue.length = 0;
    // Round-robin across categories so a useful first variant is ready quickly.
    for (let i = 0; i < Math.max(...cues.map((k) => clips[k].files.length)); i++) {
      for (const id of cues) {
        const c = clips[id],
          file = c.files[i];
        if (!file || (c.arena && scene !== 'lab' && c.arena !== scene)) continue;
        if (scene === 'menu' && i >= 2) continue;
        this.wanted.add(file);
        if (!this.buffers.has(file) && !this.loading.has(file)) this.queue.push(file);
      }
    }
    for (const file of this.buffers.keys()) if (!this.wanted.has(file)) this.buffers.delete(file);
    this.pump();
  }

  state(file: string): LoadState {
    return this.buffers.has(file)
      ? 'ready'
      : this.failed.has(file)
        ? 'failed'
        : this.loading.has(file)
          ? 'loading'
          : this.wanted.has(file)
            ? 'queued'
            : 'idle';
  }

  private pump() {
    while (this.queue.length && this.loading.size < 4) {
      const file = this.queue.shift()!;
      this.loading.add(file);
      void this.load(file);
    }
  }

  private async load(file: string) {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 15000);
    try {
      const response = await fetch(import.meta.env.BASE_URL + 'audio/' + file, { signal: abort.signal });
      if (!response.ok) throw Error(String(response.status));
      const data = await response.arrayBuffer();
      if (!this.wanted.has(file)) return;
      const buffer = await this.ctx.decodeAudioData(data);
      if (this.wanted.has(file)) this.buffers.set(file, { file, buffer });
    } catch {
      if (this.wanted.has(file)) this.failed.add(file);
    } finally {
      clearTimeout(timeout);
      this.loading.delete(file);
      this.pump();
    }
  }

  clearHistory() {
    this.prior.clear();
  }

  pick(id: Cue, actor: number, random: number, range?: Range): Sample | undefined {
    const key = id + ':' + actor;
    const files = clips[id].files,
      last = this.prior.get(key);
    // Prefer the requested side / effort band. During preload a ready variant
    // of the same sound is preferable to a delayed event.
    for (let pass = range ? 0 : 1; pass < 2; pass++) {
      const lo = pass ? 0 : range![0],
        hi = pass ? files.length : Math.min(range![1], files.length);
      const n = hi - lo,
        start = Math.floor(random * n);
      let repeat: Sample | undefined;
      for (let i = 0; i < n; i++) {
        const sample = this.buffers.get(files[lo + ((start + i) % n)]);
        if (!sample) continue;
        if (sample.file === last) {
          repeat = sample;
          continue;
        }
        this.prior.set(key, sample.file);
        return sample;
      }
      if (repeat && (pass || (this.state(files[lo]) === 'ready' && n === 1))) return repeat;
    }
  }

  get stats() {
    let bytes = 0;
    for (const { buffer } of this.buffers.values()) bytes += buffer.length * buffer.numberOfChannels * 4;
    return {
      loaded: this.buffers.size,
      missing: this.failed.size,
      total: this.wanted.size,
      pending: this.loading.size + this.queue.length,
      bytes,
    };
  }
}
