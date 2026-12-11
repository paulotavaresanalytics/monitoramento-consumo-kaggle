import { defineManifest } from '@crxjs/vite-plugin';
import pkg from './package.json' with { type: 'json' };

export default defineManifest({
  manifest_version: 3,
  name: 'Monitoramento de consumo - Kaggle',
  short_name: 'Kaggle Monitor',
  description:
    'Mostra o consumo de CPU, RAM e GPU/TPU das suas sessões no Kaggle e quanto resta da cota semanal, direto na barra do Chrome.',
  version: pkg.version,
  minimum_chrome_version: '116',
  icons: {
    '16': 'public/icons/icon16.png',
    '32': 'public/icons/icon32.png',
    '48': 'public/icons/icon48.png',
    '128': 'public/icons/icon128.png',
  },
  action: {
    default_title: 'Monitoramento de consumo - Kaggle',
    default_popup: 'src/popup/index.html',
  },
  background: {
    service_worker: 'src/background/service-worker.ts',
    type: 'module',
  },
  // Só o necessário: cookies para ler o XSRF-TOKEN do Kaggle, alarms para atualizar sozinho e
  // para o despertador da cota, storage para guardar o último resultado e notifications para os
  // avisos (sessão parada e reinício da cota).
  permissions: ['alarms', 'storage', 'cookies', 'notifications'],
  host_permissions: [
    'https://www.kaggle.com/*',
    'https://identitytoolkit.googleapis.com/*',
    'https://firestore.googleapis.com/*',
  ],
});
