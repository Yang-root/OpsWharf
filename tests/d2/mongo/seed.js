// D2 MongoDB 种子数据（仅本地测试）
const shop = db.getSiblingDB('shop');

shop.orders.insertMany([
  { code: 'A-1001', status: 'paid', amount: 128.5, createdAt: new Date('2026-11-01T08:00:00Z') },
  { code: 'A-1002', status: 'paid', amount: 66.0, createdAt: new Date('2026-11-02T09:30:00Z') },
  { code: 'A-1003', status: 'unpaid', amount: 19.9, createdAt: new Date('2026-11-03T12:15:00Z') }
]);

shop.users.insertMany([
  { name: 'user_1', city: '北京', tags: ['new'] },
  { name: 'user_2', city: '上海', tags: ['vip'] },
  { name: 'user_3', city: '深圳', tags: [] }
]);

shop.orders.createIndex({ status: 1 });
shop.orders.createIndex({ code: 1 }, { unique: true });

print('mongo seed done: orders=' + shop.orders.countDocuments() + ', users=' + shop.users.countDocuments());
