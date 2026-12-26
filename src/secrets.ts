// 防止把密码、密钥一类的内容交给 Codex。只挡明显的情况，不是完整的泄密扫描。
import path from "node:path";

const SECRET_NAMES = [
  /^\.env(\..+)?$/i,
  /^[._](npmrc|netrc|pgpass|pypirc)$/i,
  /^(auth|tokens?)\.json$/i,
  /^\.?(credentials|secrets?)(\.(json|ya?ml|toml))?$/i, // 包括 Claude 自己的登录文件 .credentials.json
  /^\.claude\.json$/i, // Claude 的账号信息
  /^(oauth_creds|google_accounts|remote_auth)\.json$/i, // Google 登录
  /^state\.vscdb/i, // Antigravity 的登录信息和内部状态
  /^id_(rsa|dsa|ecdsa|ed25519)$/i,
  /\.(pem|pfx|p12|p8|ppk|key|kdbx)$/i,
];
/** 专门放登录信息的文件夹，里面的东西都不能交出去。 */
export const SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".kube"];
const HARMLESS_NAMES = /^\.env\.(example|sample|template)$/i;

const SECRET_TEXT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(gh[pousr]|github_pat)_\w{30,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[\w-]{30,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/, // JWT 登录令牌
  /\b[a-z][a-z0-9+]*:\/\/[^\s:@/]+:[^\s:@/]+@/i, // 带密码的连接地址
];

export function isSecretFile(file: string): boolean {
  const name = path.basename(file);
  return isInSecretDir(file) || (!HARMLESS_NAMES.test(name) && SECRET_NAMES.some((re) => re.test(name)));
}

export function isInSecretDir(file: string): boolean {
  return file.toLowerCase().split(/[\\/]/).some((part) => SECRET_DIRS.includes(part));
}

/** 把看起来像密钥的内容盖住，用在进度、报错和 Codex 的回答里。 */
export function redact(text: string): string {
  return SECRET_TEXT.reduce((result, re) => result.replace(new RegExp(re.source, `${re.flags}g`), "[已隐藏]"), text);
}

export function containsSecret(text: string): boolean {
  return SECRET_TEXT.some((re) => re.test(text));
}
