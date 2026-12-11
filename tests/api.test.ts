import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';

function signBody(body: unknown, secret: string): string {
  return crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');
}

describe('BuyNow Backend API & Payment Integrity', () => {
  let db: DatabaseSync;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.PAYMENT_BANK_CODE;
    delete process.env.PAYMENT_BANK_ACCOUNT;
    delete process.env.PAYMENT_ACCOUNT_NAME;
    db = openDatabase(':memory:');
    seedDatabase(db);
  });

  afterEach(() => {
    db.close();
    process.env = originalEnv;
  });

  it('serves 3 categories and 15 seeded products (5 per category) with search, filter, and sort', async () => {
    const app = createApp(db);

    const catRes = await request(app).get('/api/categories');
    expect(catRes.status).toBe(200);
    expect(catRes.body.categories).toHaveLength(3);
    for (const c of catRes.body.categories) {
      expect(Number(c.product_count)).toBe(5);
    }

    const allRes = await request(app).get('/api/products?sort=price_asc');
    expect(allRes.status).toBe(200);
    expect(allRes.body.products).toHaveLength(15);
    expect(allRes.body.products[0].price).toBeLessThanOrEqual(allRes.body.products[1].price);

    const topsRes = await request(app).get('/api/products?category=tops');
    expect(topsRes.status).toBe(200);
    expect(topsRes.body.products).toHaveLength(5);

    const filterRes = await request(app).get('/api/products?category=tops&q=Oxford');
    expect(filterRes.status).toBe(200);
    expect(filterRes.body.products).toHaveLength(1);
    expect(filterRes.body.products[0].slug).toBe('oxford-shirt-white');

    const detailRes = await request(app).get('/api/products/linen-blazer-beige');
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.product.price).toBe(1450000);
    expect(detailRes.body.product.image_url).toBe('/images/products/linen-blazer-beige.jpg');
  });

  it('allows guest COD checkout and computes authoritative total server-side (ignoring tampered prices)', async () => {
    const app = createApp(db);
    const prodRes = await request(app).get('/api/products/linen-blazer-beige');
    const productId = Number(prodRes.body.product.id);

    const orderRes = await request(app)
      .post('/api/orders')
      .send({
        customerName: 'Nguyen Van A',
        customerPhone: '0901234567',
        customerEmail: 'a@example.com',
        shippingAddress: '123 Le Loi, Quan 1, TP.HCM',
        paymentMethod: 'COD',
        // Tampered fields must be ignored; price comes strictly from DB (1450000 * 2 = 2900000)
        totalAmount: 1,
        items: [{ productId, quantity: 2, unitPrice: 1 }],
      });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.order.orderCode).toMatch(/^BN-\d{8}-[A-F0-9]{6}$/);
    expect(orderRes.body.order.totalAmount).toBe(2900000);
    expect(orderRes.body.order.orderStatus).toBe('PENDING_CONFIRMATION');
    expect(orderRes.body.order.paymentStatus).toBe('UNPAID');
  });

  it('rejects out-of-stock products', async () => {
    const app = createApp(db);
    const oosRes = await request(app).get('/api/products/leather-biker-jacket');
    expect(oosRes.status).toBe(200);
    expect(oosRes.body.product.status).toBe('OUT_OF_STOCK');
    const oosId = Number(oosRes.body.product.id);

    const res = await request(app)
      .post('/api/orders')
      .send({
        customerName: 'Nguyen Van B',
        customerPhone: '0901234568',
        customerEmail: 'b@example.com',
        shippingAddress: '456 Nguyen Hue, Quan 1',
        paymentMethod: 'COD',
        items: [{ productId: oosId, quantity: 1 }],
      });

    expect(res.status).toBe(400);
  });

  it('keeps BANK_QR unverified when provider is unconfigured and rejects fake webhook verification', async () => {
    const app = createApp(db);
    const prodRes = await request(app).get('/api/products/linen-blazer-beige');
    const productId = Number(prodRes.body.product.id);

    const orderRes = await request(app)
      .post('/api/orders')
      .send({
        customerName: 'Tran Thi C',
        customerPhone: '0912345678',
        customerEmail: 'c@example.com',
        shippingAddress: '789 Hai Ba Trung, Quan 3',
        paymentMethod: 'BANK_QR',
        items: [{ productId, quantity: 1 }],
      });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.order.paymentStatus).toBe('PENDING');
    expect(orderRes.body.order.providerConfigured).toBe(false);

    const hookRes = await request(app)
      .post('/api/payments/webhook')
      .send({
        orderCode: orderRes.body.order.orderCode,
        transactionId: 'TX-UNCONFIGURED',
        paidAmount: 1450000,
        status: 'SUCCESS',
      });

    expect(hookRes.status).toBe(503);
  });

  it('handles webhook signature, underpaid, failed, expired, valid PAID, and duplicate transactions', async () => {
    process.env.PAYMENT_PROVIDER_NAME = 'VIETQR_MOCK';
    process.env.PAYMENT_BANK_CODE = 'VCB';
    process.env.PAYMENT_BANK_ACCOUNT = '0123456789';
    process.env.PAYMENT_ACCOUNT_NAME = 'BUYNOW STORE';
    process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook-secret-key';

    const app = createApp(db);
    const prodRes = await request(app).get('/api/products/linen-blazer-beige');
    const productId = Number(prodRes.body.product.id);

    const createQrOrder = async () =>
      request(app)
        .post('/api/orders')
        .send({
          customerName: 'Le Van D',
          customerPhone: '0987654321',
          customerEmail: 'd@example.com',
          shippingAddress: '10 Dien Bien Phu',
          paymentMethod: 'BANK_QR',
          items: [{ productId, quantity: 1 }],
        });

    // 1. Invalid signature -> 401
    const o1 = await createQrOrder();
    const badBody = { orderCode: o1.body.order.orderCode, transactionId: 'TX-BAD-SIG', paidAmount: 1450000, status: 'SUCCESS' };
    const badSigRes = await request(app)
      .post('/api/payments/webhook')
      .set('x-webhook-signature', '0'.repeat(64))
      .send(badBody);
    expect(badSigRes.status).toBe(401);

    // 2. Underpaid (chuyển thiếu tiền) -> 422 FAILED, not PAID
    const underBody = { orderCode: o1.body.order.orderCode, transactionId: 'TX-UNDER-1', paidAmount: 500000, status: 'SUCCESS' };
    const underRes = await request(app)
      .post('/api/payments/webhook')
      .set('x-webhook-signature', signBody(underBody, process.env.PAYMENT_WEBHOOK_SECRET!))
      .send(underBody);
    expect(underRes.status).toBe(422);
    const check1 = await request(app).get(`/api/orders/${o1.body.order.orderCode}`);
    expect(check1.body.order.paymentStatus).toBe('FAILED');
    expect(check1.body.order.orderStatus).toBe('PENDING_CONFIRMATION');

    // 3. Valid payment on fresh order + duplicate tx rejection
    const o2 = await createQrOrder();
    const okBody = { orderCode: o2.body.order.orderCode, transactionId: 'TX-OK-1', paidAmount: 1450000, status: 'SUCCESS' };
    const okSig = signBody(okBody, process.env.PAYMENT_WEBHOOK_SECRET!);
    const okRes = await request(app).post('/api/payments/webhook').set('x-webhook-signature', okSig).send(okBody);
    expect(okRes.status).toBe(200);
    expect(okRes.body.status).toBe('PAID');

    const check2 = await request(app).get(`/api/orders/${o2.body.order.orderCode}`);
    expect(check2.body.order.paymentStatus).toBe('PAID');
    expect(check2.body.order.orderStatus).toBe('CONFIRMED');

    const dupRes = await request(app).post('/api/payments/webhook').set('x-webhook-signature', okSig).send(okBody);
    expect(dupRes.status).toBe(409);

    // 4. Expired payment -> 422 EXPIRED
    const o3 = await createQrOrder();
    db.prepare(`UPDATE payments SET expires_at = '2020-01-01T00:00:00.000Z' WHERE order_id = ?`).run(
      o3.body.order.id
    );
    const expBody = { orderCode: o3.body.order.orderCode, transactionId: 'TX-EXP-1', paidAmount: 1450000, status: 'SUCCESS' };
    const expRes = await request(app)
      .post('/api/payments/webhook')
      .set('x-webhook-signature', signBody(expBody, process.env.PAYMENT_WEBHOOK_SECRET!))
      .send(expBody);
    expect(expRes.status).toBe(422);
    const check3 = await request(app).get(`/api/orders/${o3.body.order.orderCode}`);
    expect(check3.body.order.paymentStatus).toBe('EXPIRED');
  });
});
