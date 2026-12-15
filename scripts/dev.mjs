// 开发预览：esbuild 监听源码 + 本地服务器。
// 用法：node scripts/dev.mjs [端口，默认 5173]
//
// 只在电脑上预览时：如果项目根目录有 shark-import.json（scripts/import_shark.py 生成的），
// 页面打开时会自动把它合并进个人账本，方便直接看真实数据的效果。
// 这份文件只从这里提供，不会进 www/，也不会被打进 APK。
import * as esbuild from 'esbuild';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const port = Number(process.argv[2]) || 5173;
const devData = path.join(root, 'shark-import.json');

const ctx = await esbuild.context({
  entryPoints: [path.join(root, 'src/app.js')],
  bundle: true,
  target: 'chrome100',
  outfile: path.join(root, 'www/app.js'),
  define: { __DEV__: 'true' },
  write: false, // 只在内存里提供给预览，不写 www/app.js，避免开发版混进 APK
  logLevel: 'info',
});
await ctx.watch();
const { port: esPort } = await ctx.serve({ servedir: path.join(root, 'www'), host: '127.0.0.1' });

http
  .createServer((req, res) => {
    if (req.url === '/__dev/shark-import.json') {
      if (!fs.existsSync(devData)) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      fs.createReadStream(devData).pipe(res);
      return;
    }
    const proxy = http.request({ host: '127.0.0.1', port: esPort, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    proxy.on('error', () => res.writeHead(502).end());
    req.pipe(proxy);
  })
  .listen(port, () => console.log(`预览：http://localhost:${port}${fs.existsSync(devData) ? '（会自动导入 shark-import.json）' : ''}`));
