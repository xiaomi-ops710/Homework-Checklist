// 更新の内容（updates.json）を、更新履歴（CHANGELOG）から作ります。リリースのたびに実行してください：node tools/make-updates.js
// 正式版は、ベータ版の項目を外して root の updates.json に。ベータ版は beta/updates.json に（ベータ版の項目も入れます）
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
function readChangelog(file) {
  const src = fs.readFileSync(file, 'utf8');
  const i = src.indexOf('const CHANGELOG = [');
  if (i < 0) throw new Error('CHANGELOG が見つかりません: ' + file);
  const j = src.indexOf('\n];', i);
  if (j < 0) throw new Error('CHANGELOG の終わりが見つかりません: ' + file);
  // 項目は「{ v: '...'」で始まり、次の項目の始まりまで（途中で改行していても）。自分たちのファイルだけを読みます
  const block = src.slice(i, j).split('\n'), chunks = [];
  for (const l of block) { if (/^\s*\{ v: '/.test(l)) chunks.push(l); else if (chunks.length) chunks[chunks.length - 1] += '\n' + l; }
  return chunks.map(c => new Function('return (' + c.trim().replace(/,\s*$/, '') + ');')());
}
function write(out, list) {
  const top = list.slice(0, 3).map(e => ({ v: e.v, d: e.d, t: e.t, n: e.n || [], beta: !!e.beta }));
  fs.writeFileSync(out, JSON.stringify(top, null, 1) + '\n');
  console.log('wrote', path.relative(ROOT, out), top.map(e => e.v).join(', '));
}
write(path.join(ROOT, 'beta/updates.json'), readChangelog(path.join(ROOT, 'beta/index.html')));
write(path.join(ROOT, 'updates.json'), readChangelog(path.join(ROOT, 'index.html')).filter(e => !e.beta));
