import './ui/style.css';
import './ui/courtyard.css';
import { courtyardLook } from './presentation';
import { initPhysics } from './sim/physics';
import { App } from './app/App';

async function boot(): Promise<void> {
  document.documentElement.dataset.look = courtyardLook ? 'yard' : 'original';
  await initPhysics();
  const root = document.getElementById('app')!;
  const app = new App(root);
  (window as unknown as { __app: App }).__app = app;
  document.getElementById('loading')?.remove();
}

boot().catch((e) => {
  const el = document.getElementById('loading');
  if (el) el.textContent = `Ошибка запуска: ${String(e)}`;
  console.error(e);
});
