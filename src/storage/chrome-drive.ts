import type { DriveDeps } from './drive';

/** Liga o Drive às APIs do Chrome (login Google do próprio navegador, sem senha na extensão). */
export const chromeDriveDeps: DriveDeps = {
  fetch: (input, init) => fetch(input, init),
  async getToken(interactive) {
    try {
      const result = await chrome.identity.getAuthToken({ interactive });
      return result?.token ?? null;
    } catch {
      return null;
    }
  },
  async removeToken(token) {
    await chrome.identity.removeCachedAuthToken({ token });
  },
};
