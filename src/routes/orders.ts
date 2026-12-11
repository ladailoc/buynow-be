import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { getPaymentConfig } from '../config.js';

const createOrderSchema = z.object({
  customerName: z.string().trim().min(2, 'Họ tên phải có ít nhất 2 ký tự').max(120),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s]{9,15}$/, 'Số điện thoại không hợp lệ'),
  customerEmail: z.string().trim().email('Email không hợp lệ').max(150),
  shippingAddress: z.string().trim().min(5, 'Địa chỉ giao hàng quá ngắn').max(300),
  note: z.string().trim().max(500).optional().default(''),
  paymentMethod: z.enum(['COD', 'BANK_QR']),
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        quantity: z.number().int().min(1).max(99),
      })
    )
    .min(1, 'Đơn hàng phải có ít nhất 1 sản phẩm'),
});

function generateOrderCode(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `BN-${datePart}-${randPart}`;
}

export function expirePendingPaymentIfNeeded(db: DatabaseSync, orderId: number): void {
  const payment = db
    .prepare(
      `SELECT id, status, expires_at FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1`
    )
    .get(orderId) as { id: number; status: string; expires_at: string | null } | undefined;

  if (payment && payment.status === 'PENDING' && payment.expires_at) {
    if (Date.now() > new Date(payment.expires_at).getTime()) {
      db.prepare(`UPDATE payments SET status = 'EXPIRED', failure_reason = 'Hết hạn thanh toán' WHERE id = ?`).run(
        payment.id
      );
      db.prepare(`UPDATE orders SET payment_status = 'EXPIRED', updated_at = datetime('now') WHERE id = ?`).run(orderId);
    }
  }
}

