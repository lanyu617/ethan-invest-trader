import { HttpError } from '../server/config.mjs';
import { cloudSchwab } from '../src/server/schwab.ts';
import { loadDatabaseEnvironment } from './lib/database-environment.mjs';
import { authorize } from './lib/schwab-callback.mjs';

try {
  loadDatabaseEnvironment();
  const id = process.env.SCHWAB_CLIENT_ID?.trim(), secret = process.env.SCHWAB_CLIENT_SECRET?.trim();
  if (!id || !secret) throw new HttpError(400, '请先填写 .env.local 中的 SCHWAB_CLIENT_ID 和 SCHWAB_CLIENT_SECRET。');
  const service = cloudSchwab();
  if (!await service.ready()) throw new HttpError(503, '云端任务尚未启用或本机与线上密钥不一致。');
  await authorize(id, code => service.login({ id, secret }, code), (url, fingerprint) => {
    console.log('授权成功后，嘉信应用凭据和令牌将加密保存至项目的 Supabase，供云端只读同步。');
    console.log('请在本机浏览器中打开以下一次性链接（5 分钟有效，请勿分享）');
    console.log(url);
    console.log('本机临时证书 SHA-256', fingerprint);
    console.log('如有证书提示，请核对地址为 https://127.0.0.1:8182 且指纹匹配。仅在嘉信官方页面登录。');
  });
  console.log('授权已加密保存，云端将在 5 分钟内自动同步。可在「设置 → 嘉信账户」查看。');
} catch (error) {
  const hint = error instanceof HttpError ? error.message
    : error.code === 'EADDRINUSE' ? '本机 8182 端口已占用。'
    : error.code === 'ENOENT' ? '未找到 OpenSSL，请安装 Git for Windows 或 OpenSSL。'
    : error.message === 'timeout' ? '授权超时，请重新运行。'
    : error.message === 'denied' ? '未获得授权。'
    : '嘉信授权失败，请核对本机配置、回调地址、网络及存储权限后重试。';
  console.error(hint);
  process.exitCode = 1;
}
