export const READ_SCRIPT = `local v = redis.call('GET', KEYS[1]); if not v then return nil end; return {v, redis.call('PTTL', KEYS[1])}`;
export const PUBLISH_SCRIPT = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local deadline = tonumber(ARGV[3])
if now >= deadline or now >= tonumber(ARGV[4]) then
  redis.call('DEL', KEYS[2]); return 0
end
redis.call('SET', KEYS[1], ARGV[2], 'PXAT', deadline)
redis.call('DEL', KEYS[2]); return 1
`;
