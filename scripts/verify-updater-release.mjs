// 在发布草稿上复核真实附件。Tauri CLI 对公私钥不匹配只会给出警告。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const { GITHUB_REF_NAME: tag, GITHUB_REPOSITORY: repo } = process.env;
const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const read = (name) => readFileSync(name, 'utf8').trim();
const notes = read(process.argv[3]);
const { version } = config;
const platforms = {};
process.chdir(process.argv[2]);
const files = readdirSync('.');
assert.equal('v' + version, tag, '更新版本号与发布标签不一致');
assert.ok(files.some((name) => name.endsWith('.dmg')), '缺少 DMG 安装包');
writeFileSync('updater.pub', Buffer.from(config.plugins.updater.pubkey.trim(), 'base64'));

for (const [target, formats] of Object.entries({
  'darwin-aarch64': { app: '.app.tar.gz' },
  'linux-x86_64': { appimage: '.AppImage', deb: '.deb', rpm: '.rpm' },
  'windows-x86_64': { nsis: '-setup.exe', msi: '.msi' },
})) {
  for (const [format, suffix] of Object.entries(formats)) {
    const id = target + '-' + format;
    const matches = files.filter(name => name.endsWith(suffix));
    assert.equal(matches.length, 1, '更新包缺失或不唯一 ' + id);
    const [file] = matches;
    assert.match(file, /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/);
    const url = `https://github.com/${repo}/releases/download/${tag}/${file}`;
    const signature = read(file + '.sig');
    writeFileSync('updater.minisig', Buffer.from(signature, 'base64'));
    const comment = execFileSync('minisign', [
      '-V', '-Q', '-m', file, '-p', 'updater.pub', '-x', 'updater.minisig',
    ], { encoding: 'utf8' }).trim();
    assert.ok(comment.endsWith('\tversion:' + version), '验签版本不符 ' + id);
    platforms[id] = { url, signature };
    // 无安装包类型信息的客户端使用每个平台的第一种格式。
    platforms[target] ??= platforms[id];
    console.log('已验证', id, file);
  }
}
writeFileSync('latest.json', JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2));
