import { ARM_CHAIN, LEG_CHAIN, limbOf } from '../sim/body/skeleton';
import type { Vector3 } from 'three';
import type { Settings } from '../save/Save';
import type { Impact } from '../app/Impact';
import type { SimEvent } from '../sim/Simulation';
import type { AudioSys } from './AudioSys';
import type { FighterAudio } from './FighterAudio';

type Hit = Extract<SimEvent, { type: 'hit' }>;
type Sever = Extract<SimEvent, { type: 'sever' }>;
type Contact = Hit | Sever;

// A sever has no attackKey. Recover it only from the matching hit in this tick.
function linked(h: Hit, e: Sever) {
  if (h.cut !== 'sever' || h.fighter !== e.fighter || h.by !== e.by) return false;
  if (h.seg === e.seg) return true;
  // A cut at the distal end can detach the next link at the same contact point.
  const limb = limbOf(h.seg);
  if (!limb || h.pos.distanceToSquared(e.pos) > 1e-8) return false;
  const chain = (limb.kind === 'arm' ? ARM_CHAIN : LEG_CHAIN)[limb.side];
  return chain[chain.indexOf(h.seg) + 1] === e.seg;
}

// In one tick a repeated cut can expose the shaft only on the second mark.
// Keep that evidence with the exact wound, even when Impact selected the first.
function sameWound(a: Hit, b: SimEvent) {
  return (
    b.type === 'hit' &&
    b.cut === 'deep' &&
    !b.armored &&
    a.fighter === b.fighter &&
    a.by === b.by &&
    a.seg === b.seg &&
    a.attackKey === b.attackKey &&
    a.pos.distanceToSquared(b.pos) < 1e-8
  );
}

function strike(
  a: AudioSys,
  e: Contact,
  main: Impact | null,
  s: Settings,
  exposed: boolean,
  voice?: FighterAudio,
  fatal = false,
) {
  const actor = e.fighter,
    pos = e.pos,
    power = Math.min(1.3, e.intensity);
  const severe = e.type === 'sever',
    mark = !severe && e.cut === 'mark';
  const heavy = severe || e.heavy || !!e.torsoImpact;
  const gain = (mark ? 0.39 : 0.67) + 0.37 * Math.min(power, 1);
  // Keep the neutral impact audible even when injury audio is off.
  if (!severe && (e.armored || !e.cut)) {
    a.play(e.armored ? 'metal' : 'body', {
      pos,
      actor,
      power,
      heavy: e.heavy,
      gain,
      rate: mark ? 1.13 : e.heavy ? 0.89 : 1,
    });
    if (e.armored && e.heavy && a.recorded) a.play('block', { pos, actor, gain: 0.65 });
    if (e.torsoImpact) a.accent('bass', { pos, actor, power: e.torsoImpact });
  } else {
    const crown = severe && !!e.crown,
      head = severe && e.seg === 'head',
      trunk = severe && e.seg === 'lumbar';
    const weight = (0.7 + 0.42 * power) * (fatal || severe ? 1.17 : 1);
    const played = a.play('thud', {
      actor,
      pos,
      power,
      heavy: !mark && heavy,
      gain: mark ? gain * 0.48 : weight,
      rate: mark ? 1.14 : crown ? 0.99 : trunk ? 0.84 : heavy ? 0.89 : 1,
      duck: !!main,
      side: e.by + '/' + e.seg,
    });
    if (played && !mark && heavy) a.accent('bass', { actor, pos, power, gain: trunk ? 0.92 : 0.68 });
    if (played && s.hitMarks && s.gore && s.mix.injury) {
      const detail = s.detailed && s.gore >= 2;
      if (mark || !detail) {
        a.play('fleshCut', {
          actor,
          pos,
          power,
          gain: (0.42 + 0.3 * power) * (s.gore === 1 ? 0.43 : 1),
          rate: mark ? 1.09 : 1,
          delay: 0.007,
        });
      } else {
        a.play('meat', {
          actor,
          pos,
          power,
          gain: weight * (severe ? 1 : 0.86),
          rate: trunk ? 0.82 : crown ? 1.11 : head ? 0.9 : 1,
          delay: 0.012,
        });
        if (severe || exposed)
          a.play('bone', {
            actor,
            pos,
            power,
            gain: crown ? 0.74 : severe ? 1 : 0.62,
            rate: crown ? 1.15 : head ? 0.92 : trunk ? 0.85 : 1,
            delay: head ? 0.014 : 0.026,
          });
      }
    }
  }
  if (fatal) voice?.react(a, 'last');
  else if (main || severe) voice?.react(a, heavy ? 'heavy' : 'pain');
  else if (heavy || power > 0.85) voice?.react(a, heavy ? 'groan' : 'startled');
}

