import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';

export function createCatalogRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/categories', (_req, res) => {
    const categories = db
      .prepare(
        `SELECT c.id, c.slug, c.name, c.description, COUNT(p.id) AS product_count
         FROM categories c
         LEFT JOIN products p ON p.category_id = c.id
         GROUP BY c.id
         ORDER BY c.id ASC`
      )
      .all();
    res.json({ categories });
  });

  router.get('/products', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort.trim() : 'newest';

    const where: string[] = [];
    const params: Array<string | number> = [];

    if (q) {
      where.push('(LOWER(p.name) LIKE LOWER(?) OR LOWER(p.description) LIKE LOWER(?))');
      params.push(`%${q}%`, `%${q}%`);
    }
    if (category) {
      where.push('c.slug = ?');
      params.push(category);
    }
    if (status === 'IN_STOCK' || status === 'OUT_OF_STOCK') {
      where.push('p.status = ?');
      params.push(status);
    }

    let orderBy = 'p.id ASC';
    if (sort === 'price_asc') orderBy = 'p.price ASC, p.id ASC';
    else if (sort === 'price_desc') orderBy = 'p.price DESC, p.id ASC';
    else if (sort === 'newest') orderBy = 'p.id DESC';

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const products = db
      .prepare(
        `SELECT p.id, p.slug, p.name, p.description, p.image_url, p.price, p.status, p.stock_qty,
                c.id AS category_id, c.slug AS category_slug, c.name AS category_name
         FROM products p
         JOIN categories c ON c.id = p.category_id
         ${whereSql}
         ORDER BY ${orderBy}`
      )
      .all(...params);

    res.json({ products, total: products.length });
  });

  router.get('/products/:slugOrId', (req, res) => {
    const key = req.params.slugOrId;
    const isNumeric = /^\d+$/.test(key);
    const product = db
      .prepare(
        `SELECT p.id, p.slug, p.name, p.description, p.image_url, p.price, p.status, p.stock_qty,
                c.id AS category_id, c.slug AS category_slug, c.name AS category_name
         FROM products p
         JOIN categories c ON c.id = p.category_id
         WHERE ${isNumeric ? 'p.id = ?' : 'p.slug = ?'}`
      )
      .get(isNumeric ? Number(key) : key);

    if (!product) {
      res.status(404).json({ error: 'Không tìm thấy sản phẩm.' });
      return;
    }

    res.json({ product });
  });

  return router;
}
