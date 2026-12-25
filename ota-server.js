#!/usr/bin/env node
'use strict';
/*
 * Local OTA server for the modified Youdao dictionary-pen firmware.
 *   :80    -> fake OTA checkVersion API
 *   :14514 -> firmware download with RFC 7233 single-range support
 * Built-in modules only. Run: node ota-server.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = __dirname;
const API_PORT = Number(process.env.OTA_API_PORT || 80);
const FW_PORT = Number(process.env.OTA_FW_PORT || 14514);
const FW_FILE = path.resolve(ROOT, process.env.OTA_FW_FILE || 'firmware-adb.img');
const META_FILE = path.resolve(ROOT, process.env.OTA_META_FILE || 'modified-ota-response.json');
const OTA_PATH_FILE = path.join(ROOT, 'ota-path.txt');
const OTA_PATH = (process.env.OTA_PATH || (
  fs.existsSync(OTA_PATH_FILE) ? fs.readFileSync(OTA_PATH_FILE, 'utf8') : ''
)).trim();
if (!OTA_PATH.startsWith('/') || OTA_PATH.includes('?') || OTA_PATH.includes('#')) {
  throw new Error('Set OTA_PATH or put the captured OTA request pathname in ota-path.txt');
}
const LOG_DIR = path.join(ROOT, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, 'ota-server.log');
const FW_LOG = path.join(LOG_DIR, 'firmware-requests.jsonl');
const CAPTURE_DIR = path.join(LOG_DIR, 'captured');
fs.mkdirSync(CAPTURE_DIR, { recursive: true });

function log(...parts) {
  const line = '[' + new Date().toISOString() + '] ' + parts.join(' ');
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch (_) {}
  console.log(line);
}
function jlog(file, obj) {
  try { fs.appendFileSync(file, JSON.stringify(obj) + '\n'); } catch (_) {}
}
function safeStamp() { return new Date().toISOString().replace(/[:.]/g, '-'); }

// ---------- Validate the embedded OTA metadata before exposing it ----------
const meta = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
const version = meta && meta.data && meta.data.version;
if (!version) throw new Error('OTA metadata missing data.version');
const segments = JSON.parse(version.segmentMd5);
const fwSize = fs.statSync(FW_FILE).size;
if (fwSize !== version.fileSize) throw new Error('Firmware size ' + fwSize + ' != metadata fileSize ' + version.fileSize);
if (segments[0].startpos !== 0 || segments[segments.length - 1].endpos !== fwSize) throw new Error('Segment map does not cover firmware');
for (const s of segments) {
  if (!/^[a-fA-F0-9]{32}$/.test(s.md5)) throw new Error('Bad segment md5');
  if (!(s.endpos > s.startpos && s.startpos >= 0 && s.endpos <= fwSize)) throw new Error('Bad segment bounds');
}
if (!/^[a-fA-F0-9]{32}$/.test(version.md5sum) || !/^[a-fA-F0-9]{64}$/.test(version.sha)) throw new Error('Bad whole-file checksum');
const expectedUrl = 'http://' + (process.env.OTA_HOST || '192.168.137.1') + ':' + FW_PORT + '/firmware-adb.img';
// The JSON is returned verbatim; URL consistency is checked here so a stale config is visible in the log.
if (version.deltaUrl !== expectedUrl || version.bakUrl !== expectedUrl) log('WARN metadata URLs:', version.deltaUrl, version.bakUrl, 'expected', expectedUrl);
const responseBody = Buffer.from(JSON.stringify(meta), 'utf8');

// ---------- OTA API server (port 80) ----------
function collect(req, limit, cb) {
  const chunks = []; let size = 0; let done = false;
  req.on('data', c => { size += c.length; if (size <= limit) chunks.push(c); });
  req.on('end', () => { if (!done) { done = true; cb(null, Buffer.concat(chunks)); } });
  req.on('error', e => { if (!done) { done = true; cb(e); } });
}
const apiServer = http.createServer((req, res) => {
  const remote = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  let pathname = req.url || '/';
  try { pathname = new URL(req.url, 'http://placeholder').pathname; } catch (_) {}
  collect(req, 1024 * 1024, (err, body) => {
    const stamp = safeStamp();
    const entry = { time: new Date().toISOString(), remote, method: req.method, url: req.url, headers: req.headers, bodyBytes: body ? body.length : 0 };
    if (body && body.length) {
      try { entry.body = JSON.parse(body.toString('utf8')); } catch (_) { entry.bodyText = body.toString('utf8'); }
      try { fs.writeFileSync(path.join(CAPTURE_DIR, 'api-' + stamp + '.json'), JSON.stringify(entry, null, 2)); } catch (_) {}
    }
    jlog(path.join(LOG_DIR, 'api-requests.jsonl'), entry);
    log('API', req.method, req.url, 'from', remote, 'bytes', body ? body.length : 0, err ? 'ERR ' + err.message : '');
    if (err) { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('bad request'); }
    if (req.method === 'POST' && pathname === OTA_PATH) {
      res.writeHead(200, {
        'Server': 'nginx/1.20.1',
        'Content-Type': 'application/json;charset=UTF-8',
        'Date': new Date().toUTCString(),
        'Transfer-Encoding': 'chunked',
        'Connection': 'close'
      });
      // Split into two chunks like a normal upstream/proxy response would.
      res.write(responseBody.subarray(0, Math.min(256, responseBody.length)));
      res.end(responseBody.subarray(Math.min(256, responseBody.length)));
      log('API -> 200 OTA metadata', version.versionName, 'size', fwSize, 'md5', version.md5sum);
    } else if (req.method === 'POST' && pathname.startsWith('/register/')) {
      // The pen registers itself again after the first boot into the new firmware.
      // Keep this local stub compatible with the original YDPen.js reference server.
      const reply = Buffer.from(JSON.stringify({ status: 1000, msg: 'success', data: { deviceSecret: 'local-ota-dummy', sha256: 'local-ota-dummy', deviceId: 'local-ota-dummy' } }));
      res.writeHead(200, {
        'Server': 'nginx/1.20.1',
        'Content-Type': 'application/json;charset=UTF-8',
        'Date': new Date().toUTCString(),
        'Transfer-Encoding': 'chunked',
        'Connection': 'close'
      });
      res.write(reply.subarray(0, 32));
      res.end(reply.subarray(32));
      log('API -> 200 local register response for', pathname);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain;charset=UTF-8', 'Connection': 'close' });
      res.end('Not Found');
      log('API -> 404');
    }
  });
});
apiServer.requestTimeout = 0;
apiServer.headersTimeout = 60000;
apiServer.keepAliveTimeout = 65000;
apiServer.timeout = 0;
apiServer.on('clientError', (e, socket) => { log('API clientError', e.code || e.message); try { socket.destroy(); } catch (_) {} });
apiServer.on('error', e => { log('API FATAL', e.code || e.message); process.exitCode = 1; });

// ---------- Firmware file server (port 14514) ----------
function parseRange(header, total) {
  if (!header) return null;
  if (!/^bytes=/i.test(header.trim())) return { invalid: true };
  const spec = header.trim().slice(6).trim();
  // Only one range is needed by OTA clients; multi-range is answered with 200 (allowed by RFC 7233).
  if (spec.includes(',')) return { ignore: true };
  const m = /^(\d*)-(\d*)$/.exec(spec);
  if (!m || (m[1] === '' && m[2] === '')) return { invalid: true };
  let start, end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, total - suffix); end = total - 1;
  } else {
    start = Number(m[1]); end = m[2] === '' ? total - 1 : Number(m[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || end < start) return { invalid: true };
    if (end >= total) end = total - 1;
  }
  return { start, end };
}
const fwServer = http.createServer((req, res) => {
  const remote = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  let pathname = '/'; try { pathname = new URL(req.url, 'http://placeholder').pathname; } catch (_) {}
  const started = Date.now();
  const rec = { time: new Date().toISOString(), remote, method: req.method, url: req.url, range: req.headers.range || null, userAgent: req.headers['user-agent'] || null, status: 0, bytes: 0 };
  const finish = () => { rec.ms = Date.now() - started; jlog(FW_LOG, rec); };
  if (pathname !== '/firmware-adb.img' || !['GET', 'HEAD'].includes(req.method)) {
    rec.status = 404; finish(); log('FW', req.method, req.url, 'from', remote, '-> 404');
    res.writeHead(404, { 'Content-Type': 'text/plain', 'Connection': 'close' }); return res.end('File Not Found');
  }
  const stat = fs.statSync(FW_FILE);
  const total = stat.size;
  const range = parseRange(req.headers.range, total);
  if (range && range.invalid) {
    rec.status = 416; finish(); log('FW', req.method, 'range', req.headers.range, '-> 416');
    res.writeHead(416, { 'Content-Range': 'bytes */' + total, 'Accept-Ranges': 'bytes', 'Content-Length': '0' }); return res.end();
  }
  let start = 0, end = total - 1, status = 200;
  if (range && range.start !== undefined) { start = range.start; end = range.end; status = 206; }
  const length = end - start + 1;
  rec.status = status; rec.start = start; rec.end = end; rec.length = length;
  const headers = {
    'Server': 'nginx/1.20.1',
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="firmware-adb.img"',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(length),
    'Last-Modified': stat.mtime.toUTCString(),
    'ETag': '"' + version.md5sum + '"',
    'Cache-Control': 'no-store',
    'Connection': 'close'
  };
  if (status === 206) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + total;
  res.writeHead(status, headers);
  log('FW', req.method, 'from', remote, 'range', req.headers.range || '(none)', '->', status, start + '-' + end + '/' + total);
  if (req.method === 'HEAD') { rec.bytes = 0; finish(); return res.end(); }
  const stream = fs.createReadStream(FW_FILE, { start, end, highWaterMark: 1024 * 1024 });
  let sent = 0;
  stream.on('data', chunk => { sent += chunk.length; });
  stream.on('error', e => { rec.error = e.message; log('FW stream error', e.message); try { res.destroy(); } catch (_) {} });
  res.on('finish', () => { rec.bytes = sent; finish(); log('FW done', remote, 'sent', sent, 'bytes in', rec.ms + 'ms'); });
  res.on('close', () => { if (!rec.ms) { rec.bytes = sent; rec.aborted = true; finish(); log('FW closed early', remote, 'sent', sent, 'of', length); } });
  req.on('aborted', () => { try { stream.destroy(); } catch (_) {} });
  res.on('error', () => { try { stream.destroy(); } catch (_) {} });
  stream.pipe(res);
});
fwServer.requestTimeout = 0;
fwServer.headersTimeout = 60000;
fwServer.keepAliveTimeout = 65000;
fwServer.timeout = 0;
fwServer.on('clientError', (e, socket) => { log('FW clientError', e.code || e.message); try { socket.destroy(); } catch (_) {} });
fwServer.on('error', e => { log('FW FATAL', e.code || e.message); process.exitCode = 1; });

// ---------- Start both listeners ----------
process.on('uncaughtException', e => { log('uncaughtException', e && e.stack || e); });
let ready = 0;
apiServer.listen(API_PORT, '0.0.0.0', () => {
  log('OTA API listening on 0.0.0.0:' + API_PORT + ' path=' + OTA_PATH + ' pid=' + process.pid);
  if (++ready === 2) onReady();
});
fwServer.listen(FW_PORT, '0.0.0.0', () => {
  log('Firmware server listening on 0.0.0.0:' + FW_PORT + ' file=' + FW_FILE + ' size=' + fwSize);
  if (++ready === 2) onReady();
});
function onReady() {
  fs.writeFileSync(path.join(LOG_DIR, 'ota-server.pid'), String(process.pid));
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) for (const a of nets[name] || []) if (a.family === 'IPv4' && !a.internal) log('Interface', name, a.address);
  log('READY pid=' + process.pid + ' api=' + API_PORT + ' fw=' + FW_PORT + ' expected firmware URL=' + expectedUrl);
}
function shutdown(sig) { log('Stopping', sig); try { apiServer.close(); fwServer.close(); } catch (_) {} setTimeout(() => process.exit(0), 200).unref(); }
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
