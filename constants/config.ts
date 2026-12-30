export const APP_DOWNLOAD_URL = 'https://web.lwappstore.com/share/lW-APP-Y26-HI5752';

export const SMARTSTOCK_DOWNLOAD_INVITE =
  `Manage your business inventory, sales and operations with SmartStock. Download the app here: ${APP_DOWNLOAD_URL}`;

export function buildSmartStockDownloadInvite(customIntro?: string): string {
  const intro = String(customIntro || '').trim();
  if (!intro) return SMARTSTOCK_DOWNLOAD_INVITE;
  return `${intro}\n\n${SMARTSTOCK_DOWNLOAD_INVITE}`;
}
