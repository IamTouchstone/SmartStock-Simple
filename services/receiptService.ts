// services/receiptService.ts
// Receipt = the supply document. One receipt per supply, shared by Supplier + Buyer.
// Status: Sent -> Received -> Disputed. No deletion, no fake status.
import { getAuthSession } from './inventoryService';

const BACKEND_URL = 'https://smartstock-simple-backend.vercel.app';

export function receiptStatusLabel(status: string): string {
  if (status === 'Received') return 'RECEIVED';
  if (status === 'Disputed') return 'DISPUTED';
  return 'SENT';
}

export async function getReceipt(supplyId: string): Promise<{ success: boolean; receipt?: any; error?: string }> {
  try {
    if (!supplyId) return { success: false, error: 'Missing receipt.' };
    const { token } = await getAuthSession();
    const res = await fetch(`${BACKEND_URL}/api/receipt/get`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ supplyId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Backend failed (${res.status})`);
    if (!data?.receipt) return { success: false, error: 'Receipt not found.' };
    return { success: true, receipt: data.receipt };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to fetch receipt.' };
  }
}

export function formatReceiptForPrint(receipt: any): string {
  if (!receipt) return 'Receipt not found.';
  const lines: string[] = [];
  lines.push('SMARTSTOCK - SUPPLY RECEIPT');
  lines.push(`Receipt No: ${receipt.receiptNo || receipt.id || ''}`);
  lines.push(`Share Code: ${receipt.shareCode || ''}`);
  lines.push(`Status: ${receiptStatusLabel(receipt.status || 'Sent')}`);
  lines.push('');
  lines.push(`Supplied At: ${receipt.supplied_at || receipt.created_at || ''}`);
  lines.push(`Received At: ${receipt.received_at || 'Not yet received'}`);
  lines.push('');
  lines.push(`Supplier: ${receipt.supplier_name || ''}`);
  lines.push(`Supplier Phone: ${receipt.supplier_phone || ''}`);
  lines.push(`Buyer: ${receipt.buyer_name || receipt.receiver_org_name || ''}`);
  lines.push(`Buyer Phone: ${receipt.buyer_phone || ''}`);
  lines.push(`Received By: ${receipt.received_by_name || ''}`);
  lines.push('');
  lines.push('ITEMS:');
  lines.push('Name | Supplied | Received | Damaged | Short | Price | Total');
  const items = receipt.receivedItems?.length ? receipt.receivedItems : (receipt.items || []);
  let grandTotal = 0;
  for (const it of items) {
    const supplied = Number(it.qtySupplied ?? it.qty_supplied ?? 0);
    const received = Number(it.qtyReceived ?? supplied);
    const damaged = Number(it.qtyDamaged ?? 0);
    const short = Number(it.qtyShort ?? 0);
    const price = Number(it.price || 0);
    const total = received * price;
    grandTotal += total;
    lines.push(`${it.name || ''} | ${supplied} | ${received} | ${damaged} | ${short} | ${price} | ${total}`);
  }
  lines.push('');
  lines.push(`Total Qty Supplied: ${receipt.totalQtySupplied ?? ''}`);
  lines.push(`Total Qty Received: ${receipt.totalQtyReceived ?? ''}`);
  lines.push(`Total Damaged: ${receipt.totalQtyDamaged ?? 0}`);
  lines.push(`Total Short: ${receipt.totalQtyShort ?? 0}`);
  lines.push(`Total Amount: ${receipt.totalAmount ?? grandTotal}`);
  lines.push('');
  lines.push(`Driver: ${receipt.driver || ''}`);
  lines.push(`Vehicle: ${receipt.vehicle || ''}`);
  lines.push(`Supplier Notes: ${receipt.notes || ''}`);
  lines.push(`Receiver Notes: ${receipt.receiver_notes || ''}`);
  lines.push('');
  lines.push(`Signature: ${receipt.receiver_signature ? 'Signed' : 'Not signed'}`);
  lines.push(`Invoice Photo: ${receipt.invoicePhoto || receipt.receiver_invoice_photo ? 'Attached' : 'None'}`);
  return lines.join('\n');
}