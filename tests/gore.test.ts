import { it, expect } from 'vitest';
import { Group, Vector3 } from 'three';
import { dropAspect } from '../src/render/Effects';
import { Runoff } from '../src/render/Runoff';

it('капля округляется, а вытяжение ограничено даже при высокой скорости', () => {
  expect(dropAspect(0)).toBe(1);
  expect(dropAspect(1)).toBeLessThan(dropAspect(2));
  expect(dropAspect(20)).toBeCloseTo(2.24);
});

it('потёк растёт по мировой вертикали, переходит на отделённый фрагмент и освобождается', () => {
  const root = new Group(), arm = new Group(), end = new Group(), runs = new Runoff();
  root.add(arm, end);
  arm.rotation.z = Math.PI / 2;
  runs.start(arm, new Vector3(0,-0.01,0), new Vector3(0,0,1), 0.5, 1, (p,n,out,on) => {
    out.copy(p); on.copy(n); return true;
  });
  const step = () => { runs.update(0.1, 4, false, () => new Vector3()); runs.flush(); };
  step();
  const pos = runs.mesh.geometry.attributes.position;
  expect(pos.getY(2)).toBeLessThan(pos.getY(0));
  end.position.x = 2;
  runs.split(arm,end,0,new Vector3());
  step();
  expect(pos.getX(2)).toBeGreaterThan(1.8);
  runs.forget(1); step();
  expect(runs.mesh.visible).toBe(false);
  runs.dispose();
});
