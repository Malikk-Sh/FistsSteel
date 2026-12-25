import { button } from './dom';

// Single-colour cuts keep the same weight at phone and desktop sizes.
const marks = {
  friends: 'M1 3h7l3 3v5L6 15 1 11ZM23 3h-7l-3 3v5l5 4 5-4ZM0 22v-4l5-2 6 3v3Zm24 0v-4l-5-2-6 3v3Z',
  shield:'M12 1 22 5 21 13Q19 20 12 23 5 20 3 13L2 5ZM12 4 5 7 6 13Q7 17 12 20Z',
  endless:'M3 4H6L5 21H2ZM9 2H12L10 22H7ZM15 3H18L16 21H13ZM21 2H24L22 20H19ZM0 17 23 5 24 7 1 20Z',
  duel: 'M1 1l5 2 11 12 3-2 1 1-2 3 4 4-2 2-4-4-3 2-1-1 2-3L3 6ZM23 1l-2 5-6 5-2-2 5-6ZM9 13l2 2-2 2 2 3-1 1-3-2-4 4-2-2 4-4-2-3 1-1 3 2Z',
  arena: 'M1 7 11 2l12 5H1ZM1 8h22v12h-2v-6a2 2 0 0 0-4 0v6h-3v-6a2 2 0 0 0-4 0v6H7v-6a2 2 0 0 0-4 0v6H1ZM0 21h24v1H0Z',
  target:'M22 13A10.5 10.5 0 1 1 13 2l-1 2a8.4 8.4 0 1 0 8 9ZM18 13A6.5 6.5 0 1 1 11 6l-1 2a4.6 4.6 0 1 0 6 6ZM10 14l2-4 4-4 1-3 4-3v3h3l-4 4-3 1-4 5Z',
  blade: 'M22 1l-1 6-12 10-2-2L17 3Zm-2 3L9 15l11-9ZM3 12l9 9 2-2-9-9ZM7 16l2 2-5 5H1v-3Z',
  gear:'M10 1h4l.7 3 2.3 1 2.6-1.6 2 2.8-1.5 2.6.7 1.8 3 .6v3l-3 .6-1 2.1 1.4 2.5-2.7 2.3-2.6-1.6-1.6.7-.7 3H10l-.7-3-2.1-.9-2.6 1.5L2 19l1.5-2.5-.8-2L0 14v-3.5l3-.8.8-2L2.3 5l2.5-2.2L7.3 5l2-.9ZM12 7a5.3 5.3 0 1 0 .01 10.6A5.3 5.3 0 0 0 12 7Z',
  arrow:'M2 11h14l-5-6 11 7-11 7 5-6H2Z',
  lock:'M6 10V7a6 6 0 0 1 12 0v3h2v12H4V10Zm2.5 0h7V7a3.5 3.5 0 1 0-7 0ZM11 14v5h2v-5Z',
  check:'M2 12l3-3 5 5L21 3l2 3L10 20Z',
};

export function icon(name: keyof typeof marks) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('class','icon '+name);
  const path = document.createElementNS(ns,'path');
  path.setAttribute('d',marks[name]);
  path.setAttribute('fill','currentColor');
  path.setAttribute('fill-rule','evenodd');
  svg.append(path);
  return svg;
}

export function menuButton(label: string, mark: keyof typeof marks, action: ()=>void) {
  const el = button(label,'entry',action);
  el.setAttribute('aria-label', label);
  el.prepend(icon(mark));
  return el;
}
