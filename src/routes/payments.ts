import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { getPaymentConfig } from '../config.js';
import { expirePendingPaymentIfNeeded } from './orders.js';

const webhookSchema = z.object({
  orderCode: z.string().trim().min(1),
  transactionId: z.string().trim().min(1),
  paidAmount: z.number().int().nonnegative(),
  status: z.enum(['SUCCESS', 'FAILED']),
  failureReason: z.string().trim().max(300).optional(),
});

function verifyWebhookSignature(rawBody: Buffer | undefined, signatureHeader: string, secret: string): boolean {
  if (!rawBody || !signatureHeader || !secret) return false;
  const expectedBuf = Buffer.from(crypto.createHmac('sha256', secret).update(rawBody).digest('hex'), 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim().toLowerCase(), 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function createPaymentsRouter(db: DatabaseSync): Router {
  const router = Router();

  router.post('/payments/webhook', (req: Request & { rawBody?: Buffer }, res) => {
    const paymentConfig = getPaymentConfig();
    if (!paymentConfig.webhookSecret) {
      res.status(503).json({
        error: 'Nhà cung cấp thanh toán chưa được cấu hình (thiếu PAYMENT_WEBHOOK_SECRET).',
      });
      return;
    }

    const signature = req.header('x-webhook-signature') || '';
    if (!verifyWebhookSignature(req.rawBody, signature, paymentConfig.webhookSecret)) {
      res.status(401).json({ error: 'Chữ ký webhook không hợp lệ.' });
      return;
    }

    const parsed = webhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dữ liệu webhook không hợp lệ.', details: parsed.error.flatten() });
      return;
    }

    const payload = parsed.data;

    // 1. Duplicate transaction protection
    const existingTx = db
      .prepare(`SELECT id, order_id, status FROM payments WHERE transaction_id = ?`)
      .get(payload.transactionId);
    if (existingTx) {
      res.status(409).json({
        duplicate: true,
        error: 'Giao dịch đã được xử lý trước đó.',
      });
      return;
    }

    // 2. Match order
    const order = db
      .prepare(
        `SELECT id, order_code, payment_method, payment_status, total_amount
         FROM orders WHERE order_code = ?`
      )
      .get(payload.orderCode) as
      | {
          id: number;
          order_code: string;
          payment_method: string;
          payment_status: string;
          total_amount: number;
        }
      | undefined;

    if (!order) {
      res.status(404).json({ error: 'Không tìm thấy đơn hàng tương ứng.' });
      return;
    }

    if (order.payment_method !== 'BANK_QR') {
      res.status(422).json({ error: 'Đơn hàng không sử dụng phương thức thanh toán chuyển khoản QR.' });
      return;
    }

    expirePendingPaymentIfNeeded(db, order.id);

    const payment = db
      .prepare(`SELECT id, status, expected_amount FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1`)
      .get(order.id) as { id: number; status: string; expected_amount: number } | undefined;

    if (!payment) {
      res.status(404).json({ error: 'Không tìm thấy phiên thanh toán.' });
      return;
    }

    if (payment.status === 'PAID') {
      res.status(409).json({ error: 'Đơn hàng đã được thanh toán trước đó.' });
      return;
    }

    if (payment.status === 'EXPIRED') {
      res.status(422).json({
        status: 'EXPIRED',
        error: 'Phiên thanh toán đã hết hạn. Không thể xác nhận PAID.',
      });
      return;
    }

    const rawJson = JSON.stringify(payload);

    // 3. Handle failed transaction from provider
    if (payload.status === 'FAILED') {
      const reason = payload.failureReason || 'Giao dịch thanh toán thất bại từ nhà cung cấp.';
      db.exec('BEGIN');
      try {
        db.prepare(
          `UPDATE payments
           SET status = 'FAILED', transaction_id = ?, paid_amount = ?, failure_reason = ?, raw_payload = ?
           WHERE id = ?`
        ).run(payload.transactionId, payload.paidAmount, reason, rawJson, payment.id);
        db.prepare(`UPDATE orders SET payment_status = 'FAILED', updated_at = datetime('now') WHERE id = ?`).run(
          order.id
        );
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      res.status(200).json({ status: 'FAILED', orderCode: order.order_code, reason });
      return;
    }

    // 4. Reconcile paid amount against authoritative expected amount
    if (payload.paidAmount < Number(payment.expected_amount)) {
      const reason = `Số tiền chuyển khoản không đủ (${payload.paidAmount} < ${payment.expected_amount}).`;
      db.exec('BEGIN');
      try {
        db.prepare(
          `UPDATE payments
           SET status = 'FAILED', transaction_id = ?, paid_amount = ?, failure_reason = ?, raw_payload = ?
           WHERE id = ?`
        ).run(payload.transactionId, payload.paidAmount, reason, rawJson, payment.id);
        db.prepare(`UPDATE orders SET payment_status = 'FAILED', updated_at = datetime('now') WHERE id = ?`).run(
          order.id
        );
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      res.status(422).json({
        status: 'FAILED',
        orderCode: order.order_code,
        error: reason,
      });
      return;
    }

    // 5. Valid transaction: mark PAID & confirm order atomically
    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE payments
         SET status = 'PAID', transaction_id = ?, paid_amount = ?, failure_reason = NULL,
             raw_payload = ?, verified_at = datetime('now')
         WHERE id = ?`
      ).run(payload.transactionId, payload.paidAmount, rawJson, payment.id);

      db.prepare(
        `UPDATE orders
         SET payment_status = 'PAID', order_status = 'CONFIRMED', updated_at = datetime('now')
         WHERE id = ?`
      ).run(order.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.status(200).json({
      status: 'PAID',
      orderCode: order.order_code,
      transactionId: payload.transactionId,
    });
  });

  return router;
}
