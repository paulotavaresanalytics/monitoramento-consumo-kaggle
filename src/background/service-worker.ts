import { refresh } from './refresh';

const ALARM = 'kaggle-refresh';
/** 30 s é o mínimo que o Chrome permite para alarmes. */
const PERIOD_MINUTES = 0.5;

async function ensureAlarm(): Promise<void> {
  const existing = await chrome.alarms.get(ALARM);
  if (!existing) await chrome.alarms.create(ALARM, { periodInMinutes: PERIOD_MINUTES });
}

chrome.runtime.onInstalled.addListener(() => {
  void ensureAlarm().then(refresh);
});

chrome.runtime.onStartup.addListener(() => {
  void ensureAlarm().then(refresh);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void refresh();
});

// O popup pede uma atualização imediata ao abrir.
chrome.runtime.onMessage.addListener((message: { type?: string }, _sender, sendResponse) => {
  if (message?.type !== 'refresh') return false;
  refresh().then(sendResponse, () => sendResponse(null));
  return true;
});

void ensureAlarm();
