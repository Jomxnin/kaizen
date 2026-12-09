const $=id=>{
  const el=document.getElementById(id);
  if(el)return el;
  const noop=()=>{};
  return new Proxy(function(){},{
    get(_t,p){
      if(p==="style")return{};
      if(p==="classList")return{add:noop,remove:noop,toggle:noop,contains:()=>false};
      if(p==="dataset")return{};
      if(p==="value"||p==="textContent"||p==="innerHTML"||p==="hidden"||p==="disabled"||p==="checked")return"";
      return noop;
    },
    set(){return true;},
    apply(){return undefined;}
  });
};

/* PDF.js — worker อาจพังบน file:// จึงมีโหมดไม่มี worker สำรอง */
const PDFJS_VER="3.11.174";
const PDFJS_WORKER_SRC="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/"+PDFJS_VER+"/pdf.worker.min.js";
function setupPdfWorker(){
  if(!window.pdfjsLib)return false;
  try{
    pdfjsLib.GlobalWorkerOptions.workerSrc=PDFJS_WORKER_SRC;
    return true;
  }catch(e){return false}
}
setupPdfWorker();
async function ensurePdfJs(){
  if(window.pdfjsLib){setupPdfWorker();return pdfjsLib}
  for(let i=0;i<50;i++){
    await new Promise(r=>setTimeout(r,40));
    if(window.pdfjsLib){setupPdfWorker();return pdfjsLib}
  }
  await new Promise((ok,no)=>{
    const s=document.createElement("script");
    s.src="https://cdn.jsdelivr.net/npm/pdfjs-dist@"+PDFJS_VER+"/build/pdf.min.js";
    s.onload=ok;s.onerror=()=>no(new Error("โหลด PDF.js ไม่สำเร็จ — ต้องมีเน็ตครั้งแรก"));
    document.head.appendChild(s);
  });
  if(!window.pdfjsLib)throw new Error("โหลด PDF.js ไม่สำเร็จ");
  try{pdfjsLib.GlobalWorkerOptions.workerSrc="https://cdn.jsdelivr.net/npm/pdfjs-dist@"+PDFJS_VER+"/build/pdf.worker.min.js"}catch(e){}
  return pdfjsLib;
}
/** เปิด PDF จาก ArrayBuffer — ลอง worker ก่อน ถ้าค้าง/พังใช้ disableWorker */
async function getPdfDocument(data){
  await ensurePdfJs();
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  const tryOpen = (opts)=>pdfjsLib.getDocument(opts).promise;
  // 1) ลองแบบมี worker (เร็ว) พร้อม timeout
  try{
    setupPdfWorker();
    const p = tryOpen({data:u8.slice(0)});
    const t = new Promise((_,rej)=>setTimeout(()=>rej(new Error("worker-timeout")),8000));
    return await Promise.race([p,t]);
  }catch(e1){
    // 2) ไม่ใช้ worker — ช้ากว่าแต่ใช้ได้แน่นอนบน file:// และหลายสภาพแวดล้อม
    try{
      return await tryOpen({data:u8.slice(0), disableWorker:true});
    }catch(e2){
      const m = (e2&&e2.message)||(e1&&e1.message)||String(e2||e1);
      throw new Error("อ่าน PDF ไม่ได้: "+m);
    }
  }
}

const esc=s=>s.replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const show=s=>esc(s).replace(/\t/g," | ");
const files={}, cache=new WeakMap();
let mode="C";let tab="p",R=null,lastText="";
let SYNC_SCROLL=true;try{const _ss=localStorage.getItem("doccheck_sync");if(_ss==="0")SYNC_SCROLL=false}catch(e){}
let VIEW_ZOOM=1;try{const _z=parseFloat(localStorage.getItem("doccheck_zoom"));if(_z>=0.5&&_z<=3)VIEW_ZOOM=_z}catch(e){}


/* Manual theme control; preference is saved locally. */
(function(){
  const root=document.documentElement,btn=$("themeBtn");
  let theme="light";
  try{
    const saved=localStorage.getItem("doccheck_theme");
    theme=saved==="dark"||saved==="light"?saved:
      (window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");
  }catch(e){
    theme=window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";
  }
  const apply=()=>{
    root.dataset.theme=theme;
    if(btn){
      btn.querySelector(".theme-icon").textContent=theme==="dark"?"☀":"☾";
      btn.querySelector(".theme-label").textContent=theme==="dark"?"โหมดสว่าง":"โหมดมืด";
      btn.setAttribute("aria-label",theme==="dark"?"เปลี่ยนเป็นโหมดสว่าง":"เปลี่ยนเป็นโหมดมืด");
    }
  };
  apply();
  if(btn)btn.onclick=()=>{
    theme=theme==="dark"?"light":"dark";
    try{localStorage.setItem("doccheck_theme",theme)}catch(e){}
    apply();
  };
})();

/* ---------- UI wiring ---------- */
function drop(k){
  const d=$("d"+k),f=$("f"+k);
  d.onclick=e=>{if(e.target.closest&&e.target.closest(".clear-btn"))return;f.click()};
  d.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();f.click()}});
  f.onchange=()=>f.files[0]&&setFile(k,f.files[0]);
  ["dragover","dragenter"].forEach(e=>d.addEventListener(e,ev=>{ev.preventDefault();d.classList.add("over")}));
  ["dragleave","drop"].forEach(e=>d.addEventListener(e,ev=>{ev.preventDefault();d.classList.remove("over")}));
  d.addEventListener("drop",ev=>ev.dataTransfer.files[0]&&setFile(k,ev.dataTransfer.files[0]));
}


["A","B"].forEach(drop);

/* ---------- app modes: compare | pdf→images ---------- */
let appMode="pdfimg";
let pdfImgFile=null, pdfImgPages=[]; // {n, canvas, blobUrl}
let pdfTextPages=null, pdfTextHits=[];


function setPdfImgFile(f){
  if(!f||!/\.pdf$/i.test(f.name)){
    if($("pdfImgErr"))$("pdfImgErr").textContent="กรุณาเลือกไฟล์ PDF เท่านั้น";
    return;
  }
  if($("pdfImgErr"))$("pdfImgErr").textContent="";
  pdfImgFile=f;pdfImgPages=[];pdfTextPages=null;pdfTextHits=[];
  histSave(f);
  $("nPdfImg").textContent=f.name;
  $("hPdfImg").textContent="PDF · "+(f.size/1024).toFixed(1)+" KB";
  $("dPdfImg").classList.add("has");
  $("pdfImgPreview").disabled=false;
  $("pdfImgDl").disabled=true;
  $("pdfImgHint").textContent="พร้อมแปลง — กดดูตัวอย่างหรือดาวน์โหลด";
  const g=$("pdfImgGallery");if(g)g.style.display="none";
  $("pdfImgThumbs").innerHTML="";
  $("pdfImgProg").textContent="";
  // เปิดช่องค้นหาในไฟล์นี้
  const box=$("pdfTextSearch");
  if(box)box.style.display="block";
  if($("pdfSearchQ"))$("pdfSearchQ").value="";
  if($("pdfSearchRes"))$("pdfSearchRes").style.display="none";
  if($("pdfSearchTb"))$("pdfSearchTb").innerHTML="";
  if($("pdfSearchProg"))$("pdfSearchProg").textContent="";
  if($("pdfSearchErr"))$("pdfSearchErr").textContent="";
  if($("pdfSearchCount"))$("pdfSearchCount").textContent="พบ 0 ตำแหน่ง";
  readyPdfSearch();
  if(typeof toast==="function")toast("โหลด PDF แล้ว — ค้นหาหัวข้อได้ด้านล่าง","ok","📎");
  // แสดงจำนวนหน้าในช่องช่วงหน้า
  (async()=>{
    try{
      if(!pdfImgFile)return;
      const buf=await pdfImgFile.arrayBuffer();
      const pdf=await getPdfDocument(buf);
      const t=pdf.numPages;
      if($("pdfPageTo")){$("pdfPageTo").placeholder="ท้าย ("+t+")";$("pdfPageTo").max=t}
      if($("pdfPageFrom")){$("pdfPageFrom").max=t;if(!$("pdfPageFrom").value)$("pdfPageFrom").value="1"}
      if($("pdfPageHint"))$("pdfPageHint").textContent="มี "+t+" หน้า · ว่างช่องท้าย = ถึงหน้าสุดท้าย";
    }catch(e){}
  })();
}
(function(){
  const d=$("dPdfImg"),f=$("fPdfImg");
  if(!d||!f)return;
  d.onclick=()=>f.click();
  d.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();f.click()}});
  f.onchange=()=>f.files[0]&&setPdfImgFile(f.files[0]);
  ["dragover","dragenter"].forEach(e=>d.addEventListener(e,ev=>{ev.preventDefault();d.classList.add("over")}));
  ["dragleave","drop"].forEach(e=>d.addEventListener(e,ev=>{ev.preventDefault();d.classList.remove("over")}));
  d.addEventListener("drop",ev=>ev.dataTransfer.files[0]&&setPdfImgFile(ev.dataTransfer.files[0]));
})();

/* ---------- ประวัติไฟล์ (IndexedDB) · ไม่มีเพดานจำนวน/ขนาดของเว็บ ใช้ได้เท่าที่เบราว์เซอร์ให้ ---------- */
let histDbP=null;
function histDb(){
  if(histDbP)return histDbP;
  histDbP=new Promise((ok,no)=>{
    try{
      if(!window.indexedDB)return no(new Error("no indexedDB"));
      const r=indexedDB.open("pdf2img_history",2);
      r.onupgradeneeded=e=>{
        const db=r.result,tx=r.transaction;
        // v2: แยก "รายชื่อ" (เล็ก) ออกจาก "ตัวไฟล์" (ใหญ่) เพื่อไม่ต้องโหลดไฟล์ทั้งหมดเข้าหน่วยความจำตอนเปิดรายการ
        if(!db.objectStoreNames.contains("meta"))db.createObjectStore("meta",{keyPath:"id"});
        if(!db.objectStoreNames.contains("blobs"))db.createObjectStore("blobs",{keyPath:"id"});
        if(e.oldVersion>=1&&db.objectStoreNames.contains("files")){   // ย้ายประวัติเดิมมาให้
          const old=tx.objectStore("files"),meta=tx.objectStore("meta"),bl=tx.objectStore("blobs");
          old.openCursor().onsuccess=ev=>{
            const c=ev.target.result;
            if(c){const v=c.value;meta.put({id:v.id,name:v.name,size:v.size,added:v.added});bl.put({id:v.id,blob:v.blob});c.continue()}
            else db.deleteObjectStore("files");
          };
        }
      };
      r.onsuccess=()=>{
        const db=r.result;
        db.onversionchange=()=>{try{db.close()}catch(e){}histDbP=null};
        db.onclose=()=>{histDbP=null};
        ok(db);
      };
      r.onerror=()=>no(r.error||new Error("open failed"));
      r.onblocked=()=>no(new Error("blocked"));
    }catch(e){no(e)}
  });
  histDbP.catch(()=>{histDbP=null});   // ล้มแล้วให้ลองเปิดใหม่ครั้งหน้า
  return histDbP;
}
function histReq(mode,fn,stores){
  // ลองใหม่ 1 ครั้งถ้าพลาดชั่วคราว
  return histReq1(mode,fn,stores).catch(e=>{
    if(e&&e.name==="QuotaExceededError")throw e;
    histDbP=null;return histReq1(mode,fn,stores);
  });
}
function histReq1(mode,fn,stores){
  return histDb().then(db=>new Promise((ok,no)=>{
    const tx=db.transaction(stores||["meta"],mode);
    let r;
    try{r=fn(tx)}catch(e){try{tx.abort()}catch(e2){}return no(e)}
    tx.oncomplete=()=>ok(r&&r.result);
    tx.onerror=()=>no(tx.error);tx.onabort=()=>no(tx.error||new Error("aborted"));
  }));
}
const histAll=()=>histReq("readonly",tx=>tx.objectStore("meta").getAll()).then(a=>(a||[]).sort((x,y)=>y.added-x.added));
const histBlob=id=>histReq("readonly",tx=>tx.objectStore("blobs").get(id),["blobs"]).then(r=>r&&r.blob);
const histDel=id=>histReq("readwrite",tx=>{tx.objectStore("meta").delete(id);tx.objectStore("blobs").delete(id)},["meta","blobs"]);
const histId=f=>f.name+"|"+f.size;
let histCurId=null,histEvictWarned=false,histPersistAsked=false;
function histPersist(){   // ขอให้เบราว์เซอร์ไม่ลบข้อมูลเว็บนี้เองเมื่อพื้นที่เครื่องตึง
  if(histPersistAsked)return;histPersistAsked=true;
  try{if(navigator.storage&&navigator.storage.persist)navigator.storage.persist().catch(()=>{})}catch(e){}
}
const histFmt=n=>n>=1073741824?(n/1073741824).toFixed(1)+" GB":n>=1048576?(n/1048576).toFixed(1)+" MB":(n/1024).toFixed(1)+" KB";
let histQ=Promise.resolve();
function histSave(f){
  // เข้าคิวทีละไฟล์ กันบันทึกชนกัน
  histQ=histQ.then(()=>histSave1(f)).catch(e=>console.warn("history queue",e));
  return histQ;
}
async function histPut(rec,blob){
  // ไม่มีเพดานของเว็บ: ลบของเก่าสุดก็ต่อเมื่อ "เบราว์เซอร์แจ้งว่าพื้นที่เต็มจริง" เท่านั้น
  for(let tries=0;;tries++){
    try{
      await histReq("readwrite",tx=>{tx.objectStore("meta").put(rec);tx.objectStore("blobs").put({id:rec.id,blob})},["meta","blobs"]);
      return;
    }catch(e){
      if(!(e&&e.name==="QuotaExceededError")||tries>=200)throw e;
      const all=await histAll();
      const old=all.filter(x=>x.id!==rec.id).sort((u,v)=>u.added-v.added)[0];
      if(!old)throw e;
      await histDel(old.id);
      if(!histEvictWarned){histEvictWarned=true;if(typeof toast==="function")toast("พื้นที่เก็บของเบราว์เซอร์เต็ม ลบไฟล์เก่าสุดในประวัติให้อัตโนมัติ","warn","⚠️")}
    }
  }
}
async function histSave1(f){
  // ไฟล์ที่เปิดจากประวัติ: แค่ดันขึ้นบนสุด ไม่เขียนทับไฟล์เดิม
  if(f._histRec){
    histCurId=f._histRec.id;
    try{await histReq("readwrite",tx=>tx.objectStore("meta").put(Object.assign({},f._histRec,{added:Date.now()})))}catch(e){console.warn("history touch",e)}
    histRender();return;
  }
  histCurId=histId(f);
  try{
    await histPut({id:histCurId,name:f.name,size:f.size,added:Date.now()},f);
    histPersist();
  }catch(e){
    console.warn("history save",e);
    if(typeof toast==="function")toast("บันทึกไฟล์นี้ลงประวัติไม่ได้ (พื้นที่เก็บของเบราว์เซอร์ไม่พอ)","warn","⚠️");
  }
  histRender();
}
const HIST_SHOW=200;
let histRenderSeq=0;
async function histRender(){
  const box=$("histBox"),list=$("histList");
  if(!box||!list||!box.style)return;
  const seq=++histRenderSeq;
  let all=[],failed=false;
  try{all=await histAll()}
  catch(e){
    console.warn("history read",e);histDbP=null;
    try{all=await histAll()}catch(e2){failed=true}   // ลองอีกรอบก่อนยอมแพ้
  }
  if(seq!==histRenderSeq)return;                     // มี render ใหม่กว่าแล้ว ไม่ต้องวาดซ้ำ
  const note=t=>{list.textContent="";const m=document.createElement("div");m.className="pg";m.textContent=t;list.appendChild(m)};
  if(failed){note("อ่านประวัติไม่สำเร็จ ลองกดปิดแล้วเปิดใหม่อีกครั้ง");return}
  if(!all.length){
    box.style.display="none";
    note("ยังไม่มีประวัติไฟล์");
    $("histInfo").textContent="";
    return;
  }
  box.style.display="block";
  $("histCount").textContent=String(all.length);
  const total=all.reduce((s,x)=>s+x.size,0);
  let info=all.length+" ไฟล์ · "+histFmt(total);
  try{
    if(navigator.storage&&navigator.storage.estimate){
      const est=await navigator.storage.estimate();
      if(seq!==histRenderSeq)return;
      if(est&&est.quota)info+=" · เบราว์เซอร์ใช้พื้นที่เว็บนี้ "+histFmt(est.usage||0)+" จากที่ให้ได้ ~"+histFmt(est.quota);
    }
  }catch(e){}
  $("histInfo").textContent=info;
  const sEl=document.getElementById("histSearch");
  const q=((sEl&&sEl.value)||"").trim().toLowerCase();
  const shown=q?all.filter(h=>h.name.toLowerCase().includes(q)):all;
  if(!shown.length){note("ไม่พบไฟล์ที่ตรงกับคำค้น");return}
  list.textContent="";
  for(const h of shown.slice(0,HIST_SHOW)){
    const row=document.createElement("div");
    row.className="hist-item"+(h.id===histCurId?" cur":"");
    const meta=document.createElement("div");meta.className="meta";
    const nm=document.createElement("b");nm.textContent=h.name;nm.title=h.name;
    const sub=document.createElement("span");
    sub.textContent=histFmt(h.size)+" · "+new Date(h.added).toLocaleString("th-TH");
    meta.appendChild(nm);meta.appendChild(sub);
    const open=document.createElement("button");open.type="button";open.className="sec";open.textContent=h.id===histCurId?"กำลังใช้":"เปิด";
    open.disabled=h.id===histCurId;
    open.onclick=async()=>{
      try{
        const blob=await histBlob(h.id);
        if(!blob)throw new Error("ไม่พบตัวไฟล์");
        const file=new File([blob],h.name,{type:"application/pdf",lastModified:Date.now()});
        file._histRec=h;
        histModal(false);
        setPdfImgFile(file);
      }catch(e){if(typeof toast==="function")toast("เปิดไฟล์จากประวัติไม่สำเร็จ","warn","⚠️")}
    };
    const dlp=document.createElement("button");dlp.type="button";dlp.className="sec";dlp.textContent="โหลด PDF";
    dlp.onclick=async()=>{try{const blob=await histBlob(h.id);if(blob)dlBlob(blob,h.name)}catch(e){console.warn(e)}};
    const del=document.createElement("button");del.type="button";del.className="ghost";del.textContent="ลบ";
    del.onclick=async()=>{try{await histDel(h.id)}catch(e){}histRender()};
    row.appendChild(meta);row.appendChild(open);row.appendChild(dlp);row.appendChild(del);
    list.appendChild(row);
  }
  if(shown.length>HIST_SHOW){
    const m=document.createElement("div");m.className="pg";
    m.textContent="แสดง "+HIST_SHOW+" รายการล่าสุดจาก "+shown.length+" · ใช้ช่องค้นหาเพื่อหาไฟล์ที่เก่ากว่า";
    list.appendChild(m);
  }
}
function histModal(on){
  const m=document.getElementById("histModal");if(!m)return;
  // ย้ายไปไว้ใต้ <body> เพื่อให้ลอยกลางจอจริง (ถ้าอยู่ในการ์ดที่มี transform ตำแหน่ง fixed จะเพี้ยน)
  if(m.parentNode!==document.body)document.body.appendChild(m);
  m.hidden=!on;
  if(on)histRender();
}
(function(){const m=document.getElementById("histModal");if(m&&m.parentNode!==document.body)document.body.appendChild(m)})();
if($("histOpen"))$("histOpen").onclick=()=>histModal(true);
if($("histClose"))$("histClose").onclick=()=>histModal(false);
(function(){
  const m=document.getElementById("histModal");
  if(m)m.addEventListener("click",e=>{if(e.target===m)histModal(false)});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"&&m&&!m.hidden)histModal(false)});
  const si=document.getElementById("histSearch");
  if(si)si.addEventListener("input",()=>histRender());
})();
let histClearTimer=null;
if($("histClear"))$("histClear").onclick=async()=>{
  const btn=document.getElementById("histClear");
  // ยืนยันในปุ่มเอง (confirm() ถูกบล็อกในพรีวิว/iframe)
  if(btn&&btn.dataset.arm!=="1"){
    btn.dataset.arm="1";btn.textContent="กดอีกครั้งเพื่อยืนยันลบทั้งหมด";
    btn.style.color="var(--bad)";btn.style.borderColor="var(--bad)";
    clearTimeout(histClearTimer);
    histClearTimer=setTimeout(()=>{btn.dataset.arm="";btn.textContent="ล้างทั้งหมด";btn.style.color="";btn.style.borderColor=""},3500);
    return;
  }
  clearTimeout(histClearTimer);
  if(btn){btn.dataset.arm="";btn.textContent="ล้างทั้งหมด";btn.style.color="";btn.style.borderColor=""}
  try{await histReq("readwrite",tx=>{tx.objectStore("meta").clear();tx.objectStore("blobs").clear()},["meta","blobs"])}catch(e){console.warn(e)}
  await histRender();
  histModal(false);
};
histRender();

