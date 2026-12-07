// 通过 Tabbit 浏览器的 tabbit-cli 运行 Playwright 脚本（借用浏览器里已登录的 Cookie 和人机验证状态）
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const CLI = path.join(process.env.LOCALAPPDATA || '', 'Tabbit', 'LocalAgent', 'bin', 'tabbit-cli.exe');

function available() {
  return fs.existsSync(CLI);
}

function run(args, input) {
  return new Promise((resolve) => {
    const p = spawn(CLI, args, { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (err += d));
    p.on('close', code => resolve({ code, out, err }));
    p.on('error', e => resolve({ code: -1, out: '', err: String(e) }));
    p.stdin.end(input || '');
  });
}

function parse(r) {
  try {
    return JSON.parse(r.out);
  } catch {
    throw new Error('Tabbit 返回内容无法解析：' + (r.out || r.err).slice(0, 300));
  }
}

async function readResource(task, id) {
  let data = '', off = 0;
  for (;;) {
    const p = parse(await run(['resource', '--task', task, '--resource', id, '--offset', String(off), '--max-bytes', '65536']));
    data += p.data || '';
    if (p.eof) break;
    off = p.nextOffset;
  }
  return JSON.parse(data);
}

// 在指定任务的页面里执行一段程序；arg 以全局常量 ARG 注入
async function exec(task, code, arg, timeoutMs = 170000) {
  const id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const src = `const ARG = ${JSON.stringify(arg ?? null)};\n${code}`;
  let j = parse(await run(['nodejs', '--task', task, '--request-id', id, '--timeout-ms', String(timeoutMs)], src));
  while (j.status === 'queued' || j.status === 'running') {
    j = parse(await run(['receipt', '--task', task, '--request-id', id, '--wait-ms', '60000']));
  }
  if (j.ok === false) throw new Error(j.error?.message || 'Tabbit 调用失败');
  if (j.status !== 'succeeded') throw new Error(String(j.result?.error || JSON.stringify(j)).slice(0, 400));
  const res = j.result;
  if (res.resourceId) return readResource(task, res.resourceId);
  if (res.type === 'resource') return readResource(task, res.resourceId);
  return res.value !== undefined ? res.value : res;
}

// 结束任务并关闭本工具打开的标签页（工具只操作自己新建的页面，不碰用户已有标签）
async function finish(task) {
  await run(['finish', '--task', task, '--discard']);
}

module.exports = { available, exec, finish, CLI };
