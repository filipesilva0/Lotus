import { createRoot } from 'react-dom/client';
import '../fonts';
import '../index.css';
import { initStore } from '../lib/store';

// Same order as the main window: saved data first, then the modules that read it.
void initStore().finally(async () => {
  const { Island } = await import('./Island');
  void import('../lib/safety').then((s) => s.reloadAfterRestore()).catch(() => undefined); // 0.27: a restore reloads the island too
  createRoot(document.getElementById('root')!).render(<Island />);
});