function pdfMime(fmt){
  fmt=(fmt||"png").toLowerCase();
  if(fmt==="jpg"||fmt==="jpeg")return "image/jpeg";
  if(fmt==="webp")return "image/webp";
  if(fmt==="bmp")return "image/bmp";
  return "image/png";
}
/* นามสกุลตามชนิดไฟล์ที่ได้จริง (เช่น Safari ทำ WEBP ไม่ได้ จะได้ PNG แทน) */
function blobExt(b,fmt){
  const t=(b&&b.type||"").toLowerCase();
  if(t==="image/png")return "png";
  if(t==="image/jpeg")return "jpg";
  if(t==="image/webp")return "webp";
  if(t==="image/bmp")return "bmp";
  return pdfExt(fmt);
}
let fmtWarned=false;
function checkBlobType(b,mime){
  if(b&&b.type&&b.type!==mime&&!fmtWarned){
    fmtWarned=true;
    if(typeof toast==="function")toast("เบราว์เซอร์นี้สร้างไฟล์ "+mime.replace("image/","").toUpperCase()+" ไม่ได้ ใช้ "+b.type.replace("image/","").toUpperCase()+" แทน","warn","⚠️");
  }
  return b;
}
function pdfExt(fmt){
  fmt=(fmt||"png").toLowerCase();
  if(fmt==="jpeg")return "jpg";
  return fmt;
}
function canvasToBlob(cv,fmt,q){
  return new Promise((resolve,reject)=>{
    const mime=pdfMime(fmt);
    if(mime==="image/bmp"){
      try{resolve(canvasToBmpBlob(cv))}catch(e){reject(e)}
      return;
    }
    if(cv.toBlob){
      cv.toBlob(b=>b?resolve(checkBlobType(b,mime)):reject(new Error("toBlob failed")),mime,q);
    }else{
      try{
        const data=cv.toDataURL(mime,q);
        const bin=atob(data.split(",")[1]);
        const arr=new Uint8Array(bin.length);
        for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
        resolve(new Blob([arr],{type:mime}));
      }catch(e){reject(e)}
    }
  });
}
function canvasToBmpBlob(cv){
  const w=cv.width,h=cv.height;
  const ctx=cv.getContext("2d");
  const img=ctx.getImageData(0,0,w,h);
  const row=Math.floor((w*3+3)/4)*4;
  const size=row*h;
  const buf=new ArrayBuffer(54+size);
  const v=new DataView(buf);
  const u=new Uint8Array(buf);
  // BMP header
  u[0]=0x42;u[1]=0x4D;
  v.setUint32(2,54+size,true);
  v.setUint32(10,54,true);
  v.setUint32(14,40,true);
  v.setInt32(18,w,true);
  v.setInt32(22,h,true);
  v.setUint16(26,1,true);
  v.setUint16(28,24,true);
  v.setUint32(34,size,true);
  let o=54;
  for(let y=h-1;y>=0;y--){
    for(let x=0;x<w;x++){
      const i=(y*w+x)*4;
      u[o++]=img.data[i+2];u[o++]=img.data[i+1];u[o++]=img.data[i];
    }
    o+=row-w*3;
  }
  return new Blob([buf],{type:"image/bmp"});
}
function parsePageRange(fromEl,toEl,maxPages){
  let from=parseInt(fromEl&&fromEl.value,10);
  let to=parseInt(toEl&&toEl.value,10);
  if(!Number.isFinite(from)||from<1)from=1;
  if(!Number.isFinite(to)||to<1)to=maxPages||from;
  if(maxPages){from=Math.min(from,maxPages);to=Math.min(to,maxPages)}
  if(to<from){const t=from;from=to;to=t}
  return {from,to};
}
async function getPdfPageCount(file){
  const buf=await file.arrayBuffer();
  const pdf=await getPdfDocument(buf);
  return {pdf,numPages:pdf.numPages,buf};
}
async function renderPdfToCanvases(file,scale,onProg,pageFrom,pageTo){
  const buf=await file.arrayBuffer();
  const pdf=await getPdfDocument(buf);
  const total=pdf.numPages;
  let from=parseInt(pageFrom,10), to=parseInt(pageTo,10);
  if(!Number.isFinite(from)||from<1)from=1;
  if(!Number.isFinite(to)||to<1)to=total;
  from=Math.max(1,Math.min(total,from));
  to=Math.max(1,Math.min(total,to));
  if(to<from){const t=from;from=to;to=t}
  const out=[];
  const span=to-from+1;
  // PDF หลายหน้า + ความละเอียดสูง กินหน่วยความจำมาก: ลดความละเอียดอัตโนมัติให้พอดี (~1.2 GB)
  if(span>1){
    try{
      const g1=(await pdf.getPage(from)).getViewport({scale:1});
      const fitSc=Math.sqrt((1.2e9/span/4)/(g1.width*g1.height));
      if((scale||1.5)>fitSc&&fitSc>=1){
        const dpi=Math.round(fitSc*72);
        scale=fitSc;
        if(typeof toast==="function")toast("PDF หลายหน้า จึงลดความละเอียดเหลือ ~"+dpi+" DPI เพื่อกันค้าง · ถ้าต้องการ 300 DPI ให้แปลงทีละช่วงหน้า","warn","⚠️");
      }
    }catch(e){console.warn("budget check",e)}
  }
  for(let n=from;n<=to;n++){
    if(onProg)onProg(n-from+1,span,n,total);
    const page=await pdf.getPage(n);
    // กันหน้าใหญ่มาก (เช่นโปสเตอร์) จน canvas เกินขีดจำกัดของเบราว์เซอร์
    const v1=page.getViewport({scale:1});
    let sc=scale||1.5;
    const MAX_PX=36e6,MAX_SIDE=12000;
    const lim=Math.min(Math.sqrt(MAX_PX/(v1.width*v1.height)),MAX_SIDE/Math.max(v1.width,v1.height));
    if(sc>lim){sc=lim;if(!window._scaleClamped){window._scaleClamped=true;if(typeof toast==="function")toast("บางหน้าใหญ่มาก จึงลดความละเอียดอัตโนมัติเพื่อไม่ให้เบราว์เซอร์ค้าง","warn","⚠️")}}
    const vp=page.getViewport({scale:sc});
    const cv=document.createElement("canvas");
    cv.width=Math.max(1,Math.ceil(vp.width));
    cv.height=Math.max(1,Math.ceil(vp.height));
    const cx=cv.getContext("2d",{alpha:false});
    cx.fillStyle="#ffffff";
    cx.fillRect(0,0,cv.width,cv.height);
    const task=page.render({canvasContext:cx,viewport:vp});
    await (task.promise||task);
    out.push({n,canvas:cv});
  }
  return {pages:out,total};
}
/* blob: URL ใช้แสดงรูปไม่ได้ในบางสภาพแวดล้อม (เช่นหน้าตัวอย่างในแชต) จึงใช้ data: URL แทน */
function blobToDataUrl(b){return new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=()=>no(r.error);r.readAsDataURL(b)})}
function dlBlob(blob,name){
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");
  a.href=url;a.download=name;a.rel="noopener";a.style.display="none";
  document.body.appendChild(a);          // บาง browser ต้องมี <a> อยู่ในหน้าถึงจะโหลดได้
  try{a.click()}catch(e){console.warn("download click failed",e)}
  setTimeout(()=>{a.remove();URL.revokeObjectURL(url)},60000);
}

let lbIndex=0;
let lastConvKey=null,lastDownloadSelected=null;
function openImgLightbox(pageNo){
  if(!pdfImgPages.length)return;
  const idx=pdfImgPages.findIndex(p=>p.n===pageNo);
  lbIndex=idx>=0?idx:0;
  showLightbox();
}
let lbBound=false;
function ensureLbBound(){
  if(lbBound)return;
  const bind=(id,fn)=>{
    const el=$(id);if(!el)return;
    el.addEventListener("click",e=>{e.preventDefault();e.stopPropagation();fn(e)},true);
  };
  bind("lbClose",()=>closeLightbox());
  bind("lbPrev",()=>lbNav(-1));
  bind("lbNext",()=>lbNav(1));
  bind("lbDl",async()=>{
    const p=pdfImgPages[lbIndex];if(!p)return;
    const fmt=($("pdfFmtOne")&&$("pdfFmtOne").value)||p.fmt||"png";
    const q=Math.min(1,Math.max(0.5,parseFloat(($("pdfQ")&&$("pdfQ").value)||0.92)||0.92));
    const base=(pdfImgFile&&pdfImgFile.name||"page").replace(/\.pdf$/i,"");
    try{
      const b=await canvasToBlob(p.canvas,fmt,q);
      dlBlob(b,base+"-p"+String(p.n).padStart(3,"0")+"."+blobExt(b,fmt));
    }catch(err){alert("ดาวน์โหลดไม่สำเร็จ: "+(err&&err.message||err))}
  });
  const box=$("imgLightbox");
  if(box)box.addEventListener("click",e=>{if(e.target===box)closeLightbox()});
  bind("lbZoomIn",()=>lbSetZoom(lbZoom+0.2));
  bind("lbZoomOut",()=>lbSetZoom(lbZoom-0.2));
  bind("lbZoomLbl",()=>lbResetView());
  // wheel zoom
  const stage=$("lbStage");
  if(stage){
    stage.addEventListener("wheel",e=>{
      if(!box.classList.contains("on"))return;
      e.preventDefault();
      const d=e.deltaY>0?-0.12:0.12;
      lbSetZoom(lbZoom+d);
    },{passive:false});
    // drag pan when zoomed
    let dragging=false,sx=0,sy=0,ox=0,oy=0;
    const img=$("lbImg");
    const onDown=e=>{
      if(lbZoom<=1)return;
      dragging=true;if(img)img.classList.add("dragging");
      const pt=e.touches?e.touches[0]:e;
      sx=pt.clientX;sy=pt.clientY;ox=lbPanX;oy=lbPanY;
      e.preventDefault();
    };
    const onMove=e=>{
      if(!dragging)return;
      const pt=e.touches?e.touches[0]:e;
      lbPanX=ox+(pt.clientX-sx);
      lbPanY=oy+(pt.clientY-sy);
      lbApplyTransform();
    };
    const onUp=()=>{dragging=false;if(img)img.classList.remove("dragging")};
    stage.addEventListener("pointerdown",onDown);
    window.addEventListener("pointermove",onMove);
    window.addEventListener("pointerup",onUp);
  }
  document.addEventListener("keydown",e=>{
    if(!box||!box.classList.contains("on"))return;
    if(e.key==="Escape"){e.preventDefault();closeLightbox()}
    else if(e.key==="ArrowLeft"){e.preventDefault();lbNav(-1)}
    else if(e.key==="ArrowRight"){e.preventDefault();lbNav(1)}
    else if(e.key==="+"||e.key==="="){e.preventDefault();lbSetZoom(lbZoom+0.2)}
    else if(e.key==="-"){e.preventDefault();lbSetZoom(lbZoom-0.2)}
    else if(e.key==="0"){e.preventDefault();lbResetView()}
  });
  lbBound=true;
}
let lbZoom=1, lbPanX=0, lbPanY=0;
function lbApplyTransform(){
  const img=$("lbImg");if(!img)return;
  img.style.transform="translate("+lbPanX+"px,"+lbPanY+"px) scale("+lbZoom+")";
  const lbl=$("lbZoomLbl");if(lbl)lbl.textContent=Math.round(lbZoom*100)+"%";
}
function lbSetZoom(z){
  lbZoom=Math.round(Math.max(0.5,Math.min(5,z))*100)/100;
  if(lbZoom<=1){lbPanX=0;lbPanY=0}
  lbApplyTransform();
}
function lbResetView(){lbZoom=1;lbPanX=0;lbPanY=0;lbApplyTransform()}
function showLightbox(){
  ensureLbBound();
  const p=pdfImgPages[lbIndex];if(!p)return;
  const box=$("imgLightbox"),img=$("lbImg"),cap=$("lbCap");
  if(!box||!img)return;
  img.src=p.url||"";
  if(cap)cap.textContent="หน้า "+p.n+" / "+pdfImgPages.length;
  lbResetView();
  box.classList.add("on");
  document.body.style.overflow="hidden";
}
function closeLightbox(){
  const box=$("imgLightbox");
  if(box)box.classList.remove("on");
  document.body.style.overflow="";
  lbResetView();
}
function lbNav(d){
  if(!pdfImgPages.length)return;
  lbIndex=(lbIndex+d+pdfImgPages.length)%pdfImgPages.length;
  showLightbox();
}
async function convertPdfImages(downloadAll){
  if(!pdfImgFile)return;
  $("pdfImgErr").textContent="";
  $("pdfImgPreview").disabled=true;
  $("pdfImgDl").disabled=true;
  const scale=parseFloat(($("pdfScale")&&$("pdfScale").value)||1.5)||1.5;
  const fmt=($("pdfFmt")&&$("pdfFmt").value)||"png";
  const q=Math.min(1,Math.max(0.5,parseFloat(($("pdfQ")&&$("pdfQ").value)||0.92)||0.92));
  const pageFromRaw=($("pdfPageFrom")&&$("pdfPageFrom").value)||"1";
  const pageToRaw=($("pdfPageTo")&&$("pdfPageTo").value)||"";
  // ดาวน์โหลดทุกรูป: ถ้าแปลงด้วยค่าเดิมไว้แล้ว ใช้รูปที่แปลงแล้วเลย ไม่เรนเดอร์ซ้ำ
  const convKey=[pdfImgFile.name,pdfImgFile.size,scale,pageFromRaw,pageToRaw].join("|");
  if(downloadAll&&pdfImgPages.length&&convKey===lastConvKey&&lastDownloadSelected){
    try{
      const th=$("pdfImgThumbs");
      th.querySelectorAll('input[data-page]').forEach(b=>{b.checked=true});
      const first=th.querySelector('input[data-page]');
      if(first)first.dispatchEvent(new Event("change"));
      await lastDownloadSelected();
    }catch(e){$("pdfImgErr").textContent="ดาวน์โหลดไม่สำเร็จ: "+(e&&e.message||e)}
    $("pdfImgPreview").disabled=!pdfImgFile;
    $("pdfImgDl").disabled=!pdfImgFile;
    return;
  }
  lastConvKey=null;
  try{
    $("pdfImgProg").textContent="กำลังโหลด PDF.js...";
    await ensurePdfJs();
    $("pdfImgProg").textContent="กำลังแปลง PDF...";
    const {pages,total}=await renderPdfToCanvases(
      pdfImgFile,scale,
      (i,span,n,tot)=>{$("pdfImgProg").textContent="แปลงหน้า "+n+" / "+tot+" ("+i+"/"+span+")"},
      pageFromRaw,
      pageToRaw||undefined
    );
    pdfImgPages.forEach(p=>{if(p.url)URL.revokeObjectURL(p.url)});
    pdfImgPages=[];
    const base=(pdfImgFile.name||"page").replace(/\.pdf$/i,"");
    const thumbs=$("pdfImgThumbs");thumbs.innerHTML="";
    const updateSelCount=()=>{
      const boxes=[...thumbs.querySelectorAll('input[data-page]')];
      const n=boxes.filter(b=>b.checked).length;
      if($("pdfImgSelected"))$("pdfImgSelected").textContent="เลือก "+n+" / "+boxes.length+" หน้า";
      if($("pdfSelAll"))$("pdfSelAll").checked=boxes.length>0&&n===boxes.length;
      if($("pdfImgDlSel"))$("pdfImgDlSel").disabled=n===0;
    };
    for(const p of pages){
      let blob=null, url="";
      try{
        // แสดงตัวอย่างด้วย toDataURL ตรงจาก canvas — เชื่อถือได้กว่า blob URL ในบางสภาพแวดล้อม
        url = p.canvas.toDataURL("image/png");
        blob = await canvasToBlob(p.canvas,fmt,q);
      }catch(convErr){
        console.warn("page convert", p.n, convErr);
        try{ url = p.canvas.toDataURL("image/png"); }catch(_){}
        try{ blob = await canvasToBlob(p.canvas,"png",0.92); }catch(_){}
      }
      pdfImgPages.push({n:p.n,canvas:p.canvas,blob,url,fmt});
      const card=document.createElement("div");
      card.style.cssText="background:var(--card);border:1px solid var(--bd);border-radius:12px;padding:8px;text-align:center;position:relative";
      const lab=document.createElement("label");
      lab.style.cssText="display:flex;align-items:center;gap:6px;justify-content:center;margin-bottom:6px;cursor:pointer;font-size:.88rem;font-weight:600";
      const cb=document.createElement("input");
      cb.type="checkbox";cb.checked=true;cb.dataset.page=String(p.n);
      cb.style.width="16px";cb.style.height="16px";cb.style.accentColor="var(--ac)";
      cb.onchange=updateSelCount;
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode("หน้า "+p.n));
      card.appendChild(lab);
      const img=document.createElement("img");
      img.alt="หน้า "+p.n;
      img.style.cssText="width:100%;height:auto;border-radius:8px;border:1px solid var(--bd);display:block;background:#fff;cursor:zoom-in";
      img.title="คลิกเพื่อดูรูปใหญ่";
      if(url){ img.src=url; }
      else {
        // fallback: ใส่ canvas ลงใน card โดยตรง
        const cv = p.canvas;
        cv.style.cssText="width:100%;height:auto;border-radius:8px;border:1px solid var(--bd);display:block;background:#fff;cursor:zoom-in";
        cv.onclick=e=>{e.stopPropagation();openImgLightbox(p.n)};
        card.appendChild(cv);
      }
      img.onclick=e=>{e.stopPropagation();openImgLightbox(p.n)};
      if(url) card.appendChild(img);
      const btn=document.createElement("button");
      btn.type="button";btn.className="sec";
      btn.style.cssText="margin-top:8px;width:100%;font-size:.82rem;padding:7px 10px";
      btn.textContent="ดาวน์โหลดหน้านี้";
      btn.onclick=async()=>{
        try{
          const oneFmt=($("pdfFmtOne")&&$("pdfFmtOne").value)||fmt;
          const b=await canvasToBlob(p.canvas,oneFmt,q);
          dlBlob(b,base+"-p"+String(p.n).padStart(3,"0")+"."+blobExt(b,oneFmt));
        }catch(err){
          $("pdfImgErr").textContent="ดาวน์โหลดไม่สำเร็จ: "+(err&&err.message||err);
                }
      };
      card.appendChild(btn);
      thumbs.appendChild(card);
    }
    lastConvKey=convKey;
    const nums=pdfImgPages.map(p=>p.n);
    const minN=nums.length?Math.min(...nums):1;
    const maxN=nums.length?Math.max(...nums):1;
    if($("pdfDlFrom")){$("pdfDlFrom").value=String(minN);$("pdfDlFrom").min=1;$("pdfDlFrom").max=maxN}
    if($("pdfDlTo")){$("pdfDlTo").value=String(maxN);$("pdfDlTo").min=1;$("pdfDlTo").max=maxN}
    if($("pdfPageHint"))$("pdfPageHint").textContent="ไฟล์มี "+total+" หน้า";
    if($("pdfPageTo")&&!$("pdfPageTo").value)$("pdfPageTo").placeholder="ท้าย ("+total+")";
    $("pdfImgGallery").style.display="block";
    $("pdfImgCount").textContent="แปลงแล้ว "+pages.length+" หน้า (จากทั้งหมด "+total+") · "+pdfExt(fmt).toUpperCase();
    $("pdfImgProg").textContent="แปลงครบ "+pages.length+" หน้าแล้ว";
    updateSelCount();
    if($("pdfSelAll"))$("pdfSelAll").onchange=()=>{
      const on=$("pdfSelAll").checked;
      thumbs.querySelectorAll('input[data-page]').forEach(b=>{b.checked=on});
      updateSelCount();
    };
    if($("pdfSelNone"))$("pdfSelNone").onclick=()=>{
      thumbs.querySelectorAll('input[data-page]').forEach(b=>{b.checked=false});
      updateSelCount();
    };
    if($("pdfApplyRange"))$("pdfApplyRange").onclick=()=>{
      const from=parseInt($("pdfDlFrom")&&$("pdfDlFrom").value,10)||minN;
      const to=parseInt($("pdfDlTo")&&$("pdfDlTo").value,10)||maxN;
      const a=Math.min(from,to),b=Math.max(from,to);
      thumbs.querySelectorAll('input[data-page]').forEach(cb=>{
        const n=+cb.dataset.page;
        cb.checked=n>=a&&n<=b;
      });
      updateSelCount();
      if(typeof toast==="function")toast("ติ๊กหน้า "+a+"–"+b+" แล้ว","ok","✓");
    };
    const downloadSelected=async()=>{
     try{
      const selected=new Set([...thumbs.querySelectorAll('input[data-page]:checked')].map(b=>+b.dataset.page));
      const list=pdfImgPages.filter(p=>selected.has(p.n));
      if(!list.length){ $("pdfImgErr").textContent="ยังไม่ได้ติ๊กหน้าใดเลย";return}
      $("pdfImgErr").textContent="";
      const oneFmt=($("pdfFmtOne")&&$("pdfFmtOne").value)||fmt;
      const q2=Math.min(1,Math.max(0.5,parseFloat(($("pdfQ")&&$("pdfQ").value)||0.92)||0.92));
      $("pdfImgProg").textContent="กำลังเตรียม "+list.length+" ไฟล์...";
      const wantZip=!$("pdfZip")||$("pdfZip").checked;
      if(wantZip&&!window.JSZip){
        try{await loadScript("https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js")}catch(e){}
      }
      if(!(wantZip&&window.JSZip)&&list.length===1){
        const b=await canvasToBlob(list[0].canvas,oneFmt,q2);
        dlBlob(b,base+"-p"+String(list[0].n).padStart(3,"0")+"."+blobExt(b,oneFmt));
      }else if(window.JSZip&&(wantZip||list.length>1)){
        const zip=new JSZip();
        for(const p of list){
          const b=await canvasToBlob(p.canvas,oneFmt,q2);
          zip.file(base+"-p"+String(p.n).padStart(3,"0")+"."+blobExt(b,oneFmt),b);
        }
        const zblob=await zip.generateAsync({type:"blob"});
        const nn=list.map(p=>p.n);
        dlBlob(zblob,base+"-images-p"+Math.min(...nn)+"-"+Math.max(...nn)+".zip");
      }else{
        for(const p of list){
          const b=await canvasToBlob(p.canvas,oneFmt,q2);
          dlBlob(b,base+"-p"+String(p.n).padStart(3,"0")+"."+blobExt(b,oneFmt));
          await new Promise(r=>setTimeout(r,300));
        }
      }
      $("pdfImgProg").textContent="สั่งดาวน์โหลดแล้ว · "+list.length+" หน้า ("+pdfExt(oneFmt).toUpperCase()+")";
     }catch(err){
      $("pdfImgErr").textContent="ดาวน์โหลดไม่สำเร็จ: "+(err&&err.message||err);
         }
    };
    lastDownloadSelected=downloadSelected;
    if($("pdfImgDlSel"))$("pdfImgDlSel").onclick=downloadSelected;
    if(downloadAll){
      thumbs.querySelectorAll('input[data-page]').forEach(b=>{b.checked=true});
      updateSelCount();
      await downloadSelected();
    }
  }catch(e){
    const msg=String((e&&(e.message||e.name))||e||"");
    let hint="";
    if(/pdfjs|worker|Failed to fetch|NetworkError|load/i.test(msg)){
      hint=" (ต้องมีเน็ตครั้งแรกเพื่อโหลด PDF.js จาก CDN — เปิดไฟล์นี้ในเบราว์เซอร์ ไม่ใช่แค่ preview ในแชต)";
    }
    $("pdfImgErr").textContent="แปลงไม่สำเร็จ: "+msg+hint;
    $("pdfImgProg").textContent="";
    if(typeof toast==="function")toast("แปลงไม่สำเร็จ","bad","⚠️");
  }
  $("pdfImgPreview").disabled=!pdfImgFile;
  $("pdfImgDl").disabled=!pdfImgFile;
}

