import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { appConfig } from '../config.js';
import { openDatabase } from './database.js';

interface SeedCategory {
  slug: string;
  name: string;
  description: string;
}

interface SeedProduct {
  categorySlug: string;
  slug: string;
  name: string;
  description: string;
  imageUrl: string;
  price: number;
  status: 'IN_STOCK' | 'OUT_OF_STOCK';
  stockQty: number;
}

const CATEGORIES: SeedCategory[] = [
  {
    slug: 'outerwear',
    name: 'Áo khoác & Blazer',
    description: 'Áo blazer, trench coat, denim và áo khoác giữ ấm phom dáng chuẩn mực cho mọi mùa.',
  },
  {
    slug: 'tops',
    name: 'Áo sơ mi & Áo thun',
    description: 'Áo sơ mi Oxford, poplin, áo thun cotton heavyweight và áo len dệt kim thanh lịch.',
  },
  {
    slug: 'bottoms',
    name: 'Quần & Váy',
    description: 'Quần tây xếp ly, jeans selvedge, chinos, quần đũi ống rộng và chân váy midi tối giản.',
  },
];

const PRODUCTS: SeedProduct[] = [
  // Category 1: Áo khoác & Blazer (5 sản phẩm)
  {
    categorySlug: 'outerwear',
    slug: 'linen-blazer-beige',
    name: 'Áo Blazer Linen Beige Tối Giản',
    description: 'Chất liệu linen pha thoáng mát, phom suông hai khuy thanh lịch, dễ phối cùng áo thun hoặc sơ mi cho phong cách công sở hiện đại.',
    imageUrl: '/images/products/linen-blazer-beige.jpg',
    price: 1450000,
    status: 'IN_STOCK',
    stockQty: 18,
  },
  {
    categorySlug: 'outerwear',
    slug: 'wool-trench-coat',
    name: 'Áo Khoác Trench Coat Dáng Dài',
    description: 'Vải dạ len pha chống gió giữ ấm tốt, thiết kế ve áo cổ điển kèm đai thắt eo tôn dáng cho những ngày se lạnh.',
    imageUrl: '/images/products/wool-trench-coat.jpg',
    price: 2190000,
    status: 'IN_STOCK',
    stockQty: 12,
  },
  {
    categorySlug: 'outerwear',
    slug: 'denim-jacket-indigo',
    name: 'Áo Khoác Denim Indigo Cổ Điển',
    description: 'Vải denim cotton 13oz nhuộm chàm sâu bền màu, đường may nổi chắc chắn và túi ngực tiện dụng mang đậm nét bụi bặm vượt thời gian.',
    imageUrl: '/images/products/denim-jacket-indigo.jpg',
    price: 1150000,
    status: 'IN_STOCK',
    stockQty: 24,
  },
  {
    categorySlug: 'outerwear',
    slug: 'bomber-jacket-olive',
    name: 'Áo Khoác Bomber Vải Dù Olive',
    description: 'Bề mặt vải dù trượt nước nhẹ, bo cổ tay và gấu áo co giãn ôm gọn gàng, phù hợp di chuyển hằng ngày.',
    imageUrl: '/images/products/bomber-jacket-olive.jpg',
    price: 980000,
    status: 'IN_STOCK',
    stockQty: 20,
  },
  {
    categorySlug: 'outerwear',
    slug: 'leather-biker-jacket',
    name: 'Áo Khoác Da Biker Đen Giới Hạn',
    description: 'Da thuộc cao cấp mềm mại, khóa kéo kim loại bạc sắc nét và ve áo bất đối xứng tạo điểm nhấn cá tính phiên bản giới hạn.',
    imageUrl: '/images/products/leather-biker-jacket.jpg',
    price: 2890000,
    status: 'OUT_OF_STOCK',
    stockQty: 0,
  },

  // Category 2: Áo sơ mi & Áo thun (5 sản phẩm)
  {
    categorySlug: 'tops',
    slug: 'oxford-shirt-white',
    name: 'Áo Sơ Mi Oxford Trắng Classic',
    description: 'Vải cotton Oxford dệt dày dặn ít nhăn, cổ áo cài nút chỉn chu, phù hợp từ môi trường văn phòng đến dạo phố cuối tuần.',
    imageUrl: '/images/products/oxford-shirt-white.jpg',
    price: 590000,
    status: 'IN_STOCK',
    stockQty: 35,
  },
  {
    categorySlug: 'tops',
    slug: 'heavyweight-tee-black',
    name: 'Áo Thun Cotton Heavyweight Đen',
    description: 'Cotton 260gsm đứng phom không bai dão, cổ tròn bo dày dặn và bề mặt vải mịn thoáng khí mặc suốt cả ngày.',
    imageUrl: '/images/products/heavyweight-tee-black.jpg',
    price: 390000,
    status: 'IN_STOCK',
    stockQty: 45,
  },
  {
    categorySlug: 'tops',
    slug: 'knit-polo-cream',
    name: 'Áo Polo Len Dệt Kim Kem',
    description: 'Sợi dệt kim thoáng nhẹ với cổ bẻ không nút tinh tế, sắc kem trung tính mang lại vẻ ngoài gọn gàng và nhã nhặn.',
    imageUrl: '/images/products/knit-polo-cream.jpg',
    price: 650000,
    status: 'IN_STOCK',
    stockQty: 28,
  },
  {
    categorySlug: 'tops',
    slug: 'striped-poplin-shirt',
    name: 'Áo Sơ Mi Poplin Kẻ Sọc Xanh',
    description: 'Vải cotton poplin mịn mát với họa tiết sọc xanh thanh mảnh, phom relaxed fit thoải mái dễ sơ vin hoặc khoác ngoài.',
    imageUrl: '/images/products/striped-poplin-shirt.jpg',
    price: 620000,
    status: 'IN_STOCK',
    stockQty: 22,
  },
  {
    categorySlug: 'tops',
    slug: 'merino-sweater-charcoal',
    name: 'Áo Len Cổ Tròn Merino Xám Than',
    description: 'Len Merino mềm mịn không gây ngứa, giữ nhiệt tự nhiên và nhẹ nhàng để mặc riêng hoặc phối lớp bên trong blazer.',
    imageUrl: '/images/products/merino-sweater-charcoal.jpg',
    price: 890000,
    status: 'IN_STOCK',
    stockQty: 16,
  },

  // Category 3: Quần & Váy (5 sản phẩm)
  {
    categorySlug: 'bottoms',
    slug: 'pleated-trousers-navy',
    name: 'Quần Tây Xếp Ly Ống Suông Navy',
    description: 'Thiết kế hai ly trước tạo độ rủ tự nhiên, chất vải đứng phom ít nhăn giúp tôn chiều cao và giữ vẻ chỉn chu suốt ngày dài.',
    imageUrl: '/images/products/pleated-trousers-navy.svg',
    price: 780000,
    status: 'IN_STOCK',
    stockQty: 30,
  },
  {
    categorySlug: 'bottoms',
    slug: 'selvedge-jeans-blue',
    name: 'Quần Jeans Straight Fit Xanh Đậm',
    description: 'Vải denim biên dệt selvedge bền bỉ, ống đứng cổ điển màu xanh đậm dễ phối cùng giày sneaker hoặc boots da.',
    imageUrl: '/images/products/selvedge-jeans-blue.svg',
    price: 920000,
    status: 'IN_STOCK',
    stockQty: 26,
  },
  {
    categorySlug: 'bottoms',
    slug: 'khaki-chinos-sand',
    name: 'Quần Kaki Chinos Màu Cát',
    description: 'Cotton twill co giãn nhẹ thoải mái vận động, tông màu cát trung tính linh hoạt cho cả trang phục smart-casual lẫn thường ngày.',
    imageUrl: '/images/products/khaki-chinos-sand.jpg',
    price: 690000,
    status: 'IN_STOCK',
    stockQty: 32,
  },
  {
    categorySlug: 'bottoms',
    slug: 'linen-wide-pants',
    name: 'Quần Ống Rộng Vải Đũi Nâu Nhạt',
    description: 'Chất liệu đũi linen thoáng nhẹ, cạp chun sau giấu khéo kèm dây rút bên trong mang lại cảm giác thư thái trong thời tiết nhiệt đới.',
    imageUrl: '/images/products/linen-wide-pants.jpg',
    price: 740000,
    status: 'IN_STOCK',
    stockQty: 19,
  },
  {
    categorySlug: 'bottoms',
    slug: 'midi-pleated-skirt',
    name: 'Chân Váy Midi Xếp Ly Đen',
    description: 'Những nếp xếp ly sắc sảo tạo chuyển động mềm mại theo từng bước đi, độ dài qua gối thanh lịch dễ phối mọi kiểu áo.',
    imageUrl: '/images/products/midi-pleated-skirt.jpg',
    price: 760000,
    status: 'IN_STOCK',
    stockQty: 21,
  },
];

export function seedDatabase(db: DatabaseSync): void {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM categories').get() as { count: number };
  if (Number(existing.count) > 0) return;

  const insertCat = db.prepare('INSERT INTO categories (slug, name, description) VALUES (?, ?, ?)');
  const getCat = db.prepare('SELECT id FROM categories WHERE slug = ?');
  const insertProd = db.prepare(
    `INSERT INTO products (category_id, slug, name, description, image_url, price, status, stock_qty)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const cat of CATEGORIES) {
    insertCat.run(cat.slug, cat.name, cat.description);
  }

  for (const p of PRODUCTS) {
    const row = getCat.get(p.categorySlug) as { id: number } | undefined;
    if (!row) throw new Error(`Missing category ${p.categorySlug}`);
    insertProd.run(row.id, p.slug, p.name, p.description, p.imageUrl, p.price, p.status, p.stockQty);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openDatabase(appConfig.databasePath);
  seedDatabase(db);
  console.log('Database seeded successfully at', appConfig.databasePath);
  db.close();
}
