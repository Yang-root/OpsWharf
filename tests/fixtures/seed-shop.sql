-- P1 集成测试种子数据（本地开发库）
-- 用法：mysql -h 127.0.0.1 -u root -p -e "source tests/fixtures/seed-shop.sql"

CREATE DATABASE IF NOT EXISTS shop DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE shop;

DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(64) NOT NULL,
  email VARCHAR(128) NOT NULL,
  city VARCHAR(32) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_email (email)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE TABLE orders (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT UNSIGNED NOT NULL,
  amount DECIMAL(10, 2) NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_user (user_id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

SET SESSION cte_max_recursion_depth = 20000;
INSERT INTO users (name, email, city)
WITH RECURSIVE seq(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM seq WHERE n < 10000
)
SELECT
  CONCAT('user_', n),
  CONCAT('user', n, '@example.com'),
  ELT(1 + MOD(n, 5), '北京', '上海', '广州', '深圳', '杭州')
FROM seq;

SET SESSION cte_max_recursion_depth = 200000;
INSERT INTO orders (user_id, amount, status)
WITH RECURSIVE seq(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM seq WHERE n < 100000
)
SELECT
  1 + MOD(n, 10000),
  ROUND(10 + MOD(n * 7, 990), 2),
  ELT(1 + MOD(n, 4), 'paid', 'pending', 'shipped', 'cancelled')
FROM seq;

-- 只读测试账号（仅用于本地集成测试）
CREATE USER IF NOT EXISTS 'ops_test'@'localhost' IDENTIFIED BY 'ops_test_pwd';
CREATE USER IF NOT EXISTS 'ops_test'@'127.0.0.1' IDENTIFIED BY 'ops_test_pwd';
GRANT SELECT ON shop.* TO 'ops_test'@'localhost';
GRANT SELECT ON shop.* TO 'ops_test'@'127.0.0.1';
FLUSH PRIVILEGES;
