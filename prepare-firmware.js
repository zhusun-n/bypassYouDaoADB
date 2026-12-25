const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = __dirname;
const original = path.join(root, 'firmware-original.img');
const modified = path.join(root, 'firmware-adb.img');
const metadata = JSON.parse(fs.readFileSync(path.join(root, 'full-package-response.json'), 'utf8'));
const originalVersion = metadata.data.version;
const segments = JSON.parse(originalVersion.segmentMd5);
const originalSize = fs.statSync(original).size;
if (originalSize !== originalVersion.fileSize) throw new Error('Original size mismatch');
function findAuthHash(filename, size) {
  const marker = Buffer.from('PASSWD=$(echo -n ${PASSWD} | sha256sum -', 'ascii');
  const blockSize = 16 * 1024 * 1024;
  const block = Buffer.alloc(blockSize + marker.length - 1);
  const matches = new Map();
  const fd = fs.openSync(filename, 'r');
  try {
    for (let start = 0; start < size; start += blockSize) {
      const length = Math.min(block.length, size - start);
      const count = fs.readSync(fd, block, 0, length, start);
      if (count !== length) throw new Error('Short firmware scan');
      const data = block.subarray(0, count);
      for (let pos = data.indexOf(marker); pos !== -1 && pos < blockSize; pos = data.indexOf(marker, pos + 1)) {
        const markerOffset = start + pos;
        const contextStart = Math.max(0, markerOffset - 512);
        const context = Buffer.alloc(Math.min(2048, size - contextStart));
        const read = fs.readSync(fd, context, 0, context.length, contextStart);
        const text = context.subarray(0, read).toString('latin1');
        if (!text.includes('/usr/bin/adb_auth.sh')) continue;
        const markerIndex = markerOffset - contextStart;
        const match = /\n#([0-9a-f]{64})  -\n/.exec(text.slice(markerIndex));
        if (!match) continue;
        const offset = markerOffset + match.index + 2;
        matches.set(offset, { offset, oldHash: match[1] });
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  if (matches.size !== 1) {
    throw new Error('Expected exactly one matching ADB auth SHA-256 field, found ' + matches.size);
  }
  return matches.values().next().value;
}

const { offset, oldHash } = findAuthHash(original, originalSize);
const password = 'Yd' + crypto.randomBytes(9).toString('hex');
const newHash = crypto.createHash('sha256').update(password, 'utf8').digest('hex');
fs.copyFileSync(original, modified);
const updateFd = fs.openSync(modified, 'r+');
const check = Buffer.alloc(64);
fs.readSync(updateFd, check, 0, check.length, offset);
if (check.toString('ascii') !== oldHash) throw new Error('Auth hash offset mismatch');
fs.writeSync(updateFd, Buffer.from(newHash, 'ascii'), 0, 64, offset);
fs.fsyncSync(updateFd);
fs.closeSync(updateFd);
if (fs.statSync(modified).size !== originalSize) throw new Error('Modified size mismatch');
const src = fs.openSync(original, 'r');
const dst = fs.openSync(modified, 'r');
const md5 = crypto.createHash('md5');
const sha256 = crypto.createHash('sha256');
const oldMd5 = crypto.createHash('md5');
const oldSha256 = crypto.createHash('sha256');
const chunkSize = 8*1024*1024;
const a = Buffer.allocUnsafe(chunkSize);
const b = Buffer.allocUnsafe(chunkSize);
let end = 0;
let changed = 0;
for (const segment of segments) {
  if (segment.startpos !== end || segment.endpos <= end || segment.endpos > originalSize) throw new Error('Invalid segment boundaries');
  const segmentHash = crypto.createHash('md5');
  const oldSegmentHash = crypto.createHash('md5');
  for (let p = segment.startpos; p < segment.endpos;) {
    const n = Math.min(chunkSize, segment.endpos-p);
    if (fs.readSync(src,a,0,n,p) !== n || fs.readSync(dst,b,0,n,p) !== n) throw new Error('Short file read');
    const before = a.subarray(0,n), after = b.subarray(0,n);
    if (!before.equals(after)) {
      for (let j=0;j<n;j++) {
        if (before[j] !== after[j]) {
          if (p+j<offset || p+j>=offset+64) throw new Error('Unexpected firmware change');
          changed++;
        }
      }
    }
    oldSegmentHash.update(before); oldMd5.update(before); oldSha256.update(before);
    segmentHash.update(after); md5.update(after); sha256.update(after);
    p+=n;
  }
  if (oldSegmentHash.digest('hex') !== segment.md5.toLowerCase()) throw new Error('Original segment checksum mismatch: '+segment.num);
  segment.md5 = segmentHash.digest('hex');
  end = segment.endpos;
}
fs.closeSync(src); fs.closeSync(dst);
if (end !== originalSize || changed === 0) throw new Error('Incomplete firmware verification');
if (oldMd5.digest('hex') !== originalVersion.md5sum.toLowerCase() || oldSha256.digest('hex') !== originalVersion.sha.toLowerCase()) throw new Error('Original whole-file checksum mismatch');
const url = 'http://192.168.137.1:14514/firmware-adb.img';
originalVersion.deltaUrl = url;
originalVersion.bakUrl = url;
originalVersion.segmentMd5 = JSON.stringify(segments);
originalVersion.md5sum = md5.digest('hex');
originalVersion.sha = sha256.digest('hex');
fs.writeFileSync(path.join(root,'adb-password.txt'), password+'\n', {encoding:'utf8'});
fs.writeFileSync(path.join(root,'modified-ota-response.json'), JSON.stringify(metadata,null,2));
console.log(JSON.stringify({size:originalSize, authOffset:offset, changedBytes:changed, originalIntegrityVerified:true, segmentsVerified:segments.length, newMD5:originalVersion.md5sum, newSHA256:originalVersion.sha},null,2));
