import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { authorizationUrl, callback } from '../../src/server/schwab-client.ts';

function temporaryCertificate() {
  const git = 'C:/Program Files/Git/usr/bin/openssl.exe';
  const command = process.platform === 'win32' && existsSync(git) ? git : 'openssl';
  const pem = execFileSync(command, [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-days', '1', '-keyout', '-', '-out', '-',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const cert = pem.slice(pem.indexOf('-----BEGIN CERTIFICATE'));
  return { cert, key: pem.slice(0, pem.indexOf('-----BEGIN CERTIFICATE')) };
}

export async function authorize(id, login, ready, timeout = 300000) {
  const tls = temporaryCertificate();
  const state = randomBytes(32).toString('hex');
  const start = '/start/' + randomBytes(24).toString('hex');
  const target = new URL(callback);
  let started = false, used = false;
  return new Promise((resolve, reject) => {
    const server = createServer(tls, async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      const invalid = () => { res.writeHead(400); res.end('无效的授权请求。'); };
      if (used || req.method !== 'GET' || req.headers.host !== target.host) return invalid();
      if (!started && req.url === start) {
        started = true;
        res.writeHead(302, { Location: authorizationUrl(id, state) });
        return res.end();
      }
      if (!started || !req.url.startsWith('/?')) return invalid();
      const params = new URLSearchParams(req.url.slice(2));
      if (params.get('state') !== state || params.getAll('state').length !== 1) return invalid();
      used = true;
      clearTimeout(timer);
      server.close();
      const code = params.get('code');
      if (params.has('error') || !code || params.getAll('code').length !== 1) {
        res.end('未完成嘉信授权，请关闭此页面。');
        return reject(new Error('denied'));
      }
      try {
        await login(code);
        res.end('嘉信授权已加密保存至云端。请关闭此页面，在工作台的「设置 → 嘉信账户」查看同步结果。');
        resolve();
      } catch (error) {
        res.writeHead(502);
        res.end('授权未保存，请查看本机终端。');
        reject(error);
      }
    });
    const timer = setTimeout(() => {
      server.close();
      server.closeAllConnections();
      reject(new Error('timeout'));
    }, timeout);
    server.once('error', error => { clearTimeout(timer); reject(error); });
    server.listen(Number(target.port), target.hostname, () => {
      ready(callback + start, new X509Certificate(tls.cert).fingerprint256);
    });
  });
}