export function createOrdersRouter(db: DatabaseSync): Router {
  const router = Router();

  router.post('/orders', (req, res) => {
    const parsed = createOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Thông tin đặt hàng không hợp lệ.',
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const input = parsed.data;
    // Merge duplicate productIds safely
    const qtyByProduct = new Map<number, number>();
    for (const item of input.items) {
      qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) || 0) + item.quantity);
    }

    const getProductStmt = db.prepare(
      `SELECT id, name, price, status, stock_qty FROM products WHERE id = ?`
    );

    const resolvedItems: Array<{
      productId: number;
      productName: string;
      unitPrice: number;
      quantity: number;
      lineTotal: number;
    }> = [];

    let totalAmount = 0;

    for (const [productId, quantity] of qtyByProduct.entries()) {
      const product = getProductStmt.get(productId) as
        | { id: number; name: string; price: number; status: string; stock_qty: number }
        | undefined;

      if (!product) {
        res.status(400).json({ error: `Sản phẩm ID ${productId} không tồn tại.` });
        return;
      }
      if (product.status !== 'IN_STOCK' || product.stock_qty < quantity) {
        res.status(400).json({
          error: `Sản phẩm "${product.name}" hiện không đủ hàng (còn ${product.stock_qty}).`,
        });
        return;
      }

      // Server-side authoritative pricing: never trust any price from frontend
      const unitPrice = Number(product.price);
      const lineTotal = unitPrice * quantity;
      totalAmount += lineTotal;

      resolvedItems.push({
        productId: product.id,
        productName: product.name,
        unitPrice,
        quantity,
        lineTotal,
      });
    }

    const orderCode = generateOrderCode();
    const paymentConfig = getPaymentConfig();
    const initialOrderStatus = 'PENDING_CONFIRMATION';
    const initialPaymentStatus = input.paymentMethod === 'COD' ? 'UNPAID' : 'PENDING';

    db.exec('BEGIN');
    try {
      const orderResult = db
        .prepare(
          `INSERT INTO orders (
             order_code, customer_name, customer_phone, customer_email,
             shipping_address, note, payment_method, order_status, payment_status, total_amount
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          orderCode,
          input.customerName,
          input.customerPhone,
          input.customerEmail,
          input.shippingAddress,
          input.note,
          input.paymentMethod,
          initialOrderStatus,
          initialPaymentStatus,
          totalAmount
        );

      const orderId = Number(orderResult.lastInsertRowid);
      const insertItemStmt = db.prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, line_total)
         VALUES (?, ?, ?, ?, ?, ?)`
      );

      for (const item of resolvedItems) {
        insertItemStmt.run(
          orderId,
          item.productId,
          item.productName,
          item.unitPrice,
          item.quantity,
          item.lineTotal
        );
      }

      const expiresAt =
        input.paymentMethod === 'BANK_QR'
          ? new Date(Date.now() + paymentConfig.expireMinutes * 60_000).toISOString()
          : null;

      const qrPayload =
        input.paymentMethod === 'BANK_QR' && paymentConfig.isConfigured
          ? JSON.stringify({
              configured: true,
              provider: paymentConfig.providerName,
              bankCode: paymentConfig.bankCode,
              bankAccount: paymentConfig.bankAccount,
              accountName: paymentConfig.accountName,
              amount: totalAmount,
              transferContent: orderCode,
              qrImageUrl: `https://img.vietqr.io/image/${encodeURIComponent(
                paymentConfig.bankCode
              )}-${encodeURIComponent(
                paymentConfig.bankAccount
              )}-compact2.png?amount=${totalAmount}&addInfo=${encodeURIComponent(
                orderCode
              )}&accountName=${encodeURIComponent(paymentConfig.accountName)}`,
            })
          : input.paymentMethod === 'BANK_QR'
            ? JSON.stringify({
                configured: false,
                provider: 'UNCONFIGURED',
                amount: totalAmount,
                transferContent: orderCode,
                message:
                  'Nhà cung cấp thanh toán chưa được cấu hình. Đơn hàng ở trạng thái chờ xác nhận.',
              })
            : null;

      db.prepare(
        `INSERT INTO payments (
           order_id, provider, method, expected_amount, paid_amount, status, qr_payload, expires_at
         ) VALUES (?, ?, ?, ?, 0, ?, ?, ?)`
      ).run(
        orderId,
        input.paymentMethod === 'COD' ? 'COD' : paymentConfig.providerName,
        input.paymentMethod,
        totalAmount,
        initialPaymentStatus,
        qrPayload,
        expiresAt
      );

      db.exec('COMMIT');

      res.status(201).json({
        order: {
          id: orderId,
          orderCode,
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          customerEmail: input.customerEmail,
          shippingAddress: input.shippingAddress,
          note: input.note,
          paymentMethod: input.paymentMethod,
          orderStatus: initialOrderStatus,
          paymentStatus: initialPaymentStatus,
          totalAmount,
          items: resolvedItems,
          providerConfigured: input.paymentMethod === 'BANK_QR' ? paymentConfig.isConfigured : true,
          payment: {
            status: initialPaymentStatus,
            expectedAmount: totalAmount,
            expiresAt,
            qrPayload: qrPayload ? JSON.parse(qrPayload) : null,
          },
        },
      });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  router.get('/orders/:orderCode', (req, res) => {
    const orderCode = req.params.orderCode.trim();
    const order = db
      .prepare(
        `SELECT id, order_code, customer_name, customer_phone, customer_email,
                shipping_address, note, payment_method, order_status, payment_status,
                total_amount, created_at, updated_at
         FROM orders WHERE order_code = ?`
      )
      .get(orderCode) as Record<string, unknown> | undefined;

    if (!order) {
      res.status(404).json({ error: 'Không tìm thấy đơn hàng với mã này.' });
      return;
    }

    const orderId = Number(order.id);
    expirePendingPaymentIfNeeded(db, orderId);

    const refreshedOrder = db
      .prepare(
        `SELECT id, order_code, customer_name, customer_phone, customer_email,
                shipping_address, note, payment_method, order_status, payment_status,
                total_amount, created_at, updated_at
         FROM orders WHERE id = ?`
      )
      .get(orderId) as Record<string, unknown>;

    const items = db
      .prepare(
        `SELECT product_id, product_name, unit_price, quantity, line_total
         FROM order_items WHERE order_id = ?`
      )
      .all(orderId);

    const payment = db
      .prepare(
        `SELECT id, provider, method, expected_amount, paid_amount, transaction_id,
                status, qr_payload, failure_reason, expires_at, verified_at, created_at
         FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1`
      )
      .get(orderId) as Record<string, unknown> | undefined;

    const paymentConfig = getPaymentConfig();

    res.json({
      order: {
        id: Number(refreshedOrder.id),
        orderCode: refreshedOrder.order_code,
        customerName: refreshedOrder.customer_name,
        customerPhone: refreshedOrder.customer_phone,
        customerEmail: refreshedOrder.customer_email,
        shippingAddress: refreshedOrder.shipping_address,
        note: refreshedOrder.note,
        paymentMethod: refreshedOrder.payment_method,
        orderStatus: refreshedOrder.order_status,
        paymentStatus: refreshedOrder.payment_status,
        totalAmount: Number(refreshedOrder.total_amount),
        createdAt: refreshedOrder.created_at,
        updatedAt: refreshedOrder.updated_at,
        items,
        providerConfigured:
          refreshedOrder.payment_method === 'BANK_QR' ? paymentConfig.isConfigured : true,
        payment: payment
          ? {
              provider: payment.provider,
              method: payment.method,
              expectedAmount: Number(payment.expected_amount),
              paidAmount: Number(payment.paid_amount),
              transactionId: payment.transaction_id,
              status: payment.status,
              failureReason: payment.failure_reason,
              expiresAt: payment.expires_at,
              verifiedAt: payment.verified_at,
              qrPayload:
                typeof payment.qr_payload === 'string' ? JSON.parse(payment.qr_payload) : null,
            }
          : null,
      },
    });
  });

  return router;
}
