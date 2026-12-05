import nextEnv from '@next/env';
import dns from 'node:dns';
import { isIP } from 'node:net';

export function loadDatabaseEnvironment(args = process.argv.slice(2)) {
  nextEnv.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('未配置 Supabase，拒绝使用本地测试存储代替云端。');
  const url = new URL(process.env.SUPABASE_URL);
  if (url.protocol !== 'https:') throw new Error('Supabase 必须使用 HTTPS。');
  const ip = args.find(arg => arg.startsWith('--supabase-ip='))?.split('=')[1];
  if (ip) {
    if (isIP(ip) !== 4) throw new Error('临时 DNS 地址必须是 IPv4。');
    const originalLookup = dns.lookup;
    dns.lookup = function (hostname, options, callback) {
      if (hostname !== url.hostname) return originalLookup.call(this, hostname, options, callback);
      const done = typeof options === 'function' ? options : callback;
      process.nextTick(() => typeof options === 'object' && options?.all ? done(null, [{ address: ip, family: 4 }]) : done(null, ip, 4));
    };
  }
  return { host: url.hostname, temporaryDns: !!ip };
}
