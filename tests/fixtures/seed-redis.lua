-- Redis 演示数据（只用于本地测试，写入前请确认目标实例）
-- 用法：
--   redis-cli -n 0 --eval tests/fixtures/seed-redis.lua , shop full
--   redis-cli -n 1 --eval tests/fixtures/seed-redis.lua , shop small
-- 参数：ARGV[1] 键前缀，ARGV[2] full | small

local prefix = ARGV[1] or 'shop'
local mode = ARGV[2] or 'full'

for i = 1, 1000 do
  redis.call('SET', prefix .. ':user:' .. i, 'user-' .. i)
end

for i = 1, 200 do
  redis.call('SET', prefix .. ':session:' .. i, 'token-' .. i, 'EX', 3600)
end

for i = 1, 500 do
  redis.call('ZADD', prefix .. ':rank', i, 'player-' .. i)
end

for i = 1, 300 do
  redis.call('SADD', prefix .. ':tags', 'tag-' .. i)
end

if mode == 'full' then
  -- 大 Hash / 大 List，用于验证详情截断
  for i = 1, 5000 do
    redis.call('HSET', prefix .. ':big:hash', 'field:' .. i, 'value-' .. i)
  end
  for i = 1, 5000 do
    redis.call('RPUSH', prefix .. ':big:list', 'item-' .. i)
  end
end

return redis.call('DBSIZE')
