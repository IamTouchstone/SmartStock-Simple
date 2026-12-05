import * as Notifications from 'expo-notifications';
import { getInventory } from '../../../services/inventoryService';

export type AlertItem = {
  id: string;
  type: 'expired' | 'expiring7' | 'expiring30' | 'lowstock';
  sku: string;
  productName: string;
  message: string;
  expiryDate: string | null;
  totalStock: number;
  daysLeft: number | null;
};

function startOfDay(d: Date): Date {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  return c;
}

function parseExpiry(raw: any): Date | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  if (isNaN(d.getTime())) return null;
  return startOfDay(d);
}

export function setupNotifications(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
}

export async function requestNotificationPermission() {
  try {
    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    return finalStatus === 'granted';
  } catch (e) {
    console.log('Notification permission error:', e);
    return false;
  }
}

export async function getAlerts(orgId: string): Promise<AlertItem[]> {
  if (!orgId) return [];
  const products = await getInventory(orgId);
  const today = startOfDay(new Date());
  const in7 = new Date(today);
  in7.setDate(today.getDate() + 7);
  const in30 = new Date(today);
  in30.setDate(today.getDate() + 30);
  const alerts: AlertItem[] = [];
  for (const p of products) {
    const sku = String((p as any).sku || '');
    const name = String((p as any).name || sku);
    const stock = Number((p as any).total_stock || 0);
    const safety = Number((p as any).safety_stock ?? 10);
    const expiry = parseExpiry((p as any).expiry_date);
    const daysLeft = expiry ? Math.ceil((expiry.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)) : null;
    if (expiry && expiry < today) {
      alerts.push({ id: `expired-${sku}`, type: 'expired', sku, productName: name, message: `${name} expired on ${expiry.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}. ${stock} units in stock.`, expiryDate: (p as any).expiry_date || null, totalStock: stock, daysLeft });
      continue;
    }
    if (expiry && expiry >= today && expiry <= in7) {
      alerts.push({ id: `expiring7-${sku}`, type: 'expiring7', sku, productName: name, message: `${name} expires in ${daysLeft} day(s). ${stock} units in stock.`, expiryDate: (p as any).expiry_date || null, totalStock: stock, daysLeft });
      continue;
    }
    if (expiry && expiry >= today && expiry <= in30) {
      alerts.push({ id: `expiring30-${sku}`, type: 'expiring30', sku, productName: name, message: `${name} expires in ${daysLeft} day(s). ${stock} units in stock.`, expiryDate: (p as any).expiry_date || null, totalStock: stock, daysLeft });
    }
    if (stock <= safety) {
      alerts.push({ id: `lowstock-${sku}`, type: 'lowstock', sku, productName: name, message: `${name} is low on stock: ${stock} units left (safety stock ${safety}).`, expiryDate: (p as any).expiry_date || null, totalStock: stock, daysLeft });
    }
  }
  return alerts;
}

export async function checkAndSendAlerts(orgId: string): Promise<{ sent: number; skipped: number; alerts: AlertItem[] }> {
  const alerts = await getAlerts(orgId);
  if (alerts.length === 0) return { sent: 0, skipped: 0, alerts: [] };
  const granted = await requestNotificationPermission();
  if (!granted) return { sent: 0, skipped: alerts.length, alerts };
  let scheduled: any[] = [];
  try {
    scheduled = await Notifications.getAllScheduledNotificationsAsync();
  } catch {
    scheduled = [];
  }
  const scheduledIds = new Set(scheduled.map((n: any) => String(n.identifier || '')));
  let sent = 0;
  let skipped = 0;
  for (const alert of alerts) {
    if (scheduledIds.has(alert.id)) {
      skipped++;
      continue;
    }
    try {
      await Notifications.scheduleNotificationAsync({
        identifier: alert.id,
        content: {
          title: alert.type === 'expired' ? 'Product expired' : alert.type === 'lowstock' ? 'Low stock' : 'Product expiring soon',
          body: alert.message,
          data: { sku: alert.sku, type: alert.type },
        },
        trigger: null,
      });
      sent++;
    } catch {
      skipped++;
    }
  }
  return { sent, skipped, alerts };
}

export async function cancelAllAlerts(): Promise<void> {
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch {}
}

export async function cancelAlert(alertId: string): Promise<void> {
  try {
    await Notifications.cancelScheduledNotificationAsync(alertId);
  } catch {}
}