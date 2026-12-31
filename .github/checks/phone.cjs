'use strict';
// Check the generated public files without executing, unlocking or logging their contents.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const {throws} = require('node:assert/strict');
const root = process.cwd();

function check(test, why) {
  if (!test) throw new Error(why);
}
const allowedFiles = new Set([
  '.githooks/pre-commit', '.gitignore', '.nojekyll', 'CNAME', 'CLAUDE.md', 'README.md', 'LICENSE', 'LICENSE.md',
  '.github/checks/phone.cjs', '.github/workflows/quality.yml',
  'index.html', 'desk/index.html', 'review/index.html', 'manifest.webmanifest', 'review/manifest.webmanifest',
  'sw.js', 'landing-logo.png', 'landing-top.jpg', 'landing.jpg', 'logo.jpg'
]);
function allowed(name) {
  const icon=/^(?:review\/)?icon-(?:180|192|512)\.png$/.test(name);
  const graphic=/^graphics\/\d{4}-\d{2}-\d{2}-[\w.-]+\/[\w. ()-]+\.(?:png|gif|jpe?g|webp|avif)$/i.test(name);
  check(!/[\r\n]/.test(name) && !/dry[-_ ]?run/i.test(name) && (allowedFiles.has(name)||icon||graphic),
    'Unexpected public path. Review the publication list before staging new files.');
}
function validateEntry(name,mode,type,size) {
  allowed(name);
  check(/^100(?:644|755)$/.test(mode) && type==='blob' && Number.isSafeInteger(size) && size>0,
    'Invalid or empty staged file, link or unmerged entry.');
  check(name==='index.html' || size<=1048576, 'Staged file exceeds 1 MiB. Only the main index is exempt.');
}
function staged() {
  const opts={encoding:'utf8',maxBuffer:8*1024*1024};
  const files=execFileSync('git',['ls-files','--stage','-z'],opts).split('\0').filter(Boolean).map(record=>{
    const m=/^(\d+) ([0-9a-f]+) 0\t([\s\S]+)$/.exec(record);
    check(m,'Unmerged index or invalid staged entry.');
    return {mode:m[1],hash:m[2],name:m[3]};
  });
  check(files.length>0,'An empty index cannot be published.');
  const sizes=execFileSync('git',['cat-file','--batch-check=%(objecttype) %(objectsize)'],
    {...opts,input:files.map(f=>f.hash+'\n').join('')}).trimEnd().split(/\r?\n/);
  check(sizes.length===files.length,'Missing staged file size.');
  files.forEach((file,i)=>{
    const [type,bytes]=sizes[i].split(' ');
    validateEntry(file.name,file.mode,type,Number(bytes));
  });
  for(const required of ['index.html','desk/index.html','review/index.html','sw.js',
                         '.githooks/pre-commit','.github/checks/phone.cjs','.github/workflows/quality.yml']){
    check(files.some(f=>f.name===required),'Missing phone page, worker or publication guard.');
  }
  return files.length;
}

