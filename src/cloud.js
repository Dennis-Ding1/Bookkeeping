/* ------------------------------------------------------------------ *
 * 云端备份：加密后存进 GitHub 私有仓库
 *
 * 加密：备份密码 → PBKDF2-SHA256（31 万次）→ 256 位密钥 → AES-GCM。
 *   密码本身不存；手机上只存算出来的密钥（在系统加密存储里），所以平时不用再输密码。
 *   换手机时输同一个密码，用云端文件里的 salt 重新算出同一把密钥。
 * 文件：仓库根目录的 backup.json.enc，内容是
 *   { v: 1, kdf: "PBKDF2-SHA256", iter, salt, iv, z, data }（z = 1 表示先 gzip 再加密）
 * 每次备份是仓库里的一次提交，所以历史版本都在。
 * ------------------------------------------------------------------ */

const API = 'https://api.github.com';
export const CLOUD_FILE = 'backup.json.enc';
const ITER = 310000;

/* ---------- base64 ---------- */

export function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(str) {
  const s = atob(str.replace(/\s/g, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

/* ---------- 压缩（旧 WebView 没有 CompressionStream 就不压缩） ---------- */

const canZip = typeof CompressionStream !== 'undefined';
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

/* ---------- 加密 ---------- */

export function newSalt() {
  return toB64(crypto.getRandomValues(new Uint8Array(16)));
}

/** 备份密码 + salt → 密钥（base64） */
export async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(salt), iterations: ITER }, base, 256);
  return toB64(new Uint8Array(bits));
}

const aesKey = (keyB64) => crypto.subtle.importKey('raw', fromB64(keyB64), 'AES-GCM', false, ['encrypt', 'decrypt']);

export async function encrypt(text, keyB64, salt) {
  let bytes = utf8.encode(text);
  const z = canZip ? 1 : 0;
  if (z) bytes = await pipe(bytes, new CompressionStream('gzip'));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(keyB64), bytes));
  return JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter: ITER, salt, iv: toB64(iv), z, data: toB64(data) });
}

/** 读出文件里的 salt（换手机时用它和密码算密钥） */
export function fileSalt(fileText) {
  return JSON.parse(fileText).salt;
}

/** 解密；密钥不对抛出 { code: 'bad-key' } */
export async function decrypt(fileText, keyB64) {
  const f = JSON.parse(fileText);
  let bytes;
  try {
    bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(f.iv) }, await aesKey(keyB64), fromB64(f.data)));
  } catch {
    throw Object.assign(new Error('密码和云端的备份对不上'), { code: 'bad-key' });
  }
  if (f.z) {
    if (typeof DecompressionStream === 'undefined') throw new Error('这台手机的系统组件太旧，解不开压缩的备份');
    bytes = await pipe(bytes, new DecompressionStream('gzip'));
  }
  return fromUtf8.decode(bytes);
}

export async function sha256(text) {
  return toB64(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(text))));
}

/* ---------- GitHub ---------- */

function errorText(status) {
  if (status === 401) return 'token 无效或已过期';
  if (status === 403) return 'token 没有这个仓库的读写权限';
  if (status === 404) return '找不到仓库，或 token 没有这个仓库的权限';
  return `GitHub 返回 ${status}`;
}

async function gh(token, method, path, body) {
  let r;
  try {
    r = await fetch(API + path, {
      method,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error('网络连不上 GitHub'), { code: 'network' });
  }
  if (!r.ok) throw Object.assign(new Error(errorText(r.status)), { status: r.status });
  return r.json();
}

const contentsPath = (repo) => `/repos/${repo}/contents/${CLOUD_FILE}`;

/** 仓库信息：用来确认 token 能用、仓库是私有的 */
export function getRepo(token, repo) {
  return gh(token, 'GET', `/repos/${repo}`);
}

/** 读云端备份：没有返回 null，有返回 { sha, text } */
export async function readBackup(token, repo) {
  try {
    const f = await gh(token, 'GET', contentsPath(repo));
    return { sha: f.sha, text: fromUtf8.decode(fromB64(f.content || '')) };
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/** 写云端备份（sha 是覆盖的那个版本；对不上会报 409/422，调用方重新读一次再写） */
export async function writeBackup(token, repo, text, sha, message) {
  const res = await gh(token, 'PUT', contentsPath(repo), { message, content: toB64(utf8.encode(text)), ...(sha ? { sha } : {}) });
  return res.content.sha;
}
