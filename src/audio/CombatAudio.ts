import type { Vector3 } from 'three';
import type { Settings } from '../save/Save';
import type { Impact } from '../app/Impact';
import type { SimEvent } from '../sim/Simulation';
import type { AudioSys } from './AudioSys';
import type { FighterAudio } from './FighterAudio';

export function contacts(
  a: AudioSys,
  actors: Map<number, FighterAudio>,
  events: SimEvent[],
  main: Impact | null,
  s: Settings,
  wet: (p: Vector3) => boolean,
  exposed: boolean,
) {
  // Process Impact's chosen contact before related status, sever, disarm and secondary marks.
  if (main) {
    const e = main.contact,
      actor = e.fighter,
      voice = actors.get(actor),
      pos = e.pos;
    const sever = e.type === 'sever',
      power = Math.min(1.3, e.intensity);
    const key = sever
      ? events.find(
          (h): h is Extract<SimEvent, { type: 'hit' }> =>
            h.type === 'hit' && h.fighter === actor && h.by === e.by && h.cut === 'sever',
        )?.attackKey
      : e.attackKey;
    if (voice?.accept(key, a.now) ?? true) {
      const gain = (0.7 + 0.42 * power) * (main.fatal || sever ? 1.17 : 1);
      const heavy = sever || e.heavy || !!e.torsoImpact;
      a.play('contact', { actor, pos, power, heavy, impact: main, gain, rate: heavy ? 0.89 : 1 });
      if (heavy) {
        if (a.recorded) a.play('body', { actor, pos, gain: gain * 0.78, rate: 0.86 });
        a.accent('bass', { actor, pos, power, gain: 0.81 });
      }
      if (s.hitMarks && s.gore) {
        if (!a.recorded) a.accent('injury', { actor, pos, impact: main, heavy: exposed });
        else {
          a.play('wet', { actor, pos, gain: power * (s.gore === 1 ? 0.4 : 1) });
          if (s.detailed && s.gore >= 2) {
            if (e.seg !== 'head' && !e.seg.startsWith('hand')) a.play('tear', { actor, pos, gain: power });
            if (sever || exposed || e.seg === 'head' || e.seg === 'chest')
              a.play('crack', { actor, pos, gain: power });
          }
        }
      }
      voice?.react(a, main.fatal ? 'last' : heavy ? 'heavy' : 'pain');
    }
  }

  for (const e of events) {
    const voice = 'fighter' in e ? actors.get(e.fighter) : undefined;
    switch (e.type) {
      case 'step':
        voice?.step(a, e, !!(s.hitMarks && s.arenaBlood && wet(e.pos)));
        break;
      case 'swing':
        a.play('swing', {
          actor: e.fighter,
          pos: e.pos,
          power: e.speed / 16,
          heavy: e.heavy,
          gain: Math.min(1.25, 0.25 + e.speed / 19),
          rate: e.heavy ? 0.86 : 1,
        });
        if (e.speed > 9 && a.rng.next() < (e.heavy ? 0.58 : 0.24)) voice?.react(a, 'effort');
        break;
      case 'clash': {
        const pos = e.pos,
          actor = e.attacker,
          power = e.intensity;
        const id = e.kind === 'parry' ? 'parry' : e.material === 'metal' ? 'clash' : 'wood';
        a.play(id, {
          pos,
          actor,
          power,
          heavy: e.heavy,
          gain: 0.52 + Math.min(1, power) * 0.56,
          rate: e.heavy ? 0.91 : 1,
        });
        if (e.kind === 'block' && a.recorded) a.play('block', { pos, actor, gain: 0.68 });
        break;
      }
      case 'hit': {
        if (e === main?.contact || e.cut === 'sever' || (main && e.cut && !e.armored)) break;
        if (voice && !voice.accept(e.attackKey, a.now)) break;
        const { pos, intensity: power, fighter: actor, heavy } = e;
        const id = e.armored ? 'metal' : e.cut ? 'contact' : 'body';
        const mark = e.cut === 'mark';
        a.play(id, {
          pos,
          actor,
          power,
          heavy,
          gain: (mark ? 0.39 : 0.67) + 0.37 * Math.min(power, 1),
          rate: mark ? 1.13 : heavy ? 0.89 : 1,
        });
        if (e.armored && heavy && a.recorded) a.play('block', { pos, actor, gain: 0.65 });
        if (e.torsoImpact) a.accent('bass', { pos, actor, power: e.torsoImpact });
        if (heavy || power > 0.85) voice?.react(a, heavy ? 'groan' : 'startled');
        break;
      }
      case 'armorBreak':
        a.play('broken', { actor: e.fighter, pos: e.pos });
        break;
      case 'disarm':
        if (main?.contact.fighter !== e.fighter) a.play('grip', { actor: e.fighter, pos: e.pos, heavy: true });
        break;
      case 'pickup':
        a.play('grip', { actor: e.fighter, pos: voice?.f.pelvisPos(), rate: 1.12 });
        break;
      case 'itemFloor':
        a.play(e.kind === 'round_shield' ? 'wood' : 'item', {
          pos: e.pos,
          actor: -2 - e.item,
          heavy: e.kind === 'hammer',
          gain: 0.41 + 0.56 * e.intensity,
        });
        break;
      case 'fall':
        voice?.land(a, e.pos);
        break;
      case 'status':
        if (e.status !== 'active' && main?.contact.fighter !== e.fighter) voice?.react(a, 'last');
        break;
    }
  }
}