if($("pdfImgPreview"))$("pdfImgPreview").onclick=()=>convertPdfImages(false);
if($("pdfImgDl"))$("pdfImgDl").onclick=()=>convertPdfImages(true);
// sync single-download format default with main format
if($("pdfFmt"))$("pdfFmt").onchange=()=>{
  const v=$("pdfFmt").value;
  if($("pdfFmtOne"))$("pdfFmtOne").value=v==="jpeg"?"jpeg":v;
};


/* ---------- ค้นหาข้อความใน PDF ที่เลือก (เช็กหัวข้อก่อนแปลงรูป) ---------- */
function readyPdfSearch(){
  const q=(($("pdfSearchQ")&&$("pdfSearchQ").value)||"").trim();
  const ok=!!(pdfImgFile&&q);
  if($("pdfSearchGo"))$("pdfSearchGo").disabled=!ok;
}
async function extractPdfTextPages(file){
  const buf=await file.arrayBuffer();
  const pdf=await getPdfDocument(buf);
  const pages=[];
  for(let p=1;p<=pdf.numPages;p++){
    if($("pdfSearchProg"))$("pdfSearchProg").textContent="กำลังอ่านหน้า "+p+" / "+pdf.numPages;
    const tc=await (await pdf.getPage(p)).getTextContent();
    const items=tc.items.filter(it=>it.str&&it.str.trim()).map(it=>({
      x:it.transform[4],y:it.transform[5],
      w:it.width||0,h:Math.abs(it.height||it.transform[3])||10,s:it.str
    }));
    items.sort((a,b)=>b.y-a.y||a.x-b.x);
    const rows=[];
    for(const it of items){
      const r=rows[rows.length-1];
      if(r&&Math.abs(r.y-it.y)<=Math.max(2,it.h*0.4))r.a.push(it);
      else rows.push({y:it.y,a:[it]});
    }
    const lines=[],layout=[];
    let prevY=null,prevH=0;
    for(const r of rows){
      r.a.sort((u,v)=>u.x-v.x);
      let t="",tl="",pe=null,rh=0;
      for(const o of r.a){
        const gap=pe===null?0:o.x-pe;
        if(pe!==null&&gap>o.h*0.2&&!/\s$/.test(t)&&!/^\s/.test(o.s))t+=" ";
        if(pe!==null&&gap>o.h*2.5)tl+="\t";                       // ช่องว่างกว้าง = คอลัมน์/ช่องตาราง
        else if(pe!==null&&gap>o.h*0.2&&!/\s$/.test(tl)&&!/^\s/.test(o.s))tl+=" ";
        t+=o.s;tl+=o.s;pe=o.x+o.w;rh=Math.max(rh,o.h);
      }
      t=t.replace(/\s+/g," ").trim();
      tl=tl.replace(/[ \u00a0]+/g," ").replace(/ ?\t ?/g,"\t").trim();
      if(t)lines.push(t);
      if(tl){
        if(prevY!==null&&prevY-r.y>Math.max(prevH,rh)*1.9)layout.push("");   // เว้นบรรทัดระหว่างย่อหน้า
        layout.push(tl);prevY=r.y;prevH=rh;
      }
    }
    pages.push({label:"หน้า "+p,lines,layout});
  }
  return pages;
}
function normPdfQ(s,ic){
  let t=String(s||"").normalize("NFKC");
  if(ic)t=t.toLowerCase();
  t=t.replace(/[\u0e50-\u0e59]/g,d=>String.fromCharCode(d.charCodeAt(0)-0x0e50+48));
  return t;
}
function hlPdf(line,query,ic){
  const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
  const flags=ic?"gi":"g";
  const re=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),flags);
  let out="",last=0,m,c=0;
  while((m=re.exec(line))&&c<15){
    out+=esc(line.slice(last,m.index))+"<mark>"+esc(m[0])+"</mark>";
    last=m.index+m[0].length;c++;
    if(!m[0].length)re.lastIndex++;
  }
  out+=esc(line.slice(last));
  if(line.length>220){
    const idx=ic?line.toLowerCase().indexOf(query.toLowerCase()):line.indexOf(query);
    if(idx>=0){
      const a=Math.max(0,idx-50),b=Math.min(line.length,idx+query.length+50);
      return hlPdf((a>0?"…":"")+line.slice(a,b)+(b<line.length?"…":""),query,ic);
    }
  }
  return out;
}
async function runPdfSearch(){
  if(!pdfImgFile)return;
  const q=(($("pdfSearchQ")&&$("pdfSearchQ").value)||"").trim();
  if(!q)return;
  const ic=!($("pdfSearchIC")&&!$("pdfSearchIC").checked);
  if($("pdfSearchGo"))$("pdfSearchGo").disabled=true;
  if($("pdfSearchErr"))$("pdfSearchErr").textContent="";
  if($("pdfSearchProg"))$("pdfSearchProg").textContent="กำลังอ่านข้อความใน PDF...";
  try{
    if(!pdfTextPages)pdfTextPages=await extractPdfTextPages(pdfImgFile);
    if($("pdfSearchProg"))$("pdfSearchProg").textContent="กำลังค้นหา...";
    const nQ=normPdfQ(q,ic);
    const hits=[];
    for(const p of pdfTextPages){
      p.lines.forEach((line,li)=>{
        const nL=normPdfQ(line,ic);
        if(!nL.includes(nQ))return;
        let from=0,c=0;
        while(from<=nL.length){
          const i=nL.indexOf(nQ,from);if(i<0)break;
          c++;from=i+Math.max(1,nQ.length);
        }
        hits.push({loc:p.label+(p.lines.length>1?" · บรรทัด "+(li+1):""),line,count:c});
      });
    }
    pdfTextHits=hits;
    const tb=$("pdfSearchTb");
    if(!hits.length){
      if(tb)tb.innerHTML='<tr><td colspan="2" class="pg">ไม่พบ «'+esc(q)+'» ในไฟล์นี้ — อาจไม่ใช่ไฟล์ที่ต้องการ หรือเป็น PDF แบบสแกน (ไม่มีข้อความ)</td></tr>';
      if($("pdfSearchCount"))$("pdfSearchCount").textContent="พบ 0 ตำแหน่ง";
      if(typeof toast==="function")toast("ไม่พบข้อความนี้ในไฟล์","warn","🔍");
    }else{
      const maxShow=300;
      if(tb)tb.innerHTML=hits.slice(0,maxShow).map(h=>{
        const badge=h.count>1?' <span class="badge">×'+h.count+'</span>':"";
        return '<tr><td class="pg">'+esc(h.loc)+badge+'</td><td class="txt">'+hlPdf(h.line,q,ic)+'</td></tr>';
      }).join("")+(hits.length>maxShow?'<tr><td colspan="2" class="pg">แสดง '+maxShow+' จาก '+hits.length+'</td></tr>':"");
      const total=hits.reduce((s,h)=>s+h.count,0);
      if($("pdfSearchCount"))$("pdfSearchCount").textContent="พบ "+hits.length.toLocaleString()+" บรรทัด · "+total.toLocaleString()+" ครั้ง — น่าจะใช่ไฟล์นี้";
      if(typeof toast==="function")toast("พบ "+hits.length+" ตำแหน่งในไฟล์","ok","🔍");
    }
    if($("pdfSearchRes"))$("pdfSearchRes").style.display="block";
    if($("pdfSearchProg"))$("pdfSearchProg").textContent="";
  }catch(e){
    if($("pdfSearchErr"))$("pdfSearchErr").textContent="ค้นหาไม่สำเร็จ: "+(e&&e.message||e);
    if($("pdfSearchProg"))$("pdfSearchProg").textContent="";
    if(typeof toast==="function")toast("ค้นหาไม่สำเร็จ","bad","⚠️");
  }
  readyPdfSearch();
}
(function(){
  const q=$("pdfSearchQ"), go=$("pdfSearchGo");
  if(q&&q.addEventListener){
    q.addEventListener("input",readyPdfSearch);
    q.addEventListener("keydown",e=>{if(e.key==="Enter"&&go&&!go.disabled){e.preventDefault();runPdfSearch()}});
  }
  if(go&&go.addEventListener)go.addEventListener("click",()=>runPdfSearch());
})();

function clearFile(k){
  delete files[k];
  const f=$("f"+k);if(f)f.value="";
  $("n"+k).textContent="คลิกหรือลากไฟล์มาวาง";
  $("h"+k).textContent="PDF · Word · Excel · รูป · TXT";
  const d=$("d"+k);
  if(d){
    d.classList.remove("has");
    const badge=d.querySelector(".ftype");
    if(badge)badge.remove();
  }
  ready();
}
if($("clrA"))$("clrA").onclick=e=>{e.stopPropagation();clearFile("A")};
if($("clrB"))$("clrB").onclick=e=>{e.stopPropagation();clearFile("B")};
$("resetBtn").onclick=()=>{clearFile("A");clearFile("B");$("res").hidden=true;$("err").textContent="";$("prog").textContent="";R=null;updateSteps()};
(function(){
  const tog=$("optsToggle"),adv=$("optsAdv");
  if(tog&&adv)tog.onclick=()=>{
    const open=adv.classList.toggle("open");
    tog.setAttribute("aria-expanded",open?"true":"false");
    tog.textContent=open?"▴ ซ่อนตัวเลือกเพิ่มเติม":"▾ ตัวเลือกเพิ่มเติม";
  };
})();
const FTYPE_ICON={pdf:"📄",docx:"📝",xlsx:"📊",xls:"📊",csv:"📋",txt:"📃",jpg:"🖼️",jpeg:"🖼️",png:"🖼️",webp:"🖼️"};
function setFile(k,f){
  if(!/\.(pdf|docx|xlsx|xls|csv|txt|jpe?g|png|webp)$/i.test(f.name)){
    $("err").textContent=/\.(doc|ppt|pptx)$/i.test(f.name)?"ไม่รองรับไฟล์ .doc เก่า ให้เปิดแล้วบันทึกเป็น .docx ก่อน":"รองรับเฉพาะ PDF, DOCX, XLSX, XLS, CSV, TXT และรูปภาพ JPG/PNG/WEBP";
    const d=$("d"+k);if(d){d.classList.remove("shake-x");void d.offsetWidth;d.classList.add("shake-x")}
    if(typeof toast==="function")toast("ชนิดไฟล์ไม่รองรับ","bad","⚠️");
    return}
  $("err").textContent="";files[k]=f;
  $("n"+k).textContent=f.name;$("h"+k).textContent=kindName(f)+" · "+(f.size/1024).toFixed(1)+" KB";$("d"+k).classList.add("has");
  const d=$("d"+k);
  if(d){
    let badge=d.querySelector(".ftype");
    if(!badge){badge=document.createElement("span");badge.className="ftype";badge.setAttribute("aria-hidden","true");const tag=d.querySelector(".tag");if(tag)d.insertBefore(badge,tag);else d.prepend(badge)}
    badge.textContent=FTYPE_ICON[ext(f)]||"📎";
    badge.classList.remove("pulse-once");void badge.offsetWidth;badge.classList.add("pulse-once");
    /* spark off */
  }
  if(typeof toast==="function")toast("โหลดไฟล์ "+k+" แล้ว · "+kindName(f),"ok",FTYPE_ICON[ext(f)]||"📎");
  ready();
}
function updateSteps(){
  const s1=$("step1"),s2=$("step2"),s3=$("step3");
  if(!s1)return;
  const hasFiles=!!(files.A&&files.B);
  const hasRes=!$("res").hidden;
  s1.className="step-pill"+(hasFiles||hasRes?" done":" on");
  s2.className="step-pill"+(hasRes?" done":hasFiles?" on":"");
  s3.className="step-pill"+(hasRes?" on":"");
}
function ready(){
  const ok=!!(files.A&&files.B);
  const go=$("go");
  const was=go&&!go.disabled;
  if(go){
    go.disabled=!ok;
    if(ok&&!was){go.classList.remove("ready-pop");void go.offsetWidth;go.classList.add("ready-pop")}
  }
  const hint=$("readyHint");
  if(hint)hint.innerHTML=ok?'พร้อมเปรียบเทียบ — กดปุ่มได้เลย <span class="kbd-hint"><kbd>Ctrl</kbd>+<kbd>Enter</kbd></span>':"เลือกไฟล์ทั้งสองด้านก่อนเปรียบเทียบ";
  updateSteps();
}
if($("go"))$("go").onclick=run;
["minlen","ic","ns","pu","bp","allp","sn","pthr"].forEach(i=>$(i).addEventListener("change",()=>R&&analyze()));
$("copy").onclick=async()=>{
  try{
    await navigator.clipboard.writeText(lastText);
    $("copy").textContent="คัดลอกแล้ว ✓";
    if(typeof toast==="function")toast("คัดลอกผลลัพธ์แล้ว","ok","📋");
  }catch(e){
    $("copy").textContent="คัดลอกไม่ได้";
    if(typeof toast==="function")toast("คัดลอกไม่สำเร็จ","bad","⚠️");
  }
  setTimeout(()=>$("copy").textContent="คัดลอกผลลัพธ์",1500);
};

/* ---------- file parsing ---------- */
const ext=f=>f.name.split(".").pop().toLowerCase();
const kindName=f=>({pdf:"PDF",docx:"Word",xlsx:"Excel",xls:"Excel",csv:"CSV",txt:"ข้อความ",jpg:"รูปภาพ",jpeg:"รูปภาพ",png:"รูปภาพ",webp:"รูปภาพ"})[ext(f)]||"ไฟล์";
async function sha(buf){if(!(window.crypto&&crypto.subtle))return "n/a-"+Math.random();const h=await crypto.subtle.digest("SHA-256",buf);return [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,"0")).join("")}
const cleanLines=t=>t.split(/\r?\n/).map(s=>s.replace(/[ \u00a0]+/g," ").trim()).filter(Boolean);

