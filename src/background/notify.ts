import { leadMessage, reminderPlan, resetMessage } from '../kaggle/alerts';
import type { Settings } from '../shared/storage';
import { getSettings, getStored } from '../shared/storage';

const ICON = 'public/icons/icon128.png';
export const REMINDER_LEAD = 'kaggle-remind-lead';
export const REMINDER_RESET = 'kaggle-remind-reset';

export async function notify(id: string, title: string, message: string): Promise<void> {
  try {
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: ICON,
      title,
      message,
      priority: 1,
    });
  } catch (error) {
    console.warn('[kaggle-monitor] não consegui mostrar a notificação:', error);
  }
}

/**
 * Despertador da cota: alarmes em horário exato (não dependem do intervalo de leitura) para
 * avisar `reminderLeadHours` antes do reinício e no reinício. Recriados a cada semana nova.
 */
export async function syncReminderAlarms(refreshAtIso: string, settings: Settings): Promise<void> {
  const wanted = new Map<string, number>();
  if (settings.resetReminder) {
    const plan = reminderPlan(refreshAtIso, settings.reminderLeadHours, Date.now());
    if (plan.leadAt) wanted.set(REMINDER_LEAD, plan.leadAt);
    if (plan.resetAt) wanted.set(REMINDER_RESET, plan.resetAt);
  }
  for (const name of [REMINDER_LEAD, REMINDER_RESET]) {
    const existing = await chrome.alarms.get(name);
    const target = wanted.get(name);
    if (target === undefined) {
      if (existing) await chrome.alarms.clear(name);
    } else if (!existing || Math.abs(existing.scheduledTime - target) > 1000) {
      await chrome.alarms.create(name, { when: target });
    }
  }
}

/** Dispara o aviso do despertador com os números mais recentes guardados. */
export async function fireReminder(name: string): Promise<void> {
  const settings = await getSettings();
  if (!settings.resetReminder) return;
  const quota = (await getStored('snapshot'))?.quota;
  if (name === REMINDER_LEAD) {
    await notify(
      name,
      'Cota do Kaggle: última chance',
      leadMessage(quota, settings.reminderLeadHours),
    );
  } else if (name === REMINDER_RESET) {
    await notify(name, 'Cota do Kaggle renovada', resetMessage(quota));
  }
}
