-- 允许宿主机通过映射端口使用只读账号
CREATE USER IF NOT EXISTS 'ops_test'@'%' IDENTIFIED BY 'ops_test_pwd';
GRANT SELECT ON shop.* TO 'ops_test'@'%';
FLUSH PRIVILEGES;