async function parsePdf(buf,tag){
  const pdf=await pdfjsLib.getDocument({data:buf.slice(0)}).promise,pages=[];
  for(let p=1;p<=pdf.numPages;p++){
    $("prog").textContent="กำลังอ่าน "+tag+" หน้า "+p+" / "+pdf.numPages;
    const tc=await (await pdf.getPage(p)).getTextContent();
    const its=tc.items.filter(it=>it.str&&it.str.trim()).map(it=>({x:it.transform[4],y:it.transform[5],w:it.width||0,h:Math.abs(it.height||it.transform[3])||10,s:it.str}));
    its.sort((a,b)=>b.y-a.y||a.x-b.x);
    const rows=[];
    for(const it of its){const r=rows[rows.length-1];if(r&&Math.abs(r.y-it.y)<=Math.max(2,it.h*0.4))r.a.push(it);else rows.push({y:it.y,a:[it]})}
    const lines=[],boxes=[];
    for(const r of rows){
      r.a.sort((u,v)=>u.x-v.x);let t="",pe=null;
      for(const o of r.a){if(pe!==null&&o.x-pe>o.h*0.2&&!/\s$/.test(t)&&!/^\s/.test(o.s))t+=" ";t+=o.s;pe=o.x+o.w}
      t=t.replace(/\s+/g," ").trim();if(!t)continue;
      lines.push(t);boxes.push([Math.min(...r.a.map(o=>o.x)),Math.min(...r.a.map(o=>o.y-o.h*0.25)),Math.max(...r.a.map(o=>o.x+o.w)),Math.max(...r.a.map(o=>o.y+o.h*0.85))]);
    }
    pages.push({label:"หน้า "+p,lines,boxes,boxSpace:"pdf",pno:p,empty:!lines.length});
  }
  return {pages,pdf};
}
function splitWordPages(lines,perPage){
  perPage=perPage||40;
  if(!lines.length)return [{label:"เอกสาร Word",lines:[],synth:"word"}];
  if(lines.length<=perPage)return [{label:"เอกสาร Word",lines,synth:"word"}];
  const pages=[];
  for(let i=0;i<lines.length;i+=perPage){
    const chunk=lines.slice(i,i+perPage);
    pages.push({label:"ส่วน "+(pages.length+1)+" (บรรทัด "+(i+1)+"–"+(i+chunk.length)+")",lines:chunk,synth:"word"});
  }
  return pages;
}
async function parseFile(f,tag){
  const buf=await f.arrayBuffer(),e=ext(f),hash=await sha(buf);let pages,pdf;
  $("prog").textContent="กำลังอ่าน "+tag+"...";
  if(e==="pdf"){const r=await parsePdf(buf,tag);pages=r.pages;pdf=r.pdf}
  else if(e==="docx"){
    $("prog").textContent="กำลังอ่าน "+tag+" (Word)...";
    const r=await mammoth.extractRawText({arrayBuffer:buf});
    pages=splitWordPages(cleanLines(r.value),42);
    // keep buffer for original-layout preview via docx-preview
    return {hash,pages,pdf,kind:kindName(f),size:f.size,docxBuf:buf.slice(0)};
  }
  else if(e==="xlsx"||e==="xls"||e==="csv"){
    $("prog").textContent="กำลังอ่าน "+tag+" (Excel)...";
    const wb=XLSX.read(buf,{type:"array"});
    pages=wb.SheetNames.map(n=>{
      const ws=wb.Sheets[n],rg=ws["!ref"]?XLSX.utils.decode_range(ws["!ref"]):null,r0=rg?rg.s.r:0,c0=rg?rg.s.c:0,lines=[],nos=[],cells=[];
      XLSX.utils.sheet_to_json(ws,{header:1,raw:false,defval:""}).forEach((r,ri)=>{
        const cs=r.map(c=>String(c==null?"":c).replace(/\s+/g," ").trim());
        const nonempty=cs.filter(Boolean);
        if(!nonempty.length)return;
        lines.push(nonempty.join(" "));nos.push(r0+ri+1);cells.push(cs.slice());
        if(nonempty.length>1){
          cs.forEach(cell=>{
            if(!cell)return;
            lines.push(cell);nos.push(r0+ri+1);cells.push([cell]);
          });
        }
      });
      return {label:"ชีต "+n,lines,nos,cells,c0,unitName:"แถว",synth:"excel",sheetName:n};
    });
    return {hash,pages,pdf,kind:kindName(f),size:f.size,xlsxWb:wb};
  }else if(/^(jpe?g|png|webp)$/.test(e))pages=[{label:"รูปภาพ",lines:[],empty:true,blob:f}];
  else pages=[{label:"ข้อความ",lines:cleanLines(new TextDecoder().decode(buf)),synth:"text"}];
  return {hash,pages,pdf,kind:kindName(f),size:f.size};
}
async function get(k,tag){const f=files[k];if(!cache.has(f))cache.set(f,await parseFile(f,tag));return cache.get(f)}

