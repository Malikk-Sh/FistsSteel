import type { Impact } from './Impact';

/** Кольцо кадров текущего боя. Пока один отрезок закреплён, хвост продолжает запись. */
export class Moment {
  static readonly capacity = 40;
  private frames: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; time: number }[] = [];
  private cursor = 0;
  private time = 0;
  private next = 0;
  private at = -Infinity;
  private output?: CanvasRenderingContext2D;
  private playhead = 0;
  private clip: number[] = [];
  private events: { time: number; seg: string; type: string; fatal: boolean }[] = [];
  get available() { return this.clip.length >= 2; }
  get playing() { return !!this.output; }

  mark(impact: Impact) {
    const { type, seg } = impact.contact;
    if (!impact.fatal && type !== 'sever') return;
    if (this.events.length === 8) this.events.shift();
    this.events.push({time:this.time, seg, type, fatal:impact.fatal});
    this.at = this.time;
    this.clip.length = 0;
    for (let i=0; i<this.frames.length; i++) {
      if (this.time - this.frames[i].time <= 0.81) this.clip.push(i);
    }
    this.clip.sort((a,b)=>this.frames[a].time-this.frames[b].time);
    this.next = this.time;
  }

  capture(canvas: HTMLCanvasElement, dt: number, low: boolean) {
    if (dt<=0 || this.playing) return;
    this.time += dt;
    if (this.time < this.next) return;
    this.next = this.time + 1/12 - 1e-6;
    while (this.clip.includes(this.cursor)) this.cursor = (this.cursor+1) % Moment.capacity;
    let slot = this.frames[this.cursor];
    if (!slot) {
      const c = document.createElement('canvas');
      c.width = low ? 288 : 432;
      c.height = Math.min(256, Math.round(c.width * canvas.height / Math.max(1,canvas.width)));
      slot = this.frames[this.cursor] = { canvas:c, ctx:c.getContext('2d',{alpha:false})!, time:0 };
    }
    slot.ctx.drawImage(canvas,0,0,slot.canvas.width,slot.canvas.height);
    slot.time = this.time;
    if (this.time - this.at < 1.28 && this.clip.length < 27) this.clip.push(this.cursor);
    this.cursor = (this.cursor+1)%Moment.capacity;
  }

  play(canvas: HTMLCanvasElement) {
    if (!this.available) return;
    const frame = this.frames[this.clip[0]];
    canvas.width = frame.canvas.width;
    canvas.height = frame.canvas.height;
    this.output = canvas.getContext('2d')!;
    this.playhead = frame.time;
    this.advance(0);
  }
  advance(dt: number) {
    if (!this.output) return;
    this.playhead += Math.min(dt,0.12)*0.72;
    const end = this.frames[this.clip[this.clip.length-1]].time;
    if (this.playhead > end+0.38) this.playhead = this.frames[this.clip[0]].time;
    for (let i=this.clip.length-1; i>=0; i--) {
      const f = this.frames[this.clip[i]];
      if (f.time <= this.playhead) {
        this.output.drawImage(f.canvas,0,0,this.output.canvas.width,this.output.canvas.height);
        break;
      }
    }
  }
  stop() { this.output = undefined; }
  clear() {
    this.stop();
    for (const f of this.frames) f.canvas.width = f.canvas.height = 0;
    this.frames.length = this.clip.length = this.events.length = this.next = this.cursor = this.time = 0;
    this.at = -Infinity;
  }
}
