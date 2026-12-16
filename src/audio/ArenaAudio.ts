import type { ArenaId } from '../render/arenas';
import type { AudioSys } from './AudioSys';

export class ArenaAudio {
  private current?: ArenaId;
  private next = 0;
  private recorded = false;

  reset() {
    this.current = undefined;
    this.next = 0;
  }

  update(audio: AudioSys, id: ArenaId, dt: number, synth: boolean) {
    const mixer = audio.mixer!;
    const recorded = !synth && audio.bank?.state('ambient/' + id + '/1.mp3') === 'ready';
    if (this.current !== id || recorded !== this.recorded) {
      mixer.stopGroup('room', 0.28);
      mixer.room(id);
      this.current = id;
      this.recorded = recorded;
      this.next = 5 + audio.rng.next() * 7;
    }
    if (!mixer.has('room')) audio.play(id, { group: 'room', synth });
    this.next -= dt;
    if (this.next > 0) return;
    this.next = 8 + audio.rng.next() * 12;
    audio.play(id === 'foundry' ? 'steel' : id === 'yard' ? 'insects' : 'gust', {
      pan: audio.rng.next() * 1.5 - 0.75,
      synth,
    });
  }
}