let RM=false;
(function(){
  const on=!(window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches);
  RM=!on;document.documentElement.classList.toggle("noanim",!on);
  document.addEventListener("pointerdown",e=>{
    const t=e.target.closest&&e.target.closest("button");if(!t||t.disabled||RM)return;
    const r=t.getBoundingClientRect();t.style.setProperty("--rx",(e.clientX-r.left)+"px");t.style.setProperty("--ry",(e.clientY-r.top)+"px");
    t.classList.remove("rip");void t.offsetWidth;t.classList.add("rip");
  });
})();
function confetti(host,big){
  if(RM||!host)return;
  const cv=document.createElement("canvas"),dpr=window.devicePixelRatio||1,W=host.clientWidth||320,H=host.clientHeight||180;
  cv.width=W*dpr;cv.height=H*dpr;cv.style.cssText="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5";
  host.style.position=host.style.position||"relative";
  host.appendChild(cv);const cx=cv.getContext("2d");cx.scale(dpr,dpr);
  const cols=["#facc15","#22c55e","#3b82f6","#a855f7","#f97316","#ec4899","#38bdf8","#fb7185"];
  const n=big?140:80,ox=W*0.5,oy=H*0.28;
  const ps=Array.from({length:n},()=>{
    const a=-Math.PI/2+(Math.random()-.5)*2.6,v=5+Math.random()*(big?10:7);
    return {x:ox+(Math.random()-0.5)*40,y:oy,vx:Math.cos(a)*v,vy:Math.sin(a)*v,r:Math.random()*6.28,vr:(Math.random()-.5)*.5,w:4+Math.random()*6,h:3+Math.random()*5,c:cols[(Math.random()*cols.length)|0],shape:Math.random()>.6?1:0};
  });
  const t0=performance.now(),dur=big?2400:1900;
  const step=now=>{
    const k=(now-t0)/dur;cx.clearRect(0,0,W,H);
    for(const p of ps){
      p.vy+=.24;p.vx*=.991;p.x+=p.vx;p.y+=p.vy;p.r+=p.vr;
      cx.save();cx.globalAlpha=Math.max(0,1-k);cx.translate(p.x,p.y);cx.rotate(p.r);cx.fillStyle=p.c;
      if(p.shape){cx.beginPath();cx.moveTo(0,-p.h);cx.lineTo(p.w/2,p.h/2);cx.lineTo(-p.w/2,p.h/2);cx.closePath();cx.fill()}
      else cx.fillRect(-p.w/2,-p.h/2,p.w,p.h);
      cx.restore();
    }
    if(k<1)requestAnimationFrame(step);else cv.remove();
  };
  requestAnimationFrame(step);
}
function animateStats(){
  document.querySelectorAll("#sumCard .g-fg").forEach(c=>{c.style.strokeDashoffset=(263.9*(1-Math.min(100,parseFloat(c.dataset.v||0))/100)).toFixed(1)});
  if(RM)return;
  document.querySelectorAll("#sumCard .n").forEach(el=>{
    const orig=el.textContent;if(!/\d/.test(orig))return;
    const t0=performance.now(),dur=1000,re=/\d[\d,]*\.?\d*/g;
    const step=now=>{
      const k=Math.min(1,(now-t0)/dur),e=1-Math.pow(1-k,3);
      el.textContent=k>=1?orig:orig.replace(re,m=>{const dec=(m.split(".")[1]||"").length,v=parseFloat(m.replace(/,/g,""))*e;return m.includes(",")?v.toLocaleString("en-US",{minimumFractionDigits:dec,maximumFractionDigits:dec}):v.toFixed(dec)});
      if(k<1)requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
/* ---------- normalisation, streams, matching ---------- */
const getOpt=()=>{
  const thorough=$("thorough")?$("thorough").checked:true;
  let L=Math.max(1,Math.round(+$("minlen").value)||4);
  // โหมดแม่นยำสูงสุด: เทียบทีละตัวอักษร
  if(thorough)L=1;
  return {
    ic:$("ic")?$("ic").checked:true,
    ns:$("ns")?$("ns").checked:true,
    pu:$("pu")?$("pu").checked:false,
    sn:$("sn")?$("sn").checked:false,
    thorough,L
  };
};
function normLine(t,o){
  const out=[],map=[],isD=c=>c!==undefined&&/[0-9\u0e50-\u0e59]/.test(c);
  for(let k=0;k<t.length;k++){
    let c=t[k];
    if(/[\u200b-\u200d\ufeff\u00ad]/.test(c))continue;
    if(/\s/.test(c)){if(o.ns)continue;c=" "}
    else{
      if(o.pu){
        if(c==="."){if(!(isD(t[k-1])&&isD(t[k+1])))continue}
        else if(c===","){continue}
        else if(!/[\p{L}\p{N}\p{M}]/u.test(c))continue;
      }
      c=c.normalize("NFKC");
    }
    if(o.ic)c=c.toLowerCase();
    c=c.replace(/[\u0e50-\u0e59]/g,d=>String.fromCharCode(d.charCodeAt(0)-0x0e50+48));
    for(let u=0;u<c.length;u++){
      const ch=c[u];
      if(ch===" "&&(out.length===0||out[out.length-1]===" "))continue;
      out.push(ch);map.push(k);
    }
  }
  for(let q=1;q<out.length;q++){if(out[q-1]==="\u0e4d"&&/[\u0e48-\u0e4b]/.test(out[q])){const x=out[q];out[q]=out[q-1];out[q-1]=x}}
  if(out.length&&out[out.length-1]===" "){out.pop();map.pop()}
  return {n:out,map};
}
function buildStream(doc,o){
  const lines=[],S=[],lineAt=[],origAt=[],pOff=[],pageLines=[];
  doc.pages.forEach((p,pi)=>{
    pOff.push(S.length);pageLines.push([]);
    p.lines.forEach((raw,li)=>{
      const t=raw.normalize("NFC"),{n,map}=normLine(t,o),gi=lines.length;
      if(!o.ns&&n.length&&S.length){S.push(" ");lineAt.push(Math.max(0,gi-1));origAt.push(1e9)}
      const start=S.length;
      for(let q=0;q<n.length;q++){S.push(n[q]);lineAt.push(gi);origAt.push(map[q])}
      lines.push({pi,li,t,start,end:S.length,len:n.length});
      pageLines[pi].push(gi);
    });
  });
  pOff.push(S.length);
  return {S:S.join(""),lineAt:Int32Array.from(lineAt),origAt:Int32Array.from(origAt),lines,pOff,pageLines,pages:doc.pages};
}
function pageAt(st,pos){let lo=0,hi=st.pages.length-1;while(lo<hi){const m=(lo+hi+1)>>1;if(st.pOff[m]<=pos)lo=m;else hi=m-1}return lo}
function splitPieces(st,s,e){const out=[];let pos=s;while(pos<e){const pi=pageAt(st,pos),end=Math.min(e,st.pOff[pi+1]);if(end<=pos){out.push({pi,s:pos,e});break}out.push({pi,s:pos,e:end});pos=end}return out}
function unionLen(iv){if(!iv||!iv.length)return 0;iv.sort((a,b)=>a[0]-b[0]);let tot=0,cs=iv[0][0],ce=iv[0][1];for(let t=1;t<iv.length;t++){if(iv[t][0]<=ce){if(iv[t][1]>ce)ce=iv[t][1]}else{tot+=ce-cs;cs=iv[t][0];ce=iv[t][1]}}return tot+ce-cs}
function findMatches(SA,SB,k){
  const nA=SA.length,nB=SB.length,res=[];
  if(nA<k||nB<k)return res;
  const P=1000003;let P2=1;for(let t=0;t<k;t++)P2=Math.imul(P2,P);
  const hB=new Int32Array(nB-k+1);let h=0;
  for(let t=0;t<k;t++)h=(Math.imul(h,P)+SB.charCodeAt(t))|0;hB[0]=h;
  for(let p=1;p<=nB-k;p++){h=(Math.imul(h,P)+SB.charCodeAt(p+k-1)-Math.imul(SB.charCodeAt(p-1),P2))|0;hB[p]=h}
  const head=new Map(),next=new Int32Array(hB.length).fill(-1);
  for(let p=0;p<hB.length;p++){const v=head.get(hB[p]);next[p]=v===undefined?-1:v;head.set(hB[p],p)}
  const lastEnd=new Map();h=0;
  for(let t=0;t<k;t++)h=(Math.imul(h,P)+SA.charCodeAt(t))|0;
  for(let i=0;i<=nA-k;i++){
    if(i>0)h=(Math.imul(h,P)+SA.charCodeAt(i+k-1)-Math.imul(SA.charCodeAt(i-1),P2))|0;
    let j=head.get(h),cnt=0;
    while(j!==undefined&&j!==-1&&cnt++<200){
      const d=i-j,le=lastEnd.get(d);
      if(le===undefined||le<=i){
        let t=0;while(t<k&&SA.charCodeAt(i+t)===SB.charCodeAt(j+t))t++;
        if(t===k){let len=k;while(i+len<nA&&j+len<nB&&SA.charCodeAt(i+len)===SB.charCodeAt(j+len))len++;res.push({i,j,len});lastEnd.set(d,i+len)}
      }
      j=next[j];
    }
  }
  return res;
}

function normToken(w,o){
  if(!w)return "";
  w=String(w).normalize("NFKC");
  if(o&&o.ic)w=w.toLowerCase();
  // เลขไทย ->  عربی, ตัดคอมมาในตัวเลข
  w=w.replace(/[\u0e50-\u0e59]/g,c=>String(c.charCodeAt(0)-0x0e50));
  if(/^[\d,.]+$/.test(w))w=w.replace(/,/g,"");
  // ตัด zero-width
  w=w.replace(/[\u200b-\u200d\ufeff]/g,"");
  return w;
}
function tokenizeStream(S,o){
  const out=[];
  const re=/[\p{L}\p{N}\p{M}]+/gu;
  let m;
  while((m=re.exec(S))){
    const raw=m[0], w=normToken(raw,o);
    if(w.length)out.push({i:m.index,len:raw.length,w:w,raw:raw});
  }
  return out;
}
function findWordMatches(SA,SB,minChars,o){
  minChars=Math.max(1,minChars||1);
  o=o||getOpt();
  const res=[];
  const a=tokenizeStream(SA,o), b=tokenizeStream(SB,o);
  if(!a.length||!b.length)return res;
  // index B by normalized token
  const map=new Map();
  for(let j=0;j<b.length;j++){
    const w=b[j].w;
    if(w.length<minChars)continue;
    if(!map.has(w))map.set(w,[]);
    map.get(w).push(j);
  }
  const usedB=new Uint8Array(b.length);
  for(let i=0;i<a.length;i++){
    if(a[i].w.length<minChars)continue;
    const hits=map.get(a[i].w);
    if(!hits)continue;
    for(let h=0;h<hits.length;h++){
      const j0=hits[h];
      if(usedB[j0])continue;
      // ขยายช่วงคำต่อเนื่องที่ตรงกัน
      let ii=i,jj=j0;
      while(ii<a.length&&jj<b.length&&!usedB[jj]&&a[ii].w===b[jj].w){
        usedB[jj]=1;ii++;jj++;
      }
      const i0=a[i].i, i1=a[ii-1].i+a[ii-1].len;
      const j1=b[jj-1].i+b[jj-1].len;
      const len=i1-i0;
      if(len>=minChars)res.push({i:i0,j:b[j0].i,len:len});
      break;
    }
  }
  return res;
}
/** คำ/ค่าที่อยู่ในฝั่งเดียว — ใช้จับ “คำที่ผิด/ขาด” */
function tokenDiffLists(SA,SB,o){
  o=o||getOpt();
  const a=tokenizeStream(SA,o), b=tokenizeStream(SB,o);
  const count=arr=>{
    const m=new Map();
    for(const t of arr){
      if(t.w.length<1)continue;
      const c=m.get(t.w)||{n:0,samples:[]};
      c.n++;
      if(c.samples.length<3)c.samples.push(t);
      m.set(t.w,c);
    }
    return m;
  };
  const CA=count(a), CB=count(b);
  const onlyA=[], onlyB=[];
  CA.forEach((va,w)=>{
    const vb=CB.get(w);
    const nb=vb?vb.n:0;
    if(va.n>nb){
      const miss=va.n-nb;
      for(let k=0;k<miss&&k<va.samples.length;k++){
        const t=va.samples[k];
        onlyA.push({w:w,raw:t.raw,i:t.i,len:t.len});
      }
    }
  });
  CB.forEach((vb,w)=>{
    const va=CA.get(w);
    const na=va?va.n:0;
    if(vb.n>na){
      const miss=vb.n-na;
      for(let k=0;k<miss&&k<vb.samples.length;k++){
        const t=vb.samples[k];
        onlyB.push({w:w,raw:t.raw,i:t.i,len:t.len});
      }
    }
  });
  return {onlyA,onlyB,tokA:a,tokB:b};
}
/** ทำเครื่องหมาย coverage จากโทเคนที่จับคู่ได้ */
function markTokenCoverage(covA,covB,SA,SB,o){
  const a=tokenizeStream(SA,o), b=tokenizeStream(SB,o);
  const map=new Map();
  for(let j=0;j<b.length;j++){
    if(!map.has(b[j].w))map.set(b[j].w,[]);
    map.get(b[j].w).push(j);
  }
  const used=new Uint8Array(b.length);
  for(let i=0;i<a.length;i++){
    const hits=map.get(a[i].w);
    if(!hits)continue;
    for(const j of hits){
      if(used[j])continue;
      used[j]=1;
      covA.fill(1,a[i].i,a[i].i+a[i].len);
      covB.fill(1,b[j].i,b[j].i+b[j].len);
      break;
    }
  }
}
/** เทียบตัวอักษรทีละตัวแบบ multiset — แม่นยำสูงสุด */
function markCharCoverage(covA,covB,SA,SB){
  if(!SA||!SB||!SA.length||!SB.length)return;
  const pos=new Map();
  for(let j=0;j<SB.length;j++){
    const c=SB[j];
    let arr=pos.get(c);
    if(!arr){arr=[];pos.set(c,arr)}
    arr.push(j);
  }
  const cursor=new Map();
  for(let i=0;i<SA.length;i++){
    const c=SA[i];
    const arr=pos.get(c);
    if(!arr)continue;
    const k=cursor.get(c)||0;
    if(k>=arr.length)continue;
    covA[i]=1;
    covB[arr[k]]=1;
    cursor.set(c,k+1);
  }
}
/** สร้างช่วงต่อเนื่องจาก coverage bitmap */
function segsFromCoverage(covA,covB,SA,SB,minLen){
  minLen=Math.max(1,minLen||1);
  const segs=[];
  let i=0;
  while(i<covA.length){
    if(!covA[i]){i++;continue}
    const i0=i;
    while(i<covA.length&&covA[i])i++;
    const la=i-i0;
    if(la<minLen)continue;
    // หาช่วง B ที่สอดคล้องแบบ greedy จากจุดใกล้เคียง
    // ใช้ substring match ของช่วงนี้ใน B
    const piece=SA.substring(i0,i);
    let j=SB.indexOf(piece);
    if(j<0){
      // หา prefix ที่ยาวสุดใน B
      let bestJ=-1,bestL=0;
      for(let t=0;t<SB.length;t++){
        if(SB[t]!==SA[i0])continue;
        let L=0;while(L<la&&t+L<SB.length&&SA[i0+L]===SB[t+L])L++;
        if(L>bestL){bestL=L;bestJ=t}
      }
      if(bestJ>=0&&bestL>=minLen)segs.push({i:i0,j:bestJ,la:bestL,lb:bestL});
    }else{
      segs.push({i:i0,j:j,la:la,lb:la});
    }
  }
  return segs;
}


function mergeFuzzy(ms,SA,SB){
  ms.sort((x,y)=>x.i-y.i||x.j-y.j);const res=[];
  for(const m of ms){
    let done=false;
    for(let t=res.length-1;t>=0&&t>=res.length-8;t--){
      const r=res[t],gA=m.i-(r.i+r.la),gB=m.j-(r.j+r.lb);
      if(gA<0||gB<0||gA>4||gB>4)continue;
      if(/\d/.test(SA.substr(r.i+r.la,gA))||/\d/.test(SB.substr(r.j+r.lb,gB)))continue;
      r.la=m.i+m.len-r.i;r.lb=m.j+m.len-r.j;done=true;break;
    }
    if(!done)res.push({i:m.i,j:m.j,la:m.len,lb:m.len});
  }
  return res;
}
const lineNo=(st,gi)=>{const L=st.lines[gi],p=st.pages[L.pi];return {label:p.label,unit:p.unitName||"บรรทัด",no:p.nos?p.nos[L.li]:L.li+1}};
function locRange(st,s,e){
  const g1=st.lineAt[s],g2=st.lineAt[Math.max(s,e-1)],a=lineNo(st,g1),b=lineNo(st,g2);
  if(g1===g2)return a.label+" "+a.unit+" "+a.no;
  if(a.label===b.label)return a.label+" "+a.unit+" "+a.no+"–"+b.no;
  return a.label+" "+a.unit+" "+a.no+" – "+b.label+" "+b.unit+" "+b.no;
}
function segText(st,s,e){
  const g1=st.lineAt[s],g2=st.lineAt[Math.max(s,e-1)],o1=Math.min(st.origAt[s],st.lines[g1].t.length),o2=st.origAt[Math.max(s,e-1)];
  let t;
  if(g1===g2)t=st.lines[g1].t.slice(o1,o2+1);
  else{let tot=st.lines[g1].t.length-o1;const parts=[st.lines[g1].t.slice(o1)];for(let g=g1+1;g<g2&&tot<200;g++){parts.push(st.lines[g].t);tot+=st.lines[g].t.length}if(tot<200)parts.push(st.lines[g2].t.slice(0,o2+1));t=parts.join(" ")}
  if(!t)t=st.S.substr(s,Math.min(e-s,80));
  return t.length>180?t.slice(0,180)+"…":t;
}
function lineRuns(st,cov,gi){
  const L=st.lines[gi],runs=[];let cnt=0,a=-1,b=-1,prev=-2;
  for(let q=L.start;q<L.end;q++){
    if(cov[q]){cnt++;const o=st.origAt[q];if(a>=0&&prev===q-1){b=o+1}else{if(a>=0)runs.push([a,b]);a=o;b=o+1}prev=q}
  }
  if(a>=0)runs.push([a,b]);
  return {runs,frac:L.len?cnt/L.len:0};
}
function markedHtml2(t,ry,rt){
  const tag=new Uint8Array(t.length);
  for(const [a,b] of rt||[])tag.fill(2,a,b);
  for(const [a,b] of ry||[])tag.fill(1,a,b);
  let h="",i=0;
  while(i<t.length){let j=i;while(j<t.length&&tag[j]===tag[i])j++;const seg=show(t.slice(i,j));h+=tag[i]===1?"<mark>"+seg+"</mark>":tag[i]===2?'<mark class="t">'+seg+"</mark>":seg;i=j}
  return h;
}
const markedHtml=(t,runs)=>{let h="",p=0;for(const [a,b] of runs){h+=show(t.slice(p,a))+"<mark>"+show(t.slice(a,b))+"</mark>";p=b}return h+show(t.slice(p))};

/* ---------- OCR: Claude (when available) or Tesseract in the browser ---------- */
let SAMPLE=null,ocrBusy=false,ocrCtl=null,ocrMsg="",ocrEngPref="";
if(window.claude&&claude.use)claude.use("sample").then(s=>{SAMPLE=s;if(R&&!ocrBusy)renderOcr()}).catch(()=>{});
const OCR_PROMPT="This image is a scanned document page (Thai and/or English). Transcribe ALL text exactly as printed, character by character, in reading order, one visual line per output line. For tables, output each row as one line with columns separated by a TAB character. Do not translate, summarize, correct, or guess; keep numbers exactly as shown. No commentary, no markdown, no code fences. If the page has no readable text, reply exactly [EMPTY].";
const ocrDocs=()=>[["ไฟล์ A",R.A],["ไฟล์ B",R.B]];
const ENG_NOTE={claude:"ใช้ Claude อ่านภาพ: แม่นกว่า โดยเฉพาะภาษาไทย แต่ภาพหน้านั้นจะถูกส่งให้ Claude และใช้โควตาของคุณ 1 ครั้งต่อหน้า",
  tess:"อ่านในเบราว์เซอร์ด้วย Tesseract: ฟรี ภาพไม่ออกจากเครื่อง ใช้ได้ทุกที่ แต่ครั้งแรกต้องต่อเน็ตเพื่อโหลดโมเดลไทย+อังกฤษ (ประมาณ 15 MB) ความแม่นต่ำกว่าและมักแทรกช่องว่างในภาษาไทย แนะนำให้ติ๊ก \"ไม่สนช่องว่าง\""};
function renderOcr(){
  const c=$("ocrCard"),ds=ocrDocs();
  const todo=ds.map(([n,d])=>[n,d.pages.filter(p=>p.empty).length]).filter(x=>x[1]);
  const used=ds.some(([,d])=>d.pages.some(p=>p.ocr));
  let h="";
  if(todo.length)h+='<div class="verdict v-warn">พบหน้าที่ไม่มีข้อความ (น่าจะเป็นรูปสแกน)<small>'+todo.map(x=>x[0]+": "+x[1]+" หน้า").join(" · ")+'</small></div>'
    +'<div class="opts"><label class="row">ตัวอ่าน OCR <select id="ocrEng">'+(SAMPLE?'<option value="claude">Claude (แม่นกว่า)</option>':'')+'<option value="tess">ในเบราว์เซอร์ (Tesseract)</option></select></label><button id="ocrGo">อ่านด้วย OCR</button></div><div class="pg" id="ocrNote" style="margin-top:8px"></div>';
  if(used)h+='<div class="pg" style="margin-top:10px">หมายเหตุ: หน้าที่ติดป้าย (OCR) ถูกอ่านจากภาพ อาจมีตัวอักษรคลาดเคลื่อน จึงอาจทำให้ข้อมูลที่ซ้ำกันจริงถูกมองว่าไม่ซ้ำ ควรตรวจผลสำคัญด้วยตาอีกครั้ง</div>';
  if(ocrMsg)h+='<div class="pg" style="margin-top:10px">'+esc(ocrMsg)+'</div>';
  c.innerHTML=h;c.hidden=!h;
  const sel=$("ocrEng");
  if(sel){
    if(ocrEngPref&&[...sel.options].some(o=>o.value===ocrEngPref))sel.value=ocrEngPref;
    const upd=()=>{ocrEngPref=sel.value;$("ocrNote").textContent=ENG_NOTE[sel.value]};
    sel.onchange=upd;upd();$("ocrGo").onclick=ocrRun;
  }
}
async function renderPage(pdf,n,size){
  const pg=await pdf.getPage(n),v1=pg.getViewport({scale:1}),v=pg.getViewport({scale:(size||1600)/Math.max(v1.width,v1.height)});
  const cv=document.createElement("canvas");cv.width=Math.ceil(v.width);cv.height=Math.ceil(v.height);
  const cx=cv.getContext("2d");cx.fillStyle="#fff";cx.fillRect(0,0,cv.width,cv.height);
  await pg.render({canvasContext:cx,viewport:v}).promise;
  return await new Promise(r=>cv.toBlob(r,"image/jpeg",0.92));
}
function loadScript(src){return new Promise((ok,no)=>{const s=document.createElement("script");s.src=src;s.onload=ok;s.onerror=()=>no({code:"load",message:"โหลดสคริปต์ OCR ไม่ได้"});document.head.appendChild(s)})}
function ocrErr(e,eng){
  const m={not_granted:"คุณไม่ได้อนุญาตให้ Claude อ่านภาพ",rate_limited:"ใช้งานถี่เกินไป รอสักครู่แล้วกดใหม่ (ผลที่อ่านได้แล้วยังอยู่)",cancelled:"หยุดแล้ว ผลที่อ่านได้แล้วยังอยู่ กดอ่านต่อได้",images_unavailable:"มุมมองนี้ส่งภาพให้ Claude ไม่ได้ ลองเลือกตัวอ่านแบบ Tesseract",image_rejected:"ภาพนี้ใช้ไม่ได้ (ขนาดหรือชนิดไฟล์ไม่รองรับ)"};
  if(e&&m[e.code])return m[e.code];
  const t=String((e&&(e.message||e.code))||e);
  return eng==="tess"?"OCR ในเบราว์เซอร์ใช้ไม่ได้: "+t+" (ถ้าเปิดในหน้าที่โฮสต์ไว้ เครือข่ายอาจถูกจำกัด ให้ดาวน์โหลดไฟล์ HTML ไปเปิดในเครื่องแทน)":"OCR ไม่สำเร็จ: "+t;
}
async function ocrRun(){
  const jobs=[];ocrDocs().forEach(([n,d])=>d.pages.forEach(p=>{if(p.empty)jobs.push({n,d,p})}));
  if(!jobs.length)return;
  const eng=$("ocrEng")?$("ocrEng").value:"tess";ocrEngPref=eng;
  const c=$("ocrCard");ocrBusy=true;ocrMsg="";ocrCtl=new AbortController();
  c.innerHTML='<div id="ocrP">กำลังเริ่ม...</div><div class="meter"><i id="ocrBar" style="width:0%"></i></div><div style="margin-top:10px"><button class="sec" id="ocrStop">หยุด</button></div>';
  $("ocrStop").onclick=()=>ocrCtl.abort();
  let worker=null,base="";
  const setP=t=>{const el=$("ocrP");if(el)el.textContent=t};
  try{
    if(eng==="claude"){
      const lim=await SAMPLE.limits().catch(()=>null);
      if(!lim||!lim.images)throw {code:"images_unavailable"};
    }else{
      setP("กำลังเตรียม OCR ในเบราว์เซอร์ (ครั้งแรกจะโหลดโมเดลภาษา อาจใช้เวลาสักครู่)...");
      if(!window.Tesseract)await loadScript("https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js");
      worker=await Tesseract.createWorker("tha+eng",1,{logger:m=>{if(m&&m.status)setP((base||"กำลังเตรียมโมเดล")+" · "+m.status+" "+Math.round((m.progress||0)*100)+"%")}});
    }
    for(let i=0;i<jobs.length;i++){
      if(ocrCtl.signal.aborted)throw {code:"cancelled"};
      const {n,d,p}=jobs[i];
      base="OCR "+(i+1)+" / "+jobs.length+" ("+n+" "+p.label+")";
      setP(base);$("ocrBar").style.width=(i/jobs.length*100)+"%";
      const blob=p.blob||await renderPage(d.pdf,p.pno,eng==="tess"?2200:1600);
      try{const bm=await createImageBitmap(blob);p.iw=bm.width;p.ih=bm.height;if(bm.close)bm.close()}catch(_){}
      let t,tl=null;
      if(eng==="claude"){
        const r=await SAMPLE(OCR_PROMPT,{images:blob,signal:ocrCtl.signal});
        t=r.text.replace(/```[a-z]*\n?/gi,"").trim();
        if(/^\[EMPTY\]$/i.test(t))t="";
      }else{
        const r=await worker.recognize(blob);
        const fx=x=>x.replace(/(?<=[\u0E00-\u0E7F])[ \t]+(?=[\u0E00-\u0E7F])/g,"");
        const ls=(r.data.lines||[]).map(l=>({t:fx((l.text||"").replace(/\s+/g," ").trim()),b:l.bbox})).filter(l=>l.t&&l.b);
        if(ls.length){tl=ls;t=ls.map(l=>l.t).join("\n")}else t=fx(r.data.text||"");
      }
      p.lines=cleanLines(t);
      if(tl&&p.lines.length===tl.length&&p.iw){p.boxes=tl.map(l=>[l.b.x0,l.b.y0,l.b.x1,l.b.y1]);p.boxSpace="img"}else p.boxes=null;
      p.ocr=true;p.empty=false;p.label=p.label.replace(/ \(OCR\)$/,"")+" (OCR)";
    }
  }catch(e){ocrMsg=ocrErr(e,eng)}
  if(worker)try{await worker.terminate()}catch(_){}
  ocrBusy=false;ocrCtl=null;analyze();
}

function setScan(pct,title,step){
  const panel=$("scanPanel");if(!panel)return;
  panel.classList.add("on");
  if(title)$("scanTitle").textContent=title;
  $("scanPct").textContent=Math.round(pct)+"%";
  $("scanBar").style.width=Math.max(0,Math.min(100,pct))+"%";
  for(let i=1;i<=4;i++){
    const el=$("ss"+i);if(!el)continue;
    el.classList.remove("on","done");
    if(i<step)el.classList.add("done");
    else if(i===step)el.classList.add("on");
  }
}
function hideScan(){const p=$("scanPanel");if(p)p.classList.remove("on")}
async function run(){ocrMsg="";
  $("err").textContent="";$("go").disabled=true;$("prog").textContent="";
  ["A","B"].forEach(k=>{const d=$("d"+k);if(d&&files[k])d.classList.add("scanning")});
  try{
    setScan(5,"เริ่มสแกนไฟล์...",1);
    await new Promise(r=>setTimeout(r,80));
    setScan(15,"กำลังอ่านไฟล์ A...",1);
    const A=await get("A","ไฟล์ A");
    setScan(40,"อ่านไฟล์ A เสร็จ · กำลังอ่านไฟล์ B...",2);
    const B=await get("B","ไฟล์ B");
    setScan(65,"กำลังหาข้อความที่ซ้ำกัน...",3);
    R={A,B};
    await new Promise(r=>setTimeout(r,60));
    setScan(88,"กำลังสรุปผล...",4);
    $("prog").textContent="";
    analyze();
    setScan(100,"เสร็จแล้ว",5);
    setTimeout(hideScan,700);
  }catch(e){hideScan();$("prog").textContent="";$("err").textContent="อ่านไฟล์ไม่สำเร็จ: "+e.message}
  ["A","B"].forEach(k=>{const d=$("d"+k);if(d)d.classList.remove("scanning")});
  ready();
}
function analyze(){compare();$("res").hidden=false;const rs=$("res");rs.classList.remove("anim");void rs.offsetWidth;rs.classList.add("anim");renderOcr();renderTab();showPair(0);updateSteps();try{requestAnimationFrame(()=>$("sumCard").scrollIntoView({behavior:"smooth",block:"start"}))}catch(e){}}
const ICON_OK='<svg class="vi" viewBox="0 0 40 40"><circle pathLength="100" cx="20" cy="20" r="17"/><path pathLength="100" d="M12 21l6 6 11-13"/></svg>';
const ICON_WARN='<svg class="vi" viewBox="0 0 40 40"><path pathLength="100" d="M20 5L37 34H3z"/><path pathLength="100" d="M20 15v9M20 29v.5"/></svg>';
const ICON_BAD='<svg class="vi" viewBox="0 0 40 40"><circle pathLength="100" cx="20" cy="20" r="17"/><path pathLength="100" d="M13 13l14 14M27 13L13 27"/></svg>';
const statHtml=a=>a.map(([n,l])=>'<div class="stat"><div class="n">'+n+'</div><div class="l">'+l+'</div></div>').join("");
let tabsDef=[],rowsFn=null;
let SHOWT=true,STA=null,STB=null,covA=null,covB=null,PIVA=new Map(),PIVB=new Map(),PCOV=null,SEGS=[],PAIRS=[],VA=null,VB=null,curPair=0,viewTok=0,PIDX=new Map();

/* ---------- two-file comparison ---------- */
function compare(){
  const A=R.A,B=R.B,o=getOpt(),sameKind=A.kind===B.kind,sameBytes=A.hash===B.hash;
  const useOcr=A.pages.some(p=>p.ocr)||B.pages.some(p=>p.ocr);
  const sa=buildStream(A,o),sb=buildStream(B,o);STA=sa;STB=sb;VA=A;VB=B;
  const crossKind=A.kind!==B.kind;
  const excelSide=/excel|csv/i.test(String(A.kind))||/excel|csv/i.test(String(B.kind));
  let k=o.L|0;
  if(o.thorough)k=1;
  else if(crossKind&&excelSide)k=Math.min(k,2);
  if(useOcr&&!o.thorough)k=Math.max(2,Math.min(k,Math.max(2,Math.floor((o.L||4)/2))));
  k=Math.max(1,k);
  let ms=findMatches(sa.S,sb.S,k);
  // คำ + ตัวอักษร เสริมเสมอเมื่อ thorough หรือข้ามชนิด
  if(o.thorough||crossKind){
    const extra=findWordMatches(sa.S,sb.S,1,o);
    if(extra&&extra.length)ms=ms.concat(extra);
  }
    let segs=useOcr?mergeFuzzy(ms,sa.S,sb.S):ms.map(m=>({i:m.i,j:m.j,la:m.len,lb:m.len||m.len}));
  // รวม lb ถ้ามี
  segs=segs.map(m=>({i:m.i,j:m.j,la:m.la||m.len,lb:m.lb||m.len||m.la||m.len}));
  const minKeep=o.thorough?1:Math.max(1,o.L);
  segs=segs.filter(x=>x.la>=minKeep&&!(o.sn&&/^\d+$/.test(sa.S.substr(x.i,x.la))));
  // ตัดช่วงซ้ำซ้อน (เหลือชิ้นยาวสุดก่อน)
  segs.sort((a,b)=>a.i-b.i||b.la-a.la);
  const dedup=[];
  let lastA=-1,lastB=-1;
  for(const x of segs){
    if(x.i+x.la<=lastA&&x.j+x.lb<=lastB)continue;
    if(x.i<lastA&&x.j<lastB&&x.i+x.la<=lastA+3)continue;
    dedup.push(x);
    lastA=Math.max(lastA,x.i+x.la);lastB=Math.max(lastB,x.j+x.lb);
  }
  segs=dedup;
const nA=sa.S.length,nB=sb.S.length;
  const segsAll=segs;
  // text that repeats in many places (page headers, chapter templates) is not real duplicated content
  let bpSegs=[],dropSegs=[];
  if($("bp").checked&&segs.length){
    const dA=new Int32Array(nA+1),dB=new Int32Array(nB+1);
    for(const x of segs){dA[x.i]++;dA[x.i+x.la]--;dB[x.j]++;dB[x.j+x.lb]--}
    const multA=new Int32Array(nA),multB=new Int32Array(nB);
    let m=0;for(let q=0;q<nA;q++){m+=dA[q];multA[q]=m}
    m=0;for(let q=0;q<nB;q++){m+=dB[q];multB[q]=m}
    const keep=[];
    for(const x of segs){
      let t0=0,cur=null;
      for(let t=0;t<=x.la;t++){
        let g=null;
        if(t<x.la){const u=Math.min(x.lb-1,Math.floor(t*x.lb/x.la));g=(multA[x.i+t]<3&&multB[x.j+u]<3)}
        if(g!==cur){
          if(cur!==null){
            const u0=Math.round(t0*x.lb/x.la),u1=Math.round(t*x.lb/x.la),r={i:x.i+t0,j:x.j+u0,la:t-t0,lb:Math.max(1,u1-u0)};
            if(cur&&r.la>=o.L)keep.push(r);else{dropSegs.push(r);if(!cur)bpSegs.push(r)}
          }
          cur=g;t0=t;
        }
      }
    }
    segs=keep;
  }
  const rawCovA=new Uint8Array(nA),rawCovB=new Uint8Array(nB);
  for(const x of segsAll){rawCovA.fill(1,x.i,x.i+x.la);rawCovB.fill(1,x.j,x.j+x.lb)}
  // จับคำทีละคำ
  markTokenCoverage(rawCovA,rawCovB,sa.S,sb.S,o);
  // เทียบทีละตัวอักษร (แม่นยำสูงสุด)
  if(o.thorough||crossKind){
    markCharCoverage(rawCovA,rawCovB,sa.S,sb.S);
    const charSegs=segsFromCoverage(rawCovA,rawCovB,sa.S,sb.S,1);
    if(charSegs.length){
      for(const x of charSegs)segs.push(x);
      // รวม segs ใหม่ไม่ให้ซ้ำซ้อนมาก
      segs.sort((a,b)=>a.i-b.i||b.la-a.la);
      const u=[];let la=-1,lb=-1;
      for(const x of segs){
        if(x.i+x.la<=la&&x.j+(x.lb||x.la)<=lb)continue;
        u.push(x);la=Math.max(la,x.i+x.la);lb=Math.max(lb,x.j+(x.lb||x.la));
      }
      segs=u;
      SEGS=segs; // will reassign later too - safe intermediate
    }
  }
  covA=new Uint8Array(nA);covB=new Uint8Array(nB);
  for(const x of segs){covA.fill(1,x.i,x.i+x.la);covB.fill(1,x.j,x.j+x.lb)}
  markTokenCoverage(covA,covB,sa.S,sb.S,o);
  if(o.thorough||crossKind)markCharCoverage(covA,covB,sa.S,sb.S);
  const bpFA=new Uint8Array(nA),bpFB=new Uint8Array(nB);
  for(const x of dropSegs){bpFA.fill(1,x.i,x.i+x.la);bpFB.fill(1,x.j,x.j+x.lb)}
  const pbA=new Int32Array(nA+1),pbB=new Int32Array(nB+1);
  let cntA=0,cntB=0;
  for(let q=0;q<nA;q++){cntA+=covA[q];if(covA[q])bpFA[q]=0;pbA[q+1]=pbA[q]+bpFA[q]}
  for(let q=0;q<nB;q++){cntB+=covB[q];if(covB[q])bpFB[q]=0;pbB[q+1]=pbB[q]+bpFB[q]}
  const nAe=nA-pbA[nA],nBe=nB-pbB[nB];
  let cA=nAe?cntA/nAe:0,cB=nBe?cntB/nBe:0,sim=(nAe+nBe)?(cntA+cntB)/(nAe+nBe):0;const sameText=nA>0&&sa.S===sb.S;
  const bpG=new Map();for(const x of bpSegs){const t=sa.S.substr(x.i,x.la);let e=bpG.get(t);if(!e){e={i:x.i,la:x.la,n:0};bpG.set(t,e)}e.n++}
  const bpRows=[...bpG.values()].sort((x,y)=>y.n-x.n);

  // which page of A overlaps which page of B (union of exact characters, no double counting)
  const pairIv=list=>{
    const pA=new Map(),pB=new Map();
    const addIv=(m,key,s0,e0)=>{if(e0<=s0)return;let a=m.get(key);if(!a){a=[];m.set(key,a)}a.push([s0,e0])};
    for(const x of list){
      const XA=splitPieces(sa,x.i,x.i+x.la),XB=splitPieces(sb,x.j,x.j+x.lb);
      let ia=0,ib=0,cur=0;
      while(cur<x.la-1e-9&&ia<XA.length&&ib<XB.length){
        const eA=XA[ia].e-x.i,eB=(XB[ib].e-x.j)*x.la/x.lb,nx=Math.min(eA,eB),key=XA[ia].pi*100000+XB[ib].pi;
        addIv(pA,key,x.i+cur,x.i+nx);addIv(pB,key,x.j+cur*x.lb/x.la,x.j+nx*x.lb/x.la);
        cur=nx;if(nx>=eA-1e-9)ia++;if(nx>=eB-1e-9)ib++;
      }
    }
    return {pA,pB};
  };
  const RAW=pairIv(segsAll),INF=segs===segsAll?RAW:pairIv(segs);
  const thr=Math.min(100,Math.max(1,+$("pthr").value||50))/100,pr=[];
  for(const [key,rawIvA] of RAW.pA){
    const i=Math.floor(key/100000),j=key%100000,fa=sa.pOff[i+1]-sa.pOff[i],fb=sb.pOff[j+1]-sb.pOff[j];
    if(fa<=0||fb<=0)continue;
    const rawA=Math.min(1,unionLen(rawIvA)/fa),rawB=Math.min(1,unionLen(RAW.pB.get(key))/fb);
    const ta=fa-(pbA[sa.pOff[i+1]]-pbA[sa.pOff[i]]),tb=fb-(pbB[sb.pOff[j+1]]-pbB[sb.pOff[j]]);
    const ivA=INF.pA.get(key),infA=ivA&&ta>0?Math.min(1,unionLen(ivA)/ta):0,infB=ivA&&tb>0?Math.min(1,unionLen(INF.pB.get(key))/tb):0;
    const near=rawA>=0.9&&rawB>=0.9;
    if(near)pr.push({i,j,raw:true,a:A.pages[i].label,b:B.pages[j].label,ca:rawA,cb:rawB,ia:RAW.pA.get(key),ib:RAW.pB.get(key),ra:RAW.pA.get(key),rb:RAW.pB.get(key)});
    else if(Math.max(infA,infB)>=thr)pr.push({i,j,a:A.pages[i].label,b:B.pages[j].label,ca:infA,cb:infB,ia:INF.pA.get(key),ib:INF.pB.get(key),ra:RAW.pA.get(key),rb:RAW.pB.get(key)});
  }
  pr.sort((x,y)=>x.i-y.i||Math.max(y.ca,y.cb)-Math.max(x.ca,x.cb)||x.j-y.j);
  if(!$("allp").checked&&pr.length){
    const nrA=Math.max(1,A.pages.length-1),nrB=Math.max(1,B.pages.length-1);
    const sc=r=>(r.ca+r.cb)/2,pos=r=>Math.abs(r.i/nrA-r.j/nrB);
    const better=(x,y)=>{const d=sc(x)-sc(y);if(Math.abs(d)>1e-6)return d>0;const e=pos(x)-pos(y);if(Math.abs(e)>1e-9)return e<0;return Math.abs(x.i-x.j)<Math.abs(y.i-y.j)};
    const bA=new Map(),bB=new Map();
    for(const r of pr){if(!bA.has(r.i)||better(r,bA.get(r.i)))bA.set(r.i,r);if(!bB.has(r.j)||better(r,bB.get(r.j)))bB.set(r.j,r)}
    const keepSet=new Set([...bA.values(),...bB.values()]),kept=pr.filter(r=>keepSet.has(r));
    pr.length=0;pr.push(...kept);
  }
  PAIRS=pr;PIDX=new Map(pr.map((r,ix)=>[r.i*100000+r.j,ix]));
  const mp=new Set(pr.map(r=>r.i)).size,full=pr.filter(r=>r.ca>=0.98&&r.cb>=0.98);
  {// pages that match (almost) entirely count toward the totals even when their text is shared template
    const sA=new Set(),sB=new Set();let fa=0,fb=0;
    for(const r of pr)if(r.raw){if(!sA.has(r.i)){sA.add(r.i);fa+=sa.pOff[r.i+1]-sa.pOff[r.i]}if(!sB.has(r.j)){sB.add(r.j);fb+=sb.pOff[r.j+1]-sb.pOff[r.j]}}
    if(nA)cA=Math.max(cA,Math.min(1,fa/nA));if(nB)cB=Math.max(cB,Math.min(1,fb/nB));
    if(nA+nB)sim=Math.max(sim,Math.min(1,(fa+fb)/(nA+nB)));
  }

  // duplicated passages (grouped by position in A)
  const g=new Map();
  for(const x of segs){const key=x.i+":"+x.la;let e=g.get(key);if(!e){e={i:x.i,la:x.la,b:[]};g.set(key,e)}e.b.push({j:x.j,lb:x.lb})}
  SEGS=[...g.values()].sort((x,y)=>x.i-y.i);
  // "not found in the other file" is judged on ALL matches (even repeated text) plus a direct substring check
  const onlyOf=(st,cov,other)=>{
    const out=[];let checks=0;
    st.lines.forEach((L,gi)=>{
      if(!L.len)return;
      const r=lineRuns(st,cov,gi);
      // thorough: ถือว่า "ไม่ครบ" ถ้าน้อยกว่า 95%
      const thr=o.thorough?0.95:0.5;
      if(r.frac>=thr)return;
      const piece=st.S.substring(L.start,L.end);
      if(piece.length>=1&&checks<8000){
        checks++;
        // ถ้าทุกโทเคนของบรรทัดมีในอีกฝั่ง ข้าม
        const toks=tokenizeStream(piece,o);
        if(toks.length){
          const allFound=toks.every(tk=>other.S.toLowerCase().includes(tk.w)||other.S.includes(tk.raw));
          if(allFound&&r.frac>=0.4)return;
        }else if(other.S.includes(piece))return;
      }
      const n=lineNo(st,gi);out.push({text:L.t,loc:n.label+" "+n.unit+" "+n.no,frac:r.frac});
    });
    return out;
  };
  let oa=onlyOf(sa,rawCovA,sb),ob=onlyOf(sb,rawCovB,sa);
  // รายการคำ/ค่าที่ผิดหรือขาด (ระดับโทเคน)
  const td=tokenDiffLists(sa.S,sb.S,o);
  const tokOnlyRows=(list,st)=>(list||[]).slice(0,1000).map(t=>{
    // หาตำแหน่งบรรทัด
    let loc="-";
    try{
      const gi=st.lineAt[t.i];
      if(gi!=null&&gi>=0){const n=lineNo(st,gi);loc=n.label+" "+n.unit+" "+n.no}
    }catch(e){}
    return {text:t.raw||t.w,loc:loc,frac:0};
  });
  // รวมคำที่ขาดเข้า only lists (ไม่ซ้ำข้อความ)
  const seenA=new Set(oa.map(x=>x.text)), seenB=new Set(ob.map(x=>x.text));
  tokOnlyRows(td.onlyA,sa).forEach(r=>{if(!seenA.has(r.text)){oa.push(r);seenA.add(r.text)}});
  tokOnlyRows(td.onlyB,sb).forEach(r=>{if(!seenB.has(r.text)){ob.push(r);seenB.add(r.text)}});


  // verdict
  const empty=!nA||!nB;let cls,title,sub;
  if(sameBytes){cls="v-ok";title="ซ้ำกัน: เป็นไฟล์เดียวกันทุกไบต์";sub="แฮชของทั้งสองไฟล์ตรงกันเป๊ะ"}
  else if(sameText){cls="v-ok";title="เนื้อหาเหมือนกันทั้งหมด";sub=(sameKind?"ไฟล์ไม่ใช่ไฟล์เดียวกันทางเทคนิค แต่":"ต่างชนิดไฟล์ ("+A.kind+" กับ "+B.kind+") แต่")+"ข้อความตรงกันทุกตัวอักษรตามเงื่อนไขที่เลือก"}
  else if(empty){cls="v-bad";title="เทียบเนื้อหาไม่ได้";sub="อย่างน้อยหนึ่งไฟล์ไม่มีข้อความให้อ่าน (น่าจะเป็นรูปสแกน) กดอ่านด้วย OCR ด้านบนก่อน"}
  else if(useOcr&&sim>=0.985){cls="v-ok";title="เนื้อหาเหมือนกัน (ต่างกันเล็กน้อยจากการอ่าน OCR)";sub="ส่วนที่ซ้ำกัน "+(sim*100).toFixed(2)+"%"}
  else if(cA>=0.98&&cB<0.9){cls="v-warn";title="เนื้อหาของ A อยู่ใน B ทั้งหมด";sub="B มีเนื้อหาอื่นเพิ่มอีก (ส่วนของ B ที่ซ้ำกับ A คือ "+(cB*100).toFixed(1)+"%)"}
  else if(cB>=0.98&&cA<0.9){cls="v-warn";title="เนื้อหาของ B อยู่ใน A ทั้งหมด";sub="A มีเนื้อหาอื่นเพิ่มอีก (ส่วนของ A ที่ซ้ำกับ B คือ "+(cA*100).toFixed(1)+"%)"}
  else if(sim>=0.9){cls="v-warn";title="เกือบซ้ำกัน";sub="ส่วนที่ซ้ำกัน "+(sim*100).toFixed(1)+"% มีส่วนต่างเล็กน้อย"}
  else if(sim>=0.05){cls="v-warn";title="ซ้ำกันบางส่วน";sub="A ซ้ำใน B "+(cA*100).toFixed(1)+"% · B ซ้ำใน A "+(cB*100).toFixed(1)+"%"}
  else{cls="v-bad";title="ไม่ซ้ำกัน";sub="ส่วนที่ซ้ำกันเพียง "+(sim*100).toFixed(1)+"%"}
  if(!sameKind){
    if(!empty)sub+=" · เทียบข้ามชนิดไฟล์ ("+A.kind+" ↔ "+B.kind+") จากข้อความที่อ่านได้";
    if(!sameText&&sim>=0.05)sub+=" · เค้าโครง/ตาราง/รูปอาจต่างกันแม้ข้อความซ้ำ";
  }
  if(useOcr&&!sameBytes)sub+=" · มีหน้าที่อ่านด้วย OCR ผลจึงเป็นค่าประมาณ";
  if(bpRows.length&&!sameBytes)sub+=" · ไม่นับข้อความที่ซ้ำหลายที่ "+bpRows.length+" รูปแบบ (หัว/ท้ายกระดาษ, แม่แบบ ดูในแท็บ \"ข้ามเพราะซ้ำหลายที่\")";
  const st=[
    [(sim*100).toFixed(1)+"%","ส่วนที่ซ้ำกันโดยรวม"],
    [(cA*100).toFixed(1)+"%","ส่วนของ A ที่ซ้ำใน B"],
    [(cB*100).toFixed(1)+"%","ส่วนของ B ที่ซ้ำใน A"],
    [SEGS.length.toLocaleString(),"ตำแหน่งที่ซ้ำกัน"],
    [A.kind+" / "+B.kind,"ชนิดไฟล์ A / B"],
    [A.pages.length+" / "+B.pages.length,"หน้า/ชีต A / B"],
    [mp+" / "+A.pages.length,"หน้า/ชีตของ A ที่มีหน้าซ้ำใน B"]
  ];
  $("sumCard").innerHTML='<div class="sumtop"><div class="gauge g-'+cls.replace("v-","v-")+'"><svg viewBox="0 0 100 100"><circle class="g-bg" cx="50" cy="50" r="42"/><circle class="g-fg" cx="50" cy="50" r="42" data-v="'+(sim*100).toFixed(1)+'"/></svg><div class="g-n"><span class="n">'+(sim*100).toFixed(1)+'%</span><small>ซ้ำกัน</small></div></div>'
    +'<div class="verdict hasicon '+cls+'">'+(cls==="v-ok"?ICON_OK:cls==="v-warn"?ICON_WARN:ICON_BAD)+'<div>'+title+'<small>'+sub+'</small></div></div></div><div class="stats">'+statHtml(st)+'</div>'
    +(full.length?'<div style="margin-top:12px"><b>หน้าที่ซ้ำกันทั้งหน้า ('+full.length+'):</b> <span class="txt">'+full.slice(0,20).map(r=>"A · "+esc(r.a)+" = B · "+esc(r.b)).join(" &nbsp;|&nbsp; ")+(full.length>20?" ...":"")+"</span></div>":"")
    +'<div class="hash">SHA-256 A: '+A.hash+"<br>SHA-256 B: "+B.hash+"</div>";

  if(typeof requestAnimationFrame==="function")requestAnimationFrame(()=>{
    animateStats();
    const sc=$("sumCard");
    if(cls==="v-ok"){
      confetti(sc,true);
      if(typeof toast==="function")toast(sameBytes?"ไฟล์เดียวกันทุกไบต์ 🎉":"เนื้อหาเหมือนกัน ✨","ok","🎉");
      const v=sc&&sc.querySelector(".verdict");if(v){v.classList.remove("celebrate");void v.offsetWidth;v.classList.add("celebrate")}
    }else if(cls==="v-warn"&&sim>=0.5){
      confetti(sc,false);
      if(typeof toast==="function")toast("พบส่วนที่ซ้ำกัน "+(sim*100).toFixed(0)+"%","warn","🔍");
    }else if(cls==="v-bad"&&!empty){
      if(typeof toast==="function")toast("แทบไม่ซ้ำกัน","bad","🧩");
    }
    if(sc)sc.querySelectorAll(".stat").forEach((el,i)=>{el.classList.remove("bounce-in");void el.offsetWidth;el.style.animationDelay=(i*40)+"ms";el.classList.add("bounce-in")});
  });
  const ocrRows=[];
  [["A",A],["B",B]].forEach(([w,d])=>d.pages.forEach(p=>{if(p.ocr)ocrRows.push({w,l:p.label,t:p.lines.join("\n")})}));
  tabsDef=[["p","หน้าที่ซ้ำกัน ("+pr.length+")"],["s","ข้อความที่ซ้ำ ("+SEGS.length+")"],["oa","ไม่พบใน B ("+oa.length+")"],["ob","ไม่พบใน A ("+ob.length+")"]];
  if(bpRows.length)tabsDef.push(["b","ข้ามเพราะซ้ำหลายที่ ("+bpRows.length+")"]);
  if(ocrRows.length)tabsDef.push(["t","ข้อความที่ OCR อ่านได้ ("+ocrRows.length+")"]);
  if(!tabsDef.some(x=>x[0]===tab))tab="p";
  const only=arr=>({head:"<tr><th>ข้อความที่ไม่พบในอีกไฟล์เลย</th><th>ตำแหน่ง</th></tr>",total:arr.length,
    rows:arr.slice(0,500).map(r=>'<tr><td class="txt">'+show(r.text)+'</td><td class="pg">'+esc(r.loc)+"</td></tr>"),copy:arr.map(r=>r.loc+"\t"+r.text.replace(/\t/g," | ")).join("\n")});
  rowsFn=t=>t==="p"?{head:"<tr><th>หน้า/ชีตใน A</th><th>ซ้ำกับหน้า/ชีตใน B</th><th>ตรงกัน (คลิกแถวเพื่อดูภาพ)</th></tr>",total:pr.length,
      rows:pr.slice(0,500).map((r,ix)=>{const f=r.ca>=0.98&&r.cb>=0.98;return '<tr data-k="'+ix+'"><td>'+esc(r.a)+"</td><td>"+esc(r.b)+"</td><td>"+(f?'<span class="badge">ซ้ำทั้งหน้า</span>':'<span class="badge">'+Math.round(r.ca*100)+'% ของ A</span> <span class="pg">'+Math.round(r.cb*100)+"% ของ B</span>")+"</td></tr>"}),
      copy:pr.map(r=>"A "+r.a+" = B "+r.b+" ("+Math.round(r.ca*100)+"% ของ A, "+Math.round(r.cb*100)+"% ของ B)").join("\n")}
    :t==="s"?{head:"<tr><th>ข้อความที่ซ้ำ</th><th>อยู่ใน A</th><th>อยู่ใน B</th><th>ยาว</th></tr>",total:SEGS.length,
      rows:SEGS.slice(0,500).map(x=>{
        const pa=pageAt(sa,x.i),pb=pageAt(sb,x.b[0].j),ix=PIDX.get(pa*100000+pb);
        const bl=x.b.slice(0,4).map(y=>esc(locRange(sb,y.j,y.j+y.lb))).join("<br>")+(x.b.length>4?"<br>และอีก "+(x.b.length-4)+" ตำแหน่ง":"");
        return "<tr"+(ix!==undefined?' data-k="'+ix+'"':"")+'><td class="txt">'+show(segText(sa,x.i,x.i+x.la))+'</td><td class="pg">'+esc(locRange(sa,x.i,x.i+x.la))+'</td><td class="pg">'+bl+'</td><td class="pg">'+x.la+"</td></tr>"}),
      copy:SEGS.map(x=>segText(sa,x.i,x.i+x.la).replace(/\t/g," | ")+"\tA: "+locRange(sa,x.i,x.i+x.la)+"\tB: "+x.b.map(y=>locRange(sb,y.j,y.j+y.lb)).join("; ")).join("\n")}
    :t==="oa"?only(oa):t==="ob"?only(ob)
    :t==="b"?{head:"<tr><th>ข้อความที่ถูกข้าม (ปรากฏซ้ำหลายที่ จึงไม่นับเป็นการซ้ำ)</th><th>ตัวอย่างตำแหน่งใน A</th><th>จับคู่</th></tr>",total:bpRows.length,
      rows:bpRows.slice(0,200).map(e=>'<tr><td class="txt">'+show(segText(sa,e.i,e.i+e.la))+'</td><td class="pg">'+esc(locRange(sa,e.i,e.i+e.la))+'</td><td class="pg">'+e.n+" ครั้ง</td></tr>"),
      copy:bpRows.map(e=>e.n+"x\t"+segText(sa,e.i,e.i+e.la).replace(/\t/g," | ")).join("\n")}
    :{head:"<tr><th>ไฟล์ / หน้า</th><th>ข้อความที่อ่านได้ (ใช้ตรวจเทียบกับต้นฉบับด้วยตา)</th></tr>",total:ocrRows.length,
      rows:ocrRows.map(r=>"<tr><td>"+r.w+" · "+esc(r.l)+'</td><td class="txt" style="white-space:pre-wrap">'+show(r.t.slice(0,3000))+(r.t.length>3000?" ...":"")+"</td></tr>"),
      copy:ocrRows.map(r=>"["+r.w+" "+r.l+"]\n"+r.t).join("\n\n")};
}


/* ---------- synthetic page images for Word / Excel ---------- */
function synthWordCanvas(p,infos,W){
  W=W||700;const padX=48,padY=40,lineH=22,maxW=W-padX*2;
  const lines=p.lines||[];
  const H=Math.max(420,padY*2+Math.min(lines.length,80)*lineH+20);
  const cv=document.createElement("canvas");cv.width=W;cv.height=H;
  const cx=cv.getContext("2d");
  // paper
  cx.fillStyle="#ffffff";cx.fillRect(0,0,W,H);
  cx.strokeStyle="#e2e8f0";cx.lineWidth=1;cx.strokeRect(0.5,0.5,W-1,H-1);
  // subtle left margin line
  cx.strokeStyle="#fecaca";cx.beginPath();cx.moveTo(padX-12,padY-10);cx.lineTo(padX-12,H-padY+10);cx.stroke();
  cx.font='15px "Noto Sans Thai",system-ui,sans-serif';
  cx.textBaseline="top";
  const boxes=[];
  const nShow=Math.min(lines.length,80);
  for(let i=0;i<nShow;i++){
    const t=lines[i]||"";
    const y=padY+i*lineH;
    const f=infos[i];
    // highlight runs
    if(f&&f.runs&&f.runs.length&&t.length){
      for(const [a,b] of f.runs){
        const before=t.slice(0,a),mid=t.slice(a,b);
        const x0=padX+cx.measureText(before).width;
        const w=Math.max(4,cx.measureText(mid).width);
        boxes.push([x0-1,y-1,w+2,lineH-2]);
      }
    }else if(f&&f.frac>=0.5){
      const w=Math.min(maxW,cx.measureText(t).width);
      boxes.push([padX-1,y-1,w+2,lineH-2]);
    }
    cx.fillStyle="#0f172a";
    let draw=t;
    while(draw.length&&cx.measureText(draw).width>maxW)draw=draw.slice(0,-1);
    if(draw.length<t.length)draw+="…";
    cx.fillText(draw,padX,y);
  }
  if(lines.length>80){
    cx.fillStyle="#64748b";cx.font='12px "Noto Sans Thai",system-ui,sans-serif';
    cx.fillText("… และอีก "+(lines.length-80)+" บรรทัด",padX,padY+80*lineH);
  }
  // animate highlights like PDF
  const base=document.createElement("canvas");base.width=W;base.height=H;base.getContext("2d").drawImage(cv,0,0);
  const draw=prog=>{
    cx.clearRect(0,0,W,H);cx.drawImage(base,0,0);
    const sy=prog*(H+40);
    for(const [x,y,w,h] of boxes){
      const al=prog>=1?1:Math.max(0,Math.min(1,(sy-y)/36));
      if(al<=0)continue;
      cx.globalAlpha=al;cx.fillStyle="rgba(250,204,21,0.45)";
      cx.beginPath();if(cx.roundRect)cx.roundRect(x,y,w,h,3);else cx.rect(x,y,w,h);cx.fill();
    }
    cx.globalAlpha=1;
    if(prog<1){
      const g=cx.createLinearGradient(0,sy-40,0,sy);g.addColorStop(0,"rgba(79,70,229,0)");g.addColorStop(1,"rgba(79,70,229,0.25)");
      cx.fillStyle=g;cx.fillRect(0,sy-40,W,40);
      cx.fillStyle="rgba(79,70,229,0.85)";cx.fillRect(0,sy-1.5,W,3);
    }
  };
  draw(1);
  cv.play=()=>{
    if(RM||!boxes.length)return;
    const t0=performance.now(),dur=1200;
    const step=now=>{const k=Math.min(1,(now-t0)/dur),e=k<0.5?2*k*k:1-Math.pow(-2*k+2,2)/2;draw(k<1?e:1);if(k<1)requestAnimationFrame(step)};
    draw(0);requestAnimationFrame(step);
  };
  cv.className="vimg synth";
  return cv;
}
function synthExcelCanvas(p,infos,W){
  W=W||700;const cells=p.cells||[];
  if(!cells.length)return null;
  let maxc=0;cells.forEach(r=>{maxc=Math.max(maxc,r.length)});maxc=Math.min(maxc,12);
  const nShow=Math.min(cells.length,35);
  const rowH=26,colW=Math.floor((W-40)/Math.max(1,maxc)),H=40+rowH*(nShow+1)+16;
  const cv=document.createElement("canvas");cv.width=W;cv.height=H;
  const cx=cv.getContext("2d");
  cx.fillStyle="#f1f5f9";cx.fillRect(0,0,W,H);
  // sheet tab
  cx.fillStyle="#e2e8f0";cx.fillRect(8,6,Math.min(160,W*0.3),22);
  cx.fillStyle="#334155";cx.font='12px "Noto Sans Thai",system-ui,sans-serif';
  cx.fillText((p.label||"Sheet").slice(0,18),14,21);
  const ox=8,oy=32;
  // header
  cx.fillStyle="#e2e8f0";cx.fillRect(ox,oy,40+colW*maxc,rowH);
  cx.strokeStyle="#cbd5e1";cx.strokeRect(ox,oy,40+colW*maxc,rowH);
  cx.fillStyle="#475569";cx.font='11px ui-monospace,Menlo,monospace';
  cx.fillText("#",ox+12,oy+17);
  for(let c=0;c<maxc;c++){
    const lab=typeof XLSX!=="undefined"?XLSX.utils.encode_col((p.c0||0)+c):String.fromCharCode(65+c);
    cx.fillText(lab,ox+40+c*colW+8,oy+17);
    cx.beginPath();cx.moveTo(ox+40+c*colW,oy);cx.lineTo(ox+40+c*colW,oy+rowH*(nShow+1));cx.stroke();
  }
  const boxes=[];
  cx.font='13px "Noto Sans Thai",system-ui,sans-serif';
  for(let ri=0;ri<nShow;ri++){
    const y=oy+rowH*(ri+1);
    cx.fillStyle=ri%2?"#ffffff":"#f8fafc";cx.fillRect(ox,y,40+colW*maxc,rowH);
    cx.strokeStyle="#e2e8f0";cx.strokeRect(ox,y,40+colW*maxc,rowH);
    cx.fillStyle="#64748b";cx.font='11px ui-monospace,Menlo,monospace';
    cx.fillText(String(p.nos?p.nos[ri]:ri+1),ox+8,y+17);
    const row=cells[ri]||[];
    const f=infos[ri];
    let pos=0;
    cx.font='13px "Noto Sans Thai",system-ui,sans-serif';
    for(let c=0;c<maxc;c++){
      const raw=row[c]||"";
      const x=ox+40+c*colW;
      // highlight full cell if matched
      let hl=false;
      if(f&&raw){
        const t=raw.normalize("NFC"),s0=pos,e0=pos+t.length;
        if(f.runs&&f.runs.some(([a,b])=>a<e0&&b>s0))hl=true;
        else if(f.frac>=0.5)hl=true;
        pos=e0+1;
      }else if(raw){pos+=raw.length+1}
      if(hl){boxes.push([x+1,y+1,colW-2,rowH-2]);cx.fillStyle="rgba(250,204,21,0.45)";cx.fillRect(x+1,y+1,colW-2,rowH-2);}
      cx.fillStyle="#0f172a";
      let draw=String(raw);
      while(draw.length&&cx.measureText(draw).width>colW-10)draw=draw.slice(0,-1);
      if(draw.length<String(raw).length)draw+="…";
      cx.fillText(draw,x+6,y+16);
    }
  }
  const base=document.createElement("canvas");base.width=W;base.height=H;base.getContext("2d").drawImage(cv,0,0);
  const draw=prog=>{
    cx.clearRect(0,0,W,H);cx.drawImage(base,0,0);
    if(prog<1){
      const sy=prog*(H+30);
      const g=cx.createLinearGradient(0,sy-30,0,sy);g.addColorStop(0,"rgba(79,70,229,0)");g.addColorStop(1,"rgba(79,70,229,0.22)");
      cx.fillStyle=g;cx.fillRect(0,sy-30,W,30);
      cx.fillStyle="rgba(79,70,229,0.85)";cx.fillRect(0,sy-1.5,W,3);
    }
  };
  draw(1);
  cv.play=()=>{
    if(RM)return;
    const t0=performance.now(),dur=1000;
    const step=now=>{const k=Math.min(1,(now-t0)/dur);draw(k);if(k<1)requestAnimationFrame(step)};
    draw(0);requestAnimationFrame(step);
  };
  cv.className="vimg synth";
  return cv;
}

/* ---------- page image viewer with highlights ---------- */
async function pageCanvas(doc,p,infos,Wd){
  const W=Wd||700,u=W/700;
  // synthetic visual for Word / Excel when no real page image
  if(!doc.pdf&&!p.blob){
    if(p.synth==="excel"||p.cells)return synthExcelCanvas(p,infos,W);
    if(p.synth==="word"||p.synth==="text"||(p.lines&&p.lines.length))return synthWordCanvas(p,infos,W);
  }
  const cv=document.createElement("canvas"),cx=cv.getContext("2d");
  let rect=null;
  if(doc.pdf&&p.pno){
    const pg=await doc.pdf.getPage(p.pno),v1=pg.getViewport({scale:1}),v=pg.getViewport({scale:W/v1.width});
    cv.width=Math.ceil(v.width);cv.height=Math.ceil(v.height);cx.fillStyle="#fff";cx.fillRect(0,0,cv.width,cv.height);
    await pg.render({canvasContext:cx,viewport:v}).promise;
    if(p.boxes&&p.boxSpace==="pdf")rect=i=>{const r=v.convertToViewportRectangle(p.boxes[i]);return [Math.min(r[0],r[2]),Math.min(r[1],r[3]),Math.abs(r[2]-r[0]),Math.abs(r[3]-r[1])]};
    else if(p.boxes&&p.boxSpace==="img"&&p.iw){const q=cv.width/p.iw;rect=i=>{const b=p.boxes[i];return [b[0]*q,b[1]*q,(b[2]-b[0])*q,(b[3]-b[1])*q]}}
  }else if(p.blob){
    const bm=await createImageBitmap(p.blob),sc=Math.min(W,bm.width)/bm.width;
    cv.width=Math.round(bm.width*sc);cv.height=Math.round(bm.height*sc);cx.drawImage(bm,0,0,cv.width,cv.height);
    if(p.boxes&&p.boxSpace==="img"&&p.iw){const q=cv.width/p.iw;rect=i=>{const b=p.boxes[i];return [b[0]*q,b[1]*q,(b[2]-b[0])*q,(b[3]-b[1])*q]}}
  }else return null;
  const boxes=[];
  if(rect)infos.forEach((f,i)=>{
    if(!f.runs||!f.runs.length||!p.boxes[i])return;
    const [x,y,w,h]=rect(i);
    let c=0;for(const [a,b] of f.runs)c+=b-a;
    if(c/f.len>=0.5)boxes.push([x,y,w,h]);
    else for(const [a,b] of f.runs)boxes.push([x+w*a/f.len,y,Math.max(4*u,w*(b-a)/f.len),h]);
  });
  boxes.sort((m,n)=>m[1]-n[1]||m[0]-n[0]);
  const base=document.createElement("canvas");base.width=cv.width;base.height=cv.height;base.getContext("2d").drawImage(cv,0,0);
  const draw=prog=>{
    cx.globalAlpha=1;cx.clearRect(0,0,cv.width,cv.height);cx.drawImage(base,0,0);
    const sy=prog*(cv.height+46*u);
    for(const bx of boxes){
      const [x,y,w,h]=bx,pad=1.5*u,al=prog>=1?1:Math.max(0,Math.min(1,(sy-y)/(36*u)));
      if(al<=0)continue;
      cx.globalAlpha=al;cx.fillStyle="rgba(250,204,21,0.42)";
      cx.beginPath();if(cx.roundRect)cx.roundRect(x-pad,y-pad,w+2*pad,h+2*pad,3*u);else cx.rect(x-pad,y-pad,w+2*pad,h+2*pad);
      cx.fill();
    }
    cx.globalAlpha=1;
    if(prog<1){
      const g=cx.createLinearGradient(0,sy-46*u,0,sy);g.addColorStop(0,"rgba(37,99,235,0)");g.addColorStop(1,"rgba(37,99,235,0.28)");
      cx.fillStyle=g;cx.fillRect(0,sy-46*u,cv.width,46*u);
      cx.fillStyle="rgba(37,99,235,0.85)";cx.fillRect(0,sy-1.2*u,cv.width,2.4*u);
    }
  };
  draw(1);
  cv.play=()=>{
    if(RM||!boxes.length)return;
    const t0=performance.now(),dur=1300;
    const step=now=>{const k=Math.min(1,(now-t0)/dur),e=k<0.5?2*k*k:1-Math.pow(-2*k+2,2)/2;draw(k<1?e:1);if(k<1)requestAnimationFrame(step)};
    draw(0);requestAnimationFrame(step);
  };
  return cv;
}
function previewEl(doc,p,st,infos){
  if(!p.lines.length)return null;
  const wrap=document.createElement("div");
  wrap.className="paper "+(p.cells||p.synth==="excel"?"excel-look":"word-look");
  const MAXR=1000,part=infos.slice(0,MAXR);let h="";
  if(p.cells){
    if(p.label)h+='<div class="sheet-tab">'+esc(p.label)+'</div>';
    let maxc=0;p.cells.forEach(r=>{maxc=Math.max(maxc,r.length)});maxc=Math.min(maxc,30);
    h+="<table class='xl'><thead><tr><th></th>";
    for(let c=0;c<maxc;c++)h+="<th>"+XLSX.utils.encode_col((p.c0||0)+c)+"</th>";
    h+="</tr></thead><tbody>";
    part.forEach((f,li)=>{
      const cells=p.cells[li]||[];let pos=0;
      h+="<tr><th>"+(p.nos?p.nos[li]:li+1)+"</th>";
      for(let c=0;c<cells.length;c++){
        const raw=cells[c];let cell="";
        if(raw){
          const t=raw.normalize("NFC"),s0=pos,e0=pos+t.length;pos=e0+1;
          const cut=rs=>{const o=[];for(const [a,b] of rs||[]){const x=Math.max(a,s0),y=Math.min(b,e0);if(x<y)o.push([x-s0,y-s0])}return o};
          const rel=cut(f.runs),relT=cut(f.truns);
          const full=rel.length===1&&rel[0][0]===0&&rel[0][1]===t.length;
          cell='<td'+(full?' class="hl"':"")+">"+markedHtml2(t,rel,relT)+"</td>";
        }else cell="<td></td>";
        if(c<maxc)h+=cell;
      }
      for(let c=cells.length;c<maxc;c++)h+="<td></td>";
      h+="</tr>";
    });
    h+="</tbody></table>";
  }else h=part.map(f=>"<p>"+markedHtml2(st.lines[f.gi].t,f.runs,f.truns)+"</p>").join("");
  if(infos.length>MAXR)h+='<div class="pg">แสดง '+MAXR+" บรรทัดแรกจาก "+infos.length+"</div>";
  wrap.innerHTML=h;return wrap;
}
function pageInfos(st,cov,covT,pi){return st.pageLines[pi].map(gi=>{const r=lineRuns(st,cov,gi),t=lineRuns(st,covT,gi);return {gi,runs:r.runs,truns:t.runs,frac:r.frac,len:st.lines[gi].t.length}})}
async function fillCol(el,doc,st,cov,covT,pi,who,tok){
  const p=doc.pages[pi];
  const infos=pageInfos(st,cov,covT,pi);
  if(tok!==viewTok)return;
  el.innerHTML='<div class="vt">'+who+" · "+esc(p.label)+"</div>";
  const note=document.createElement("div");note.className="pg";

  // --- Word: highest-fidelity client layout via docx-preview ---
  if(doc.docxBuf&&window.docx&&docx.renderAsync){
    const bar=document.createElement("div");
    bar.className="docx-toolbar";
    bar.innerHTML='<span>เอกสาร Word · Angsana New 14</span>';
    el.appendChild(bar);

    const host=document.createElement("div");
    host.className="docx-host mode-full";
    host.innerHTML='<div class="pg" style="padding:12px;text-align:center">กำลังเรนเดอร์เอกสาร Word…</div>';
    el.appendChild(host);

    // thorough highlight: mark ALL duplicated spans in rendered Word HTML
    const highlightHost=()=>{};

    try{
      host.innerHTML="";
      await docx.renderAsync(doc.docxBuf.slice(0),host,null,{
        className:"docx",
        inWrapper:true,
        ignoreWidth:false,
        ignoreHeight:false,
        breakPages:true,
        ignoreLastRenderedPageBreak:false,
        experimental:true,
        renderHeaders:true,
        renderFooters:true,
        renderFootnotes:true,
        renderEndnotes:true,
        renderComments:false,
        useBase64URL:true,
        trimXmlDeclaration:true
      });
      if(tok!==viewTok)return;

      // rectangular pages + font
      host.querySelectorAll("section.docx, article.docx").forEach(sec=>{
        sec.style.borderRadius="0";
        sec.style.boxShadow="none";
        sec.style.border="1px solid #333";
        sec.style.marginLeft="auto";
        sec.style.marginRight="auto";
        sec.style.maxWidth="100%";
        sec.style.boxSizing="border-box";
        sec.style.fontFamily='"Angsana New","AngsanaUPC",Sarabun,"Noto Sans Thai",Tahoma,serif';
        sec.style.fontSize="14pt";
      });

      // highlighting disabled by user request

            host.classList.add("mode-full");

      try{
        const sections=host.querySelectorAll("section.docx");
        if(sections.length&&pi>0&&pi<sections.length){
          sections[pi].scrollIntoView({behavior:"smooth",block:"start"});
        }else host.scrollTo({top:0,behavior:"smooth"});
      }catch(e){}

      const tip=document.createElement("div");tip.className="docx-fidelity-note";
      tip.innerHTML="ฟอนต์ Angsana New 14pt · ต้องการภาพตรงเป๊ะ ให้บันทึกเป็น <b>PDF</b>";
      el.appendChild(tip);
      let tot2=0,hit2=0,hitT=0;st.pageLines[pi].forEach(gi=>{const L=st.lines[gi];for(let q=L.start;q<L.end;q++){tot2++;hit2+=cov[q];hitT+=covT[q]}});
      const det=document.createElement("details");det.open=false;
      det.innerHTML="<summary>ข้อความที่ใช้เทียบ (ส่วนนี้): ซ้ำ "+(tot2?Math.round(hit2/tot2*100):0)+"%"+(hitT?" + แม่แบบ "+Math.round(hitT/tot2*100)+"%":"")+"</summary>"
        +infos.map(f=>'<div class="ln'+(f.frac>=0.999?" hl":"")+'">'+markedHtml2(st.lines[f.gi].t,f.runs,f.truns)+"</div>").join("");
      el.appendChild(det);
      return;
    }catch(err){
      host.remove();bar.remove();
      note.textContent="เรนเดอร์ Word ไม่สำเร็จ ใช้ภาพจำลองแทน: "+(err&&err.message||err);
    }
  }

  // --- Excel: rich table host ---
  if((p.cells||p.synth==="excel")&&p.cells){
    const host=document.createElement("div");host.className="excel-host";
    let maxc=0;p.cells.forEach(r=>{maxc=Math.max(maxc,r.length)});maxc=Math.min(maxc,20);
    const MAXR=Math.min(p.cells.length,200);
    let htmlTab='<div class="sheet-bar"><span class="on">'+esc(p.label||"Sheet")+'</span></div>';
    htmlTab+="<table class='xl'><thead><tr><th class='rowh'></th>";
    for(let c=0;c<maxc;c++)htmlTab+="<th>"+XLSX.utils.encode_col((p.c0||0)+c)+"</th>";
    htmlTab+="</tr></thead><tbody>";
    for(let li=0;li<MAXR;li++){
      const f=infos[li]||{runs:[],frac:0};const cells=p.cells[li]||[];let pos=0;
      htmlTab+="<tr><th class='rowh'>"+(p.nos?p.nos[li]:li+1)+"</th>";
      for(let c=0;c<maxc;c++){
        const raw=cells[c]||"";let cls="";
        if(raw){
          const t=String(raw).normalize("NFC"),s0=pos,e0=pos+t.length;pos=e0+1;
          const hit=(f.runs||[]).some(([a,b])=>a<e0&&b>s0)||f.frac>=0.5;
          if(hit)cls=" hl";
        }
        htmlTab+="<td class='"+cls.trim()+"'>"+show(String(raw||""))+"</td>";
      }
      htmlTab+="</tr>";
    }
    htmlTab+="</tbody></table>";
    if(p.cells.length>MAXR)htmlTab+='<div class="pg">แสดง '+MAXR+" แถวแรกจาก "+p.cells.length+"</div>";
    host.innerHTML=htmlTab;
    el.appendChild(host);
    note.textContent="ตารางจากข้อมูลในไฟล์ Excel (ไม่รวมกราฟ/สีเซลล์พิเศษ/รูปในชีต)";
    el.appendChild(note);
    let tot=0,hit=0;st.pageLines[pi].forEach(gi=>{const L=st.lines[gi];for(let q=L.start;q<L.end;q++){tot++;hit+=cov[q]}});
    const det=document.createElement("details");
    det.innerHTML="<summary>ข้อความแถว: ซ้ำ "+(tot?Math.round(hit/tot*100):0)+"%</summary>"
      +infos.slice(0,80).map(f=>'<div class="ln'+(f.frac>=0.999?" hl":"")+'">'+markedHtml2(st.lines[f.gi].t,f.runs,f.truns)+"</div>").join("");
    el.appendChild(det);
    return;
  }

  // --- PDF / image / fallback canvas ---
  let cv=null;
  try{cv=await pageCanvas(doc,p,infos)}catch(e){cv=null}
  if(tok!==viewTok)return;
  const hasBoxes=!!(p.boxes&&p.boxes.length===p.lines.length);
  const pv=cv?null:previewEl(doc,p,st,infos);
  if(cv){if(!cv.className||cv.className==="vimg")cv.className="vimg";else if(!/\bvimg\b/.test(cv.className))cv.className="vimg "+cv.className;el.appendChild(cv);if(cv.play)cv.play()}else if(pv)el.appendChild(pv);
  if(cv&&cv.classList&&cv.classList.contains("synth")){
    note.textContent=p.cells||p.synth==="excel"
      ?"ภาพจำลองชีต Excel จากข้อมูลในไฟล์"
      :"ภาพจำลองหน้าเอกสารจากข้อความในไฟล์";
  }else if(!cv&&pv)note.textContent=p.cells?"จำลองตารางจากข้อมูลในไฟล์":"จำลองจากข้อความในไฟล์";
  else if(!cv)note.textContent="ไม่มีภาพหน้า ดูส่วนที่ซ้ำจากข้อความด้านล่าง";
  else if(!hasBoxes)note.textContent="หน้านี้ไฮไลต์บนภาพไม่ได้ ดูข้อความด้านล่าง";
  else note.textContent="ข้อความด้านล่างแสดงส่วนที่ซ้ำแบบตัวอักษร";
  el.appendChild(note);
  let tot=0,hit=0,hitT=0;st.pageLines[pi].forEach(gi=>{const L=st.lines[gi];for(let q=L.start;q<L.end;q++){tot++;hit+=cov[q];hitT+=covT[q]}});
  const det=document.createElement("details");det.open=(!cv&&!pv)||(!!cv&&!hasBoxes);
  det.innerHTML="<summary>ข้อความ: ซ้ำ "+(tot?Math.round(hit/tot*100):0)+"% ของหน้านี้"+(hitT?" · แม่แบบ/ซ้ำหลายที่ "+Math.round(hitT/tot*100)+"%":"")+"</summary>"
    +infos.map(f=>'<div class="ln'+(f.frac>=0.999?" hl":"")+'">'+markedHtml2(st.lines[f.gi].t,f.runs,f.truns)+"</div>").join("");
  el.appendChild(det);
}
function pairCov(r){
  const nA=STA.S.length,nB=STB.S.length,a=new Uint8Array(nA),b=new Uint8Array(nB),ta=new Uint8Array(nA),tb=new Uint8Array(nB);
  for(const [s0,e0] of r.ia||[])a.fill(1,Math.round(s0),Math.round(e0));
  for(const [s0,e0] of r.ib||[])b.fill(1,Math.round(s0),Math.round(e0));
  for(const [s0,e0] of r.ra||[])ta.fill(1,Math.round(s0),Math.round(e0));
  for(const [s0,e0] of r.rb||[])tb.fill(1,Math.round(s0),Math.round(e0));
  // short lines that are not long enough to form a match but appear as-is on the other page
  const pageText=(st,pi)=>st.S.substring(st.pOff[pi],st.pOff[pi+1]);
  const fillShort=(st,pi,other,opi,y)=>{
    const ot=pageText(other,opi);
    for(const gi of st.pageLines[pi]){
      const L=st.lines[gi];if(L.len<4)continue;
      let c=0;for(let q=L.start;q<L.end;q++)c+=y[q];if(c>=L.len*0.5)continue;
      if(ot.includes(st.S.substring(L.start,L.end)))y.fill(1,L.start,L.end);
    }
  };
  fillShort(STA,r.i,STB,r.j,a);fillShort(STB,r.j,STA,r.i,b);
  for(let q=0;q<nA;q++){if(a[q])ta[q]=0}
  for(let q=0;q<nB;q++){if(b[q])tb[q]=0}
  return {a,b,ta,tb};
}
async function showPair(k){
  const vc=$("viewCard");
  if(!PAIRS.length){vc.hidden=true;vc.innerHTML="";return}
  k=Math.max(0,Math.min(PAIRS.length-1,k));curPair=k;const r=PAIRS[k];
  vc.hidden=false;
  vc.style.animation="none";void vc.offsetWidth;vc.style.animation="";
  vc.classList.add("mode-dual");
  vc.classList.remove("mode-stack");
  try{document.querySelector("main").classList.add("wide-view")}catch(e){}
  vc.innerHTML='<div class="bar2"><b>เทียบคู่แนวนอน · ขนาดต้นฉบับ ('+(k+1)+" / "+PAIRS.length+')</b><span><button class="sec" id="vp"'+(k===0?" disabled":"")+'>ก่อนหน้า</button> <button class="sec" id="vn"'+(k===PAIRS.length-1?" disabled":"")+'>ถัดไป</button></span></div>'
    +'<div class="view-mode-bar">'
    +'<button type="button" class="sec on" id="vmSide">ซ้าย–ขวา เต็มไฟล์</button>'
    +'<button type="button" class="sec" id="vmStack">บน–ล่าง</button>'
    +'<button type="button" class="sec'+(SYNC_SCROLL?" on":"")+'" id="vmSync" title="เลื่อนฝั่งหนึ่ง อีกฝั่งตาม">'+(SYNC_SCROLL?"🔒 ล็อกเลื่อนคู่":"🔓 เลื่อนอิสระ")+'</button>'
    +'<span class="zoom-btns" style="display:inline-flex;gap:6px;align-items:center;margin-left:4px">'
    +'<button type="button" class="sec" id="vmZoomOut" title="ซูมออก">−</button>'
    +'<button type="button" class="sec" id="vmZoomLbl" title="รีเซ็ต 100%" style="min-width:56px">'+Math.round(VIEW_ZOOM*100)+'%</button>'
    +'<button type="button" class="sec" id="vmZoomIn" title="ซูมเข้า">+</button>'
    +'<button type="button" class="sec" id="vmZoomFit" title="พอดีความกว้าง">พอดี</button>'
    +'</span>'
    +'<span class="pg" id="vmSyncHint">'+(SYNC_SCROLL?"เลื่อนคู่ · Ctrl+ล้อเมาส์เพื่อซูม":"เลื่อนอิสระ · Ctrl+ล้อเมาส์เพื่อซูม")+'</span></div>'
    +'<div class="pg" style="margin-bottom:10px">A · '+esc(r.a)+" ↔ B · "+esc(r.b)+" · ตรงกัน "+Math.round(r.ca*100)+"% ของ A, "+Math.round(r.cb*100)+"% ของ B · <label class=\"row\" style=\"display:inline-flex\"><input type=\"checkbox\" id=\"showT\""+(SHOWT?" checked":"")+"> รวมข้อความแม่แบบ/ซ้ำหลายที่</label></div>"
    +'<div class="two"><div class="vcol" id="vA">กำลังโหลด...</div><div class="vcol" id="vB">กำลังโหลด...</div></div>';
  $("vp").onclick=()=>showPair(k-1);$("vn").onclick=()=>showPair(k+1);
  const setStack=on=>{
    vc.classList.toggle("mode-stack",!!on);
    vc.classList.toggle("mode-dual",!on);
    const a=$("vmSide"),b=$("vmStack");
    if(a)a.classList.toggle("on",!on);if(b)b.classList.toggle("on",!!on);
    vc.querySelectorAll(".docx-host").forEach(host=>{
      host.classList.remove("mode-fit");
      host.classList.add("mode-full");
      const wrap=host.querySelector(".docx-wrapper");
      const shell=host.querySelector(".docx-scale-shell");
      if(wrap){
        wrap.style.transform="none";
        wrap.style.width="100%";
        wrap.style.margin="0";
      }
      if(shell){shell.style.height="auto";shell.style.overflow="visible"}
    });
  };
  if($("vmSide"))$("vmSide").onclick=()=>setStack(false);
  if($("vmStack"))$("vmStack").onclick=()=>setStack(true);
  const tok=++viewTok;PCOV=pairCov(r);
  if(SHOWT){for(let q=0;q<PCOV.a.length;q++)if(PCOV.ta[q]){PCOV.a[q]=1;PCOV.ta[q]=0}for(let q=0;q<PCOV.b.length;q++)if(PCOV.tb[q]){PCOV.b[q]=1;PCOV.tb[q]=0}}
  else{PCOV.ta.fill(0);PCOV.tb.fill(0)}
  $("showT").onchange=e=>{SHOWT=e.target.checked;showPair(curPair)};
  await Promise.all([fillCol($("vA"),VA,STA,PCOV.a,PCOV.ta,r.i,"A",tok),fillCol($("vB"),VB,STB,PCOV.b,PCOV.tb,r.j,"B",tok)]);
  bindPairScroll();
  if($("vmSync"))$("vmSync").onclick=()=>{
    SYNC_SCROLL=!SYNC_SCROLL;
    try{localStorage.setItem("doccheck_sync",SYNC_SCROLL?"1":"0")}catch(e){}
    const b=$("vmSync"),h=$("vmSyncHint");
    if(b){b.classList.toggle("on",SYNC_SCROLL);b.textContent=SYNC_SCROLL?"🔒 ล็อกเลื่อนคู่":"🔓 เลื่อนอิสระ"}
    if(h)h.textContent=SYNC_SCROLL?"เลื่อนคู่ · Ctrl+ล้อเมาส์เพื่อซูม":"เลื่อนอิสระ · Ctrl+ล้อเมาส์เพื่อซูม";
  };
  wireViewZoom();
  applyViewZoom();
}

function viewZoomTargets(col){
  if(!col)return [];
  const out=[];
  col.querySelectorAll(".docx-host,.excel-host,.paper,canvas.vimg,img.vimg").forEach(el=>out.push(el));
  return out;
}
function applyViewZoom(){
  const z=Math.max(0.5,Math.min(3,VIEW_ZOOM||1));
  VIEW_ZOOM=z;
  try{localStorage.setItem("doccheck_zoom",String(z))}catch(e){}
  const lbl=$("vmZoomLbl");
  if(lbl)lbl.textContent=Math.round(z*100)+"%";
  ["vA","vB"].forEach(id=>{
    const col=$(id);if(!col)return;
    viewZoomTargets(col).forEach(el=>{
      if("zoom" in el.style || typeof el.style.zoom!=="undefined"){
        try{el.style.zoom=z;el.style.transform="";return}catch(e){}
      }
      el.style.transformOrigin="top left";
      el.style.transform="scale("+z+")";
      // approximate layout space so scroll area grows
      if(el.tagName==="CANVAS"||el.tagName==="IMG"){
        el.style.marginBottom=(z>1?((z-1)*el.height*0.01):0)+"px";
      }
    });
    // docx wrapper alternative
    col.querySelectorAll(".docx-wrapper").forEach(w=>{
      w.style.transformOrigin="top left";
      w.style.transform="scale("+z+")";
      const host=w.closest(".docx-host");
      if(host&&w.scrollHeight){
        // min-height so host scroll range matches scaled content
        try{host.style.minHeight=Math.ceil(w.getBoundingClientRect().height)+"px"}catch(e){}
      }
    });
  });
}
function setViewZoom(z){
  VIEW_ZOOM=Math.round(Math.max(0.5,Math.min(3,z))*100)/100;
  applyViewZoom();
}
function wireViewZoom(){
  const step=0.1;
  if($("vmZoomIn"))$("vmZoomIn").onclick=()=>setViewZoom(VIEW_ZOOM+step);
  if($("vmZoomOut"))$("vmZoomOut").onclick=()=>setViewZoom(VIEW_ZOOM-step);
  if($("vmZoomLbl"))$("vmZoomLbl").onclick=()=>setViewZoom(1);
  if($("vmZoomFit"))$("vmZoomFit").onclick=()=>{
    // fit width of first pane content to column
    const col=$("vA");if(!col)return setViewZoom(1);
    const host=col.querySelector(".docx-host,.excel-host,canvas.vimg,.paper");
    if(!host)return setViewZoom(1);
    const cw=col.clientWidth-24;
    let iw=host.scrollWidth||host.clientWidth||cw;
    if(host.tagName==="CANVAS")iw=host.width||iw;
    if(iw>0)setViewZoom(Math.max(0.5,Math.min(2,cw/iw)));
    else setViewZoom(1);
  };
  // Ctrl + wheel on view card
  const vc=$("viewCard");
  if(vc && !vc._zoomWheel){
    vc._zoomWheel=true;
    vc.addEventListener("wheel",e=>{
      if(!(e.ctrlKey||e.metaKey))return;
      e.preventDefault();
      const d=e.deltaY>0?-0.08:0.08;
      setViewZoom(VIEW_ZOOM+d);
    },{passive:false});
  }
}

function pairScrollTargets(col){
  if(!col)return [];
  const out=[];
  col.querySelectorAll(".docx-host,.excel-host,.paper").forEach(el=>out.push(el));
  if(!out.length){
    const c=col.querySelector(".vimg");
    if(c&&c.parentElement)out.push(col);
    else out.push(col);
  }
  return out;
}
function bindPairScroll(){
  const a=$("vA"),b=$("vB");
  if(!a||!b)return;
  const LA=pairScrollTargets(a),LB=pairScrollTargets(b);
  const left=LA[0],right=LB[0];
  if(!left||!right)return;
  // clear previous handlers by cloning pattern via onscroll replace
  let guard=false;
  const link=(from,to)=>{
    from.onscroll=()=>{
      if(!SYNC_SCROLL||guard)return;
      guard=true;
      try{
        const maxY=from.scrollHeight-from.clientHeight;
        const maxYT=to.scrollHeight-to.clientHeight;
        if(maxY>0&&maxYT>0)to.scrollTop=(from.scrollTop/maxY)*maxYT;
        else to.scrollTop=from.scrollTop;
        const maxX=from.scrollWidth-from.clientWidth;
        const maxXT=to.scrollWidth-to.clientWidth;
        if(maxX>0&&maxXT>0)to.scrollLeft=(from.scrollLeft/maxX)*maxXT;
        else to.scrollLeft=from.scrollLeft;
      }finally{
        requestAnimationFrame(()=>{guard=false});
      }
    };
  };
  link(left,right);
  link(right,left);
  // if multiple scroll areas (rare), also pair by index
  const n=Math.min(LA.length,LB.length);
  for(let i=1;i<n;i++){link(LA[i],LB[i]);link(LB[i],LA[i])}
}

function renderTab(){
  $("tabs").innerHTML=tabsDef.map(([k,l])=>'<button data-k="'+k+'" class="'+(tab===k?"on":"")+'">'+l+"</button>").join("");
  $("tabs").querySelectorAll("button").forEach(b=>b.onclick=()=>{tab=b.dataset.k;renderTab()});
  const o=rowsFn(tab);
  $("th").innerHTML=o.head;
  $("tb").innerHTML=o.rows.join("")||'<tr><td colspan="4" class="pg">ไม่มีรายการ</td></tr>';
  if(!RM)$("tb").querySelectorAll("tr").forEach((tr,i)=>{tr.style.animation="rowin .35s ease both";tr.style.animationDelay=Math.min(i,16)*22+"ms"});
  $("tb").querySelectorAll("tr[data-k]").forEach(tr=>tr.onclick=()=>{showPair(+tr.dataset.k);$("viewCard").scrollIntoView({behavior:"smooth",block:"start"})});
  $("cnt").textContent=o.total>500&&o.rows.length>=500?"แสดง 500 รายการแรกจาก "+o.total:"ทั้งหมด "+o.total+" รายการ";
  lastText=o.copy;
}

/* ---------- ลูกเล่น: toast, sparks, orbs, shortcuts ---------- */
function toast(msg,kind,icon){
  const host=$("toastHost");if(!host)return;
  const el=document.createElement("div");
  el.className="toast"+(kind?" "+kind:"");
  el.innerHTML=(icon?'<span class="ticon">'+icon+"</span>":"")+"<span>"+esc(msg)+"</span>";
  host.appendChild(el);
  const t=setTimeout(()=>{
    el.classList.add("hide");
    setTimeout(()=>el.remove(),380);
  },2800);
  el.onclick=()=>{clearTimeout(t);el.classList.add("hide");setTimeout(()=>el.remove(),380)};
}
function sparkBurst(el,n){ /* disabled — was purple mess */ }
document.addEventListener("keydown",e=>{
  if((e.ctrlKey||e.metaKey)&&e.key==="Enter"){
    if($("pdfSearchGo")&&!$("pdfSearchGo").disabled){e.preventDefault();runPdfSearch()}
  }
  if(e.key==="Escape"){
    const box=$("imgLightbox");
    if(box&&box.classList.contains("on")&&typeof closeLightbox==="function")closeLightbox();
  }
});


