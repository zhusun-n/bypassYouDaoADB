const fs = require('fs');
const filename=process.argv[2];
const size=fs.statSync(filename).size;
const keys=['adbd_auth.sh','adb_auth.sh','/tmp/.adb_auth_verified'];
const fd=fs.openSync(filename,'r');
const block=16*1024*1024; const overlap=4096;
for(let start=0;start<size;start+=block){
  const buf=Buffer.allocUnsafe(Math.min(block+overlap,size-start));
  const n=fs.readSync(fd,buf,0,buf.length,start);
  const data=buf.subarray(0,n);
  for(const key of keys){
    let pos=-1;
    while((pos=data.indexOf(key,pos+1))!==-1 && pos<block){
      const from=Math.max(0,start+pos-240), to=Math.min(size,start+pos+650);
      const context=Buffer.alloc(to-from); fs.readSync(fd,context,0,context.length,from);
      const printable=context.toString('latin1').replace(/[^\x09\x0a\x0d\x20-\x7e]/g,'.');
      console.log(JSON.stringify({key,offset:start+pos,context:printable}));
    }
  }
}
fs.closeSync(fd);