export function contacts(
  a: AudioSys,
  actors: Map<number, FighterAudio>,
  events: SimEvent[],
  main: Impact | null,
  s: Settings,
  wet: (p: Vector3) => boolean,
  exposed: ReadonlySet<SimEvent> | false,
) {
  // Main first, then independent impacts. Related events may arrive in either order.
  const process = (e: Contact, index: number) => {
    let bone = !!exposed && exposed.has(e);
    if (e.type === 'hit' && e.cut === 'deep' && !e.armored) {
      if (index >= 0 && main && sameWound(e, main.contact)) return;
      for (let j = 0; j < index; j++) if (sameWound(e, events[j])) return;
      if (!bone && exposed) {
        for (const other of exposed)
          if (sameWound(e, other)) {
            bone = true;
            break;
          }
      }
    }
    const voice = actors.get(e.fighter);
    const h = e.type === 'hit' ? e : events.find((x): x is Hit => x.type === 'hit' && linked(x, e));
    const key = h?.attackKey;
    if (voice && !voice.accept(key && e.by + '/' + key, a.now)) return;
    const primary = main?.contact === e ? main : null;
    const fatal =
      primary?.fatal ||
      events.some((x) => x.type === 'status' && x.fighter === e.fighter && x.status === 'out');
    strike(a, e, primary, s, bone, voice, fatal);
  };
  if (main) process(main.contact, -1);
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e === main?.contact || (e.type !== 'hit' && e.type !== 'sever')) continue;
    if (e.type === 'hit' && e.cut === 'sever' && events.some((x) => x.type === 'sever' && linked(e, x)))
      continue;
    process(e, i);
  }
  for (const e of events) {
    const voice = 'fighter' in e ? actors.get(e.fighter) : undefined;
    switch (e.type) {
      case 'sever':
        if (a.extraDetails) voice?.track(e);
        break;
      case 'step':
        voice?.step(
          a,
          e,
          !!(s.hitMarks && s.gore && s.arenaBlood && s.mix.injury && wet(e.pos)),
          s.mix.steps,
        );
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
        if (e.kind === 'block' && e.material === 'shield')
          a.play('leather', { pos, actor, gain: 0.76, delay: 0.009, side: 'shield' });
        else if (e.kind === 'block' && a.recorded) a.play('block', { pos, actor, gain: 0.68 });
        break;
      }
      case 'armorBreak':
        a.play('broken', { actor: e.fighter, pos: e.pos });
        break;
      case 'disarm':
        if (
          !events.some(
            (x) => (x.type === 'hit' || x.type === 'sever') && x.fighter === e.fighter && x.by === e.by,
          )
        )
          a.play('grip', { actor: e.fighter, pos: e.pos, heavy: true });
        break;
      case 'pickup':
        a.play('grip', { actor: e.fighter, pos: voice?.position, rate: 1.12 });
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
        if (
          e.status !== 'active' &&
          !events.some((x) => (x.type === 'hit' || x.type === 'sever') && x.fighter === e.fighter)
        )
          voice?.react(a, 'last');
        break;
    }
  }
}
