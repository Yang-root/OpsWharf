-- D2 PostgreSQL 种子数据（仅本地测试）
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  email VARCHAR(128) NOT NULL UNIQUE,
  city VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount NUMERIC(10, 2) NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_orders_user ON orders(user_id);
CREATE INDEX idx_orders_status ON orders(status);

INSERT INTO users (name, email, city)
SELECT
  'user_' || n,
  'user' || n || '@example.com',
  (ARRAY['北京', '上海', '广州', '深圳', '杭州'])[1 + (n % 5)]
FROM generate_series(1, 10000) AS n;

INSERT INTO orders (user_id, amount, status)
SELECT
  1 + (n % 10000),
  round((10 + ((n * 7) % 990))::numeric, 2),
  (ARRAY['paid', 'pending', 'shipped', 'cancelled'])[1 + (n % 4)]
FROM generate_series(1, 100000) AS n;

CREATE USER ops_test WITH PASSWORD 'ops_test_pwd';
GRANT CONNECT ON DATABASE shop TO ops_test;
GRANT USAGE ON SCHEMA public TO ops_test;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO ops_test;
