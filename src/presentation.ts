/** Прежнее оформление доступно для сравнения по ?look=original. */
export const courtyardLook = typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('look') !== 'original';
