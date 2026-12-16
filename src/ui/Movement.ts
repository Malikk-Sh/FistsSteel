import type { Battle } from '../app/Battle';
import { freeHands, MotionTrial, TRIALS, type Trial } from '../sim/bench/MotionTrial';
import type { FighterSpec } from '../sim/fighter/profiles';
import { h, button } from './dom';

type Angle = 'side' | 'front' | 'top';

/** A dedicated training session. The inspector is shared with Physics Debug. */
export class Movement {
  readonly root = h('div', { class: 'motion-lab' });
  readonly scenario = h('select', { 'aria-label': 'Сценарий движения' });
  private view: Angle = 'side';
  trial = new MotionTrial('walk');
  speed = 1;
  overlay = true;

  constructor(
    private readonly battle: Battle,
    opponent: FighterSpec,
    exit: () => void,
  ) {
    const b = battle;
    const play = button('Пауза', '', () => {
      b.stepMode = !b.stepMode;
      play.textContent = b.stepMode ? 'Пуск' : 'Пауза';
    });
    const equipment = b.cfg.setup.hero.equipment;
    const restart = () => {
      this.trial = new MotionTrial(this.scenario.value as Trial);
      b.cfg.setup.hero.equipment = freeHands(this.trial.id) ? {} : equipment;
      b.cfg.setup.waves[0].enemies = this.trial.id === 'collision' ? [opponent] : [];
      b.restart();
      b.hud.setVisible(false);
      b.stepMode = false;
      play.textContent = 'Пауза';
    };
    for (const [id, label] of Object.entries(TRIALS)) this.scenario.append(h('option', { value: id }, label));
    this.scenario.onchange = restart;
    const cameras = h('div', { class: 'motion-row' });
    const choices = { side: 'Сбоку', front: 'Спереди', top: 'Сверху' };
    for (const id of Object.keys(choices) as Angle[]) {
      const cam = button(choices[id], '', () => {
        this.view = id;
        for (const node of cameras.children) node.setAttribute('aria-pressed', String(node === cam));
      });
      cam.setAttribute('aria-pressed', String(this.view === id));
      cameras.append(cam);
    }
    const speed = h('select', { 'aria-label': 'Скорость движения' });
    for (const value of [1, 0.5, 0.25, 0.1]) speed.append(h('option', { value }, value + '×'));
    speed.onchange = () => {
      this.speed = Number(speed.value);
    };
    const lines = button('Скрыть линии', '', () => {
      this.overlay = !this.overlay;
      lines.textContent = this.overlay ? 'Скрыть линии' : 'Показать линии';
    });
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.root.append(
      h('div', { class: 'motion-row' }, h('strong', {}, 'Движение'), button('Назад', '', exit)),
      this.scenario,
      cameras,
      h(
        'div',
        { class: 'motion-row' },
        play,
        button('+1 тик', '', () => {
          b.stepMode = true;
          play.textContent = 'Пуск';
          b.requestStep();
        }),
        speed,
      ),
      h('div', { class: 'motion-row' }, button('Заново', '', restart), lines),
    );
    b.hud.setVisible(false);
  }

  camera() {
    const b = this.battle,
      c = b.renderer.rig.camera,
      p = b.hero.pelvisPos(),
      other = b.enc.enemies[0];
    const q = other?.pelvisPos() ?? p;
    const x = (p.x + q.x) / 2,
      z = (p.z + q.z) / 2,
      dist = other ? 4.85 : 4.15;
    if (this.view === 'top') c.position.set(x, dist + 1, z + 0.001);
    else if (this.view === 'front') c.position.set(x + dist, 1.22, z);
    else c.position.set(x, 1.22, z + dist);
    c.lookAt(x, 0.98, z);
    c.updateMatrixWorld();
  }
}