function file(name) {
  const p = path.resolve(root, name);
  check(p.startsWith(root + path.sep) && fs.existsSync(p) && fs.realpathSync(p) === p &&
    fs.statSync(p).isFile() && fs.statSync(p).size > 0, 'Missing asset, symlink or empty file.');
  return p;
}
function read(name) { return fs.readFileSync(file(name), 'utf8'); }
function syntax(code, page) {
  try { new vm.Script(code); } catch { throw new Error(page+' contains invalid JavaScript.'); }
}
function envelope(html, field) {
  const declaration = new RegExp('\\b(?:const|var|let)\\s+'+field+'\\s*=\\s*["\\x27]([A-Za-z0-9+/]+={0,2})["\\x27]\\s*;', 'g');
  const payloads = Array.from(html.matchAll(declaration));
  check(payloads.length === 1 && payloads[0][1].length >= 48 && payloads[0][1].length % 4 === 0,
    'Missing or invalid locked payload '+field+'.');
}
function page(name) {
  const html = read(name);
  check(/<input\b[^>]*type=["']password["']/i.test(html) && html.includes('subtle.decrypt(') &&
    /<\/html>\s*$/i.test(html), name+' needs a complete, passphrase-protected shell.');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)];
  check(scripts.length && scripts.length === (html.match(/<script\b/gi)||[]).length, name+' has a missing script boundary.');
  for (const match of scripts) syntax(match[1], name);
  if (name === 'index.html') {
    for (const field of ['BLOB','LIBBLOB','PHOTOBLOB']) envelope(html, field);
    check(/serviceWorker\.register\(["'](?:\.\/)?sw\.js["']/.test(html), 'Offline worker registration missing.');
  } else {
    envelope(html, '__BLOB__');
    check(/\bvar\s+__CC__\s*=\s*null\s*;/.test(html) && !/\b__CC__\s*=\s*[{[]/.test(html),
      'Command Center data must not be embedded as a plain object.');
  }
}
function manifest(dir) {
  const m = JSON.parse(read(dir+'manifest.webmanifest'));
  check(m.display === 'standalone' && ['.','./'].includes(m.start_url) && ['.','./'].includes(m.scope),
    'Unexpected application start or scope.');
  for (const size of [192,512]) {
    const icon = m.icons.find(i=>i.sizes===size+'x'+size && i.type==='image/png');
    check(icon && /^[\w.-]+\.png$/.test(icon.src),'Missing install icon.');
    file(dir+icon.src);
  }
}
// This fixture runs wholly inside a disposable context. Pass no host objects,
// file access, network functions or credentials into the generated worker.
function mockBrowser(mode) {
  const origin='https://example.invalid', scope=origin+'/packet/';
  const previous='packet-20000201000000', oldest='packet-20000101000000';
  const unrelated='packet-other', all=new Map(), events=Object.create(null);
  const reply=(body, ok=true)=>({body,ok,redirected:false,clone:()=>reply(body,ok)});
  const item=(path,value)=>[scope+path,reply(value)];
  let status='online', full=mode==='quota', claimed=false, waiting=false;
  if(mode!=='legacy'){
    all.set(previous,new Map([item('desk/','prior desk'),item('review/','prior review'),
      item('desk/?preview=1','ignore'),item('','expired')]));
    all.set(oldest,new Map([item('desk/','old')]));
  }
  all.set(unrelated,new Map([item('','unrelated')]));
  function expect(value){ if(!value)throw Error('offline check'); }
  // Only absolute example URLs and simple relative paths occur in this fixture.
  globalThis.URL=class {
    constructor(value,base){
      const url=value.startsWith('https://')?value:base+value.replace(/^\.\//,'');
      const [,site,path,query]=/^([^?]+?:\/\/[^/]+)(\/[^?]*)(?:\?(.*))?$/.exec(url);
      this.origin=site;
      this.pathname=path;
      this.params=query?query.split('&'):[];
      this.searchParams={delete:key=>{this.params=this.params.filter(p=>p.split('=')[0]!==key);}};
    }
    get href(){return this.origin+this.pathname+(this.params.length?'?'+this.params.join('&'):'');}
  };
  globalThis.self={location:{origin},registration:{scope},
    addEventListener(name,fn){events[name]=fn;},
    skipWaiting(){waiting=true;},clients:{claim(){claimed=true;}}};
  globalThis.caches={
    keys:async()=>Array.from(all.keys()),delete:async k=>all.delete(k),
    match:async(k,o)=>all.get(o.cacheName)?.get(k)?.clone(),
    open:async name=>{
      if(!all.has(name))all.set(name,new Map());
      const values=all.get(name);
      return {
        addAll:async keys=>{for(const k of keys)values.set(new URL(k,scope).href,reply('shell'));},
        match:async k=>values.get(k)?.clone(),
        put:async(k,res)=>{if(full)throw Error('quota');values.set(k,res);}
      };
    }
  };
  globalThis.fetch=async req=>{
    if(status==='offline')throw Error('offline');
    return reply(status+' '+req.url,status!=='503');
  };
  async function lifecycle(name){
    let task;
    events[name]({waitUntil(p){task=p;}});
    expect(task);
    await task;
  }
  function send(path,method='GET'){
    let promise;
    const url=path.startsWith('https://')?path:scope+path;
    events.fetch({request:{url,method},respondWith(p){promise=p;}});
    return promise;
  }
  async function miss(path){
    try{await send(path);}catch(e){return e.message==='offline';}
    return false;
  }
  return async function exercise(){
    await lifecycle('install');
    await lifecycle('activate');
    expect(waiting && claimed && all.has(unrelated));
    expect(send('','POST')===undefined);
    expect(send('https://elsewhere.invalid/')===undefined);
    status='offline';
    expect((await send('index.html?r=1')).body==='shell');
    if(mode!=='legacy'){
      expect((await send('desk/index.html?r=4')).body==='prior desk');
      expect((await send('review/')).body==='prior review');
      expect(full ? all.has(previous) : !all.has(previous) && !all.has(oldest));
    }
    expect(await miss('desk/?preview=1'));
    expect(await miss('unvisited/'));
    full=false;
    status='fresh';
    for(const path of ['','desk/','review/']){
      const address=path+'index.html?r=97';
      const expected='fresh '+scope+address;
      expect((await send(address)).body===expected);
    }
    for(const state of ['503','offline']){
      status=state;
      for(const path of ['','desk/','review/']){
        expect((await send(path+'?r=21')).body==='fresh '+scope+path+'index.html?r=97');
      }
    }
    status='later';full=true;
    expect((await send('desk/')).body==='later '+scope+'desk/');
    status='offline';
    expect((await send('desk/')).body==='fresh '+scope+'desk/index.html?r=97');
  };
}

async function offlineWorker(worker,list) {
  const normalized=worker.replace(/\r\n/g,'\n');
  const hash=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(normalized));
  // Only the exact worker awaiting its next scheduled build gets the old shell allowance.
  const legacy=Buffer.from(hash).toString('hex')==='56e0ae526294d2bd63e5cc9a8f530418824883da3838731c67a2dff0e87e908b';
  if(!legacy)check(!list.includes('index.html') && new Set(list).size===list.length,
    'Avoid caching the same root twice.');
  for(const mode of legacy?['legacy']:['upgrade','quota']){
    const context=vm.createContext(Object.create(null),{
      codeGeneration:{strings:false,wasm:false},microtaskMode:'afterEvaluate'
    });
    const run=code=>new vm.Script(code).runInContext(context,{timeout:2000});
    let passed=false;
    try {
      run('const exerciseWorker=('+mockBrowser.toString()+')('+JSON.stringify(mode)+'); let workerPassed=false;');
      run(worker);
      run('exerciseWorker().then(()=>{workerPassed=true;},()=>{});');
      passed=run('workerPassed===true');
    } catch { /* Never log generated source or a worker error object. */ }
    check(passed,'Offline worker test failed during '+mode+'. Check fetch, activation and route isolation.');
  }
  console.log(legacy?'Verified the prior scheduled worker and its offline routes.':
    'Verified offline routes, worker rollover and cache quota recovery.');
}

async function main() {
  // Negative controls use made-up input. Never print source code or private payloads.
  throws(()=>allowed('dry-run/records.csv'));
  throws(()=>allowed('backup.zip'));
  throws(()=>allowed('keys/.env'));
  throws(()=>syntax('let a = ;','fixture'));
  throws(()=>envelope('const BLOB = "{}";','BLOB'));
  throws(()=>allowed('dry-run/preview.png'));
  throws(()=>allowed('stash/picture.png'));
  throws(()=>allowed('graphics/2026-12-29-my-set/dryrun 1.jpg'));
  throws(()=>validateEntry('desk/index.html','100644','blob',1048577));
  throws(()=>validateEntry('landing.jpg','120000','blob',10));
  validateEntry('index.html','100644','blob',1048577);
  validateEntry('graphics/2026-12-29-my-set/Photo 1.jpg','100644','blob',1048576);
  const count=staged();
  if(process.argv.includes('--staged')){
    console.log('Checked '+count+' staged paths and sizes.');
    return;
  }

  for (const name of ['index.html','desk/index.html','review/index.html']) page(name);
  manifest('');
  manifest('review/');
  const worker=read('sw.js');
  syntax(worker,'sw.js');
  for (const event of ['install','activate','fetch']) {
    check(new RegExp('addEventListener\\(["\\x27]'+event+'["\\x27]').test(worker),'Offline worker event missing.');
  }
  const assets=worker.match(/\bconst\s+SHELL\s*=\s*(\[[^\]]*\])\s*;/);
  check(assets,'Offline shell asset list missing.');
  const list=JSON.parse(assets[1]);
  check(list.includes('./') && list.includes('manifest.webmanifest') &&
        (list.includes('index.html') || worker.includes('activatePacket(')),'Core offline assets missing.');
  for (const asset of list) file(asset==='./'?'index.html':asset);
  await offlineWorker(worker,list);
  console.log('Phone, desk and review shells, offline assets, install icons and publication list passed.');
}
main().catch(err=>{
  console.error(err instanceof SyntaxError ? 'Invalid generated metadata.' : err.message.slice(0,155));
  process.exitCode = 1;
});
