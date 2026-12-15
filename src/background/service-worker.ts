import { fireReminder, REMINDER_LEAD, REMINDER_RESET } from './notify';
import { refresh } from './refresh';
import { runStorageGuard } from './storage-guard';
import { getSettings } from '../shared/storage';

const ALARM = 'kaggle-refresh';
/** O Chrome aceita alarmes a partir de 30 s; o padrão da extensão é 15 min (configurável). */
const MIN_MINUTES = 0.5;
const MAX_MINUTES = 60;

/** Garante o alarme de leitura com o intervalo das opções (recria se o intervalo mudou). */
async function ensureAlarm(): Promise<void> {
  const { pollMinutes } = await getSettings();
  const period = Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, pollMinutes));
  const existing = await chrome.alarms.get(ALARM);
  if (!existing || existing.periodInMinutes !== period) {
    await chrome.alarms.create(ALARM, { periodInMinutes: period });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void ensureAlarm().then(refresh);
});

chrome.runtime.onStartup.addListener(() => {
  void ensureAlarm().then(refresh);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void refresh();
  else if (alarm.name === REMINDER_LEAD || alarm.name === REMINDER_RESET) {
    void fireReminder(alarm.name);
  }
});

// Mudou o intervalo nas opções: recria o alarme.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) void ensureAlarm();
});

// Clicar na notificação abre o Kaggle.
chrome.notifications.onClicked.addListener((id) => {
  void chrome.tabs.create({ url: 'https://www.kaggle.com/code' });
  void chrome.notifications.clear(id);
});

// O popup pede uma atualização imediata ao abrir.
chrome.runtime.onMessage.addListener((message: { type?: string }, _sender, sendResponse) => {
  if (message?.type === 'refresh') {
    refresh().then(sendResponse, () => sendResponse(null));
    return true;
  }
  // O usuário clicou em "Conectar ao Google Drive": só aqui a tela de permissão do Google abre.
  if (message?.type === 'drive-connect') {
    runStorageGuard(true).then(sendResponse, () => sendResponse(null));
    return true;
  }
  return false;
});

void ensureAlarm();
