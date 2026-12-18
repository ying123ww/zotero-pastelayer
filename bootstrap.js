var sessions = new Map(), timer, baseURI, lib;
const Z = Zotero;
const ownerKey = "__pasteLayer_ying123ww";
let generation=0, active=false;
const clamp = (x,a,b) => Math.max(a,Math.min(x,b));
const lookup = (item,key) => Z.Items.getByLibraryAndKey(item.libraryID,key);
const fail = e => {
  Z.logError(e);
  Services.prompt.alert(Z.getMainWindow(),"PasteLayer",String(e.message || e));
};

function clipboardPNG(win) {
  let t = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  t.init(null);
  t.addDataFlavor("image/png");
  Services.clipboard.getData(t, Ci.nsIClipboard.kGlobalClipboard, win.browsingContext);
  let out = {};
  try { t.getTransferData("image/png",out); } catch { return null; }
  let input = out.value?.QueryInterface(Ci.nsIInputStream);
  if (!input) return null;
  let stream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
  stream.setInputStream(input);
  try { return new Uint8Array(stream.readByteArray(stream.available())); }
  finally { stream.close(); }
}

function dataURL(bytes) {
  let s = "";
  for (let i=0;i<bytes.length;i+=16384) s+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return "data:image/png;base64,"+btoa(s);
}

function records(item) {
  let list = [];
  for (let a of item.getAnnotations()) {
    if (a.annotationType!=="note" || !a.annotationPosition?.includes('"pasteLayer"')) continue;
    let p = JSON.parse(a.annotationPosition);
    if (p?.pasteLayer?.version===1 && !a.deleted && ["x","y","w","h"].every(k=>Number.isFinite(p.pasteLayer[k]))) list.push({a,p,g:p.pasteLayer});
  }
  return list;
}

async function imageBytes(item,g) {
  let img = lookup(item,g.image), note = lookup(item,g.note);
  if (!note?.isNote() || !img?.isEmbeddedImageAttachment() || img.parentID!==note.id
      || img.attachmentContentType!=="image/png" || note.deleted || img.deleted)
    throw Error("找不到图片笔记，请检查同步。");
  let path = await img.getFilePathAsync();
  if (!path) throw Error("图片附件尚未下载，请先同步附件。");
  return IOUtils.read(path);
}

// PDF geometry is stored in PDF user space. Snapshot coordinates are CSS pixels.
// Anchor to a nearby block, so line wrapping above it can move the picture.
function blockAt(d,x,y) {
  for(let n of d.elementsFromPoint(x,y)) {
    if(!d.body.contains(n) || n===d.body || n.closest("#annotation-overlay,[data-pos]"))continue;
    let style=d.defaultView.getComputedStyle(n);
    if(style.display==="inline" || ["fixed","sticky"].includes(style.position))continue;
    let path=[];
    while(n && n!==d.body && path.length<32) {
      let parent=n.parentElement;
      if(!parent)break;
      path.unshift(Array.prototype.indexOf.call(parent.children,n));
      n=parent;
    }
    if(n===d.body)return path;
  }
}
function blockOrigin(d,path) {
  if(!Array.isArray(path) || !path.length || path.length>32)return;
  let n=d.body;
  for(let index of path) {
    if(!Number.isSafeInteger(index) || index<0)return;
    n=n.children[index];
    if(!n)return;
  }
  let b=n.getBoundingClientRect();
  if(b.width && b.height)return [b.left+d.defaultView.scrollX,b.top+d.defaultView.scrollY];
}
function frame(v,page) {
  let w=v._iframeWindow, d=w.document;
  if (page==null) {
    let el=d.documentElement, scale=Number(el.style.getPropertyValue("--scale")) || v.scale || 1;
    return {el, width:el.clientWidth,height:el.scrollHeight,scale,
      point:(x,y)=>[x+w.scrollX,y+w.scrollY],
      anchor([x,y]) {
        let path=blockAt(d,x-w.scrollX,y-w.scrollY),origin=blockOrigin(d,path);
        if(origin)return {path,dx:(x-origin[0])/scale,dy:(y-origin[1])/scale};
      },
      project(g) {
        let a=g.anchor,origin=blockOrigin(d,a?.path);
        let x=g.x*scale,y=g.y*scale;
        if(origin && Number.isFinite(a.dx) && Number.isFinite(a.dy)) {
          x=origin[0]+a.dx*scale;
          y=origin[1]+a.dy*scale;
        }
        return [x,y,g.w*scale,g.h*scale];
      },
      store:box=>box.map(n=>n/scale)};
  }
  let pv=w.PDFViewerApplication.pdfViewer.getPageView(page);
  if (!pv?.viewport || !pv.div.clientWidth) return null;
  let el=pv.div, vp=pv.viewport, width=el.clientWidth,height=el.clientHeight;
  let sx=width/vp.width, sy=height/vp.height;
  function rect([x,y],[u,v]) {
    return [Math.min(x,u),Math.min(y,v),Math.abs(u-x),Math.abs(v-y)];
  }
  return {el,width,height,
    point(x,y) {
      let b=el.getBoundingClientRect();
      return [x-b.left-el.clientLeft,y-b.top-el.clientTop];
    },
    project(g) {
      let pt=(x,y)=>vp.convertToViewportPoint(x,y).map((n,i)=>n*(i?sy:sx));
      return rect(pt(g.x,g.y),pt(g.x+g.w,g.y+g.h));
    },
    store([x,y,a,b]) {
      return rect(vp.convertToPdfPoint(x/sx,y/sy),vp.convertToPdfPoint((x+a)/sx,(y+b)/sy));
    }};
}
function position(g) {
  return g.page==null ? {type:"CssSelector",value:"body > :first-child",pasteLayer:g}
    : {pageIndex:g.page,rects:[[g.x,g.y+g.h-12,g.x+12,g.y+g.h]],pasteLayer:g};
}
function order(g) {
  return g.page==null ? String(Math.round(g.y)).padStart(8,"0")
    : String(g.page).padStart(5,"0")+"|000000|00000";
}

async function insert(item,v,page,x,y,bytes) {
  if (!item.isEditable() || !item.library.filesEditable) throw Error("此文库没有写入权限。");
  let f=frame(v,page), [left,top]=f.point(x,y);
  let img=Z.getMainWindow().document.createElementNS("http://www.w3.org/1999/xhtml","img");
  img.src=dataURL(bytes);
  await img.decode();
  let k=Math.min(1,320/img.naturalWidth,f.width/img.naturalWidth,f.height/img.naturalHeight);
  let w=img.naturalWidth*k,h=img.naturalHeight*k;
  let display=[clamp(left,0,f.width-w),clamp(top,0,f.height-h),w,h];
  let box=f.store(display),anchor=f.anchor?.(display);
  let note=new Z.Item("note");
  note.libraryID=item.libraryID;
  if (item.parentID) note.parentID=item.parentID;
  note.setNote("<p>PasteLayer · "+item.key+"</p>");
  await note.saveTx({skipSelect:true});
  try {
    let file=await Z.Attachments.importEmbeddedImage({
      blob:new Blob([bytes],{type:"image/png"}),parentItemID:note.id,saveOptions:{skipSelect:true}
    });
    note.setNote('<div data-schema-version="9"><p>PasteLayer · '+item.key+'</p><p><img data-attachment-key="'+file.key+'" width="320"></p></div>');
    await note.saveTx({skipSelect:true});
    let g={version:1,note:note.key,image:file.key,page,anchor,x:box[0],y:box[1],w:box[2],h:box[3]};
    return await Z.Annotations.saveFromJSON(item,{key:Z.Utilities.generateObjectKey(),type:"note",
      comment:"📎 PasteLayer",color:"#2ea8e5",pageLabel:page==null?"":String(page+1),
      sortIndex:order(g),position:position(g)});
  } catch(e) {
    note.deleted=true;
    await note.saveTx();
    throw e;
  }
}

async function removeRecord(a) {
  // Keep the backing note recoverable, even if the user has edited it.
  await a.eraseTx();
}

async function exportCopy(item,path) {
  let list=records(item);
  if (!list.length) throw Error("当前文档没有粘贴图片。");
  let original=await item.getFilePathAsync();
  if (!original || original.toLowerCase()===path.toLowerCase()) throw Error("请选择新的导出文件。");
  if (item.isPDFAttachment()) {
    if (!lib) {
      let scope={Uint8Array,ArrayBuffer,setTimeout,clearTimeout,TextDecoder,TextEncoder};
      Services.scriptloader.loadSubScript(baseURI+"pdf-lib.min.js",scope);
      lib=scope.PDFLib;
    }
    const Bytes=lib.PDFHexString.of("00").asBytes().constructor;
    let pdf=await lib.PDFDocument.load(new Bytes(await IOUtils.read(original)));
    for (let {g} of list) {
      let image=await pdf.embedPng(new Bytes(await imageBytes(item,g)));
      pdf.getPage(g.page).drawImage(image,{x:g.x,y:g.y,width:g.w,height:g.h});
    }
    await IOUtils.write(path,await pdf.save(),{tmpPath:path+"."+Z.Utilities.generateObjectKey()+".part"});
  } else {
    let source=await IOUtils.readUTF8(original);
    let doc=new DOMParser().parseFromString(source,"text/html");
    for (let {g} of list) {
      let img=doc.createElement("img");
      img.src=dataURL(await imageBytes(item,g));
      img.style.cssText="position:absolute!important;z-index:2147483646!important;max-width:none!important;"+
        ["left","top","width","height"].map((n,i)=>n+":"+[g.x,g.y,g.w,g.h][i]+"px!important").join(";");
      doc.documentElement.append(img);
    }
    await IOUtils.writeUTF8(path,"<!doctype html>\n"+doc.documentElement.outerHTML,{tmpPath:path+"."+Z.Utilities.generateObjectKey()+".part"});
  }
}

async function pick(item) {
  let fp=Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  fp.init(Z.getMainWindow().browsingContext,"导出含图片的副本",Ci.nsIFilePicker.modeSave);
  let ext=item.isPDFAttachment()?"pdf":"html";
  fp.defaultExtension=ext;
  fp.defaultString=item.attachmentFilename.replace(/\.[^.]+$/,"")+"-PasteLayer."+ext;
  fp.appendFilter(ext.toUpperCase(),"*."+ext);
  let result=await new Promise(resolve=>fp.open(resolve));
  if (result!==Ci.nsIFilePicker.returnCancel) await exportCopy(item,fp.file.path);
}


function place(el,[x,y,w,h]) {
  Object.assign(el.style,{left:x+"px",top:y+"px",width:w+"px",height:h+"px"});
}

function session(r,v) {
  let item=r._item, w=v._iframeWindow,d=w.document, outer=r._iframeWindow.document;
  // Clean up legacy UI left by a hot upgrade. Never delete library items here.
  for(let b of outer.querySelectorAll(".toolbar button[title='导出含粘贴图片的副本']"))
    if(b.textContent==="导出图片版")b.remove();
  for(let n of d.querySelectorAll("div[data-pos]")) {
    if(!n.querySelector(":scope > button[title='删除图片']") || n.firstElementChild?.localName!=="img")continue;
    try { if(JSON.parse(n.dataset.pos)?.pasteLayer?.version===1)n.remove(); } catch {}
  }
  let pdf=r._type==="pdf", nodes=new Map(), cursor, selected, drag, closed=false;
  let create=(tag,doc=d)=>doc.createElementNS("http://www.w3.org/1999/xhtml",tag);
  let button=create("button",outer);
  button.title="导出含粘贴图片的副本";
  button.textContent="导出图片版";
  button.style.cssText="font:inherit;font-size:12px;white-space:nowrap;padding:4px 8px;border-radius:5px;background:#2469b4;color:white;cursor:pointer;width:auto";
  button.onclick=()=>pick(item).catch(fail);
  function select(el) {
    if(selected) selected.style.outline="";
    selected=el;
    for(let n of nodes.values()) {
      for(let control of n.querySelectorAll('button,[data-resize]'))
        control.style.display=n===el?'block':'none';
    }
    if(el) el.style.outline="2px solid #287bd4";
  }
  // PDF.js clears page children during zoom. Reattach the decoded image in
  // the same mutation checkpoint, before the browser paints the next frame.
  let watchers=new Map(), legacyAnchors=new WeakMap();
  function detach(el) {
    watchers.get(el)?.observer.disconnect();
    watchers.delete(el);
    el.remove();
  }
  function attach(el,f,g) {
    if(pdf && watchers.get(el)?.page!==f.el) {
      watchers.get(el)?.observer.disconnect();
      let page=f.el;
      let observer=new w.MutationObserver(()=>{
        if(!closed && !el.isConnected && page.isConnected && watchers.get(el)?.page===page)page.append(el);
      });
      observer.observe(page,Cu.cloneInto({childList:true},w));
      watchers.set(el,{observer,page});
    }
    if(el.parentNode!==f.el)f.el.append(el);
    if(pdf) {
      let [x,y,b,h]=f.project(g);
      // Percentages follow the page even between PDF.js rendering passes.
      Object.assign(el.style,{left:x/f.width*100+"%",top:y/f.height*100+"%",
        width:b/f.width*100+"%",height:h/f.height*100+"%"});
    } else {
      // Older notes only have document coordinates. Infer their nearby block
      // when visible at 100%, without writing to the library during zoom.
      if(!g.anchor && f.scale===1 && !legacyAnchors.has(el)) {
        let x=g.x-w.scrollX,y=g.y-w.scrollY;
        if(x>=0 && x<w.innerWidth && y>=0 && y<w.innerHeight)
          legacyAnchors.set(el,f.anchor([g.x,g.y]));
      }
      g.anchor ??= legacyAnchors.get(el);
      place(el,f.project(g));
    }
  }
  function make(rec) {
    let {a,g}=rec,el=create("div"),img=create("img"),del=create("button"),handle=create("div");
    el.style.cssText="all:initial;position:absolute;z-index:2147483600;cursor:move;user-select:none;touch-action:none;display:block;pointer-events:auto";
    img.style.cssText="all:initial;display:block;width:100%;height:100%;pointer-events:none";
    img.alt="等待图片同步";
    del.textContent="×";del.title="删除图片";
    del.style.cssText="all:initial;position:absolute;right:0;top:0;width:21px;height:21px;border-radius:50%;background:#bd3434;color:white;cursor:pointer;text-align:center;font:18px/20px sans-serif";
    handle.style.cssText="all:initial;position:absolute;right:-3px;bottom:-3px;width:14px;height:14px;border-radius:3px;background:#287bd4;cursor:nwse-resize";
    el.append(img,del);
    for(let side of ["left","right","top","bottom"]) {
      let grip=create("div"), horizontal=side==="left" || side==="right";
      grip.dataset.resize=side;
      grip.title=horizontal?"调整宽度":"调整高度";
      grip.style.cssText="all:initial;display:none;position:absolute;background:#287bd4;border-radius:4px;box-shadow:0 0 0 1px white;"+
        side+":-4px;"+(horizontal
          ?"top:50%;transform:translateY(-50%);width:10px;height:18px;cursor:ew-resize"
          :"left:50%;transform:translateX(-50%);width:18px;height:10px;cursor:ns-resize");
      el.append(grip);
    }
    handle.dataset.resize="corner";handle.title="等比缩放";el.append(handle);
    handle.style.display=del.style.display='none';
    function load() {
      imageBytes(item,g).then(bytes=>{img.src=dataURL(bytes);}).catch(e=>{
        el.title=e.message;
        if(!closed && nodes.get(a.key)===el) setTimeout(()=>{if(!closed && nodes.get(a.key)===el)load()},10000);
      });
    }
    load();
    el.onpointerdown=e=>{
      e.stopPropagation();e.preventDefault();
      if(e.button!==0 || !a.isEditable())return;
      select(el);
      if(e.target.localName==='button') {removeRecord(a).catch(fail);return;}
      let f=frame(v,g.page);
      if(!pdf)g.anchor ??= legacyAnchors.get(el);
      drag={el,id:e.pointerId,f,box:f.project(g),x:e.clientX,y:e.clientY,resize:e.target.dataset?.resize};
      if(e.isTrusted)el.setPointerCapture(e.pointerId);
    };
    el.onpointermove=e=>{
      if(drag?.el!==el || drag.id!==e.pointerId)return;
      e.stopPropagation();
      let {f,box,resize}=drag,[x,y,b,h]=box,dx=e.clientX-drag.x,dy=e.clientY-drag.y;
      if(resize==="left") {
        let right=x+b;
        x=clamp(x+dx,0,right-Math.min(b,40));
        b=right-x;
      } else if(resize==="right") {
        b=clamp(b+dx,Math.min(b,40),f.width-x);
      } else if(resize==="top") {
        let bottom=y+h;
        y=clamp(y+dy,0,bottom-Math.min(h,40));
        h=bottom-y;
      } else if(resize==="bottom") {
        h=clamp(h+dy,Math.min(h,40),f.height-y);
      } else if(resize==="corner") {
        let k=clamp(1+(dx*b+dy*h)/(b*b+h*h),Math.min(1,40/Math.min(b,h)),Math.min((f.width-x)/b,(f.height-y)/h));
        b*=k;h*=k;
      } else {
        x=clamp(x+dx,0,f.width-b);y=clamp(y+dy,0,f.height-h);
      }
      place(el,drag.next=[x,y,b,h]);
    };
    el.onpointerup=e=>{
      if(drag?.el!==el || drag.id!==e.pointerId)return;
      e.stopPropagation();
      let {next,f}=drag;drag=null;
      if(!next)return;
      [g.x,g.y,g.w,g.h]=f.store(next);
      if(!pdf)g.anchor=f.anchor(next);
      a.annotationPosition=JSON.stringify(position(g));
      a.annotationSortIndex=order(g);
      a.saveTx({skipSelect:true}).catch(fail);
    };
    el.onpointercancel=()=>{drag=null;};
    el.onclick=e=>e.stopPropagation();
    return el;
  }
  function refresh() {
    if(closed || !active)return;
    if(!button.isConnected) outer.querySelector(".toolbar .end")?.prepend(button);
    let keep=new Set();
    for(let rec of records(item)) {
      let {a,g}=rec,f=frame(v,g.page);
      keep.add(a.key);
      if(!f)continue;
      let el=nodes.get(a.key);
      if(drag?.el===el && el)continue;
      if(!el || el.dataset.pos!==a.annotationPosition) {
        let was=el && selected===el;
        if(el)detach(el);
        el=make(rec);nodes.set(a.key,el);el.dataset.pos=a.annotationPosition;
        if(was)select(el);
      }
      attach(el,f,g);
    }
    for(let [id,n] of nodes)if(!keep.has(id)){if(selected===n)select(null);detach(n);nodes.delete(id);}
  }
  function move(e) {
    let p=e.target.closest?.(".page[data-page-number]");
    cursor=pdf&&!p?null:[pdf?Number(p.dataset.pageNumber)-1:null,e.clientX,e.clientY];
  }
  function down(e) {if(!selected?.contains(e.target))select(null);}
  function key(e) {
    if(closed || !active)return;
    if(!e.isTrusted || e.defaultPrevented || e.repeat || e.target.isContentEditable || e.target.closest?.("input,textarea,[contenteditable=true]"))return;
    if(selected && (e.key==="Delete" || e.key==="Backspace")) {
      e.preventDefault();e.stopPropagation();
      let a=records(item).find(({a})=>nodes.get(a.key)===selected)?.a;
      if(a?.isEditable())removeRecord(a).catch(fail);
    }
    if(!cursor || !e.ctrlKey || e.altKey || e.shiftKey || e.code!=="KeyV")return;
    try {
      let bytes=clipboardPNG(w);
      if(!bytes)return;
      e.preventDefault();e.stopPropagation();
      insert(item,v,...cursor,bytes).then(refresh).catch(fail);
    } catch(err){fail(err);}
  }
  let zoomObserver,layoutObserver,contentObserver;
  if(!pdf) {
    zoomObserver=new w.MutationObserver(refresh);
    zoomObserver.observe(d.documentElement,Cu.cloneInto({attributes:true,attributeFilter:["style"]},w));
    layoutObserver=new w.ResizeObserver(refresh);
    layoutObserver.observe(d.body);
    // Reflow can move a paragraph without changing the body's total height.
    // Our own overlays live outside body, so positioning them cannot retrigger this.
    contentObserver=new w.MutationObserver(changes=>{
      if(changes.some(c=>!c.target.closest?.("#annotation-overlay")))refresh();
    });
    contentObserver.observe(d.body,Cu.cloneInto({subtree:true,childList:true,
      characterData:true,attributes:true,attributeFilter:["style","class","hidden","open"]},w));
  }
  d.addEventListener("pointermove",move,true);
  d.addEventListener("pointerdown",down,true);
  w.addEventListener("keydown",key,true);
  outer.addEventListener("keydown",key,true);
  return {v,d,refresh,close(){
    if(closed)return;
    closed=true;
    // A replaced inner frame can be a dead object while the toolbar survives.
    try{button.remove();}catch{}
    try{outer.removeEventListener("keydown",key,true);}catch{}
    zoomObserver?.disconnect();layoutObserver?.disconnect();contentObserver?.disconnect();
    for(let el of nodes.values())detach(el);
    d.removeEventListener("pointermove",move,true);
    d.removeEventListener("pointerdown",down,true);
    w.removeEventListener("keydown",key,true);
  }};
}

function scan() {
  if(!active)return;
  let readers=Z.Reader._readers;
  for(let [r,s] of sessions)if(!readers.includes(r) || s.v!==r._internalReader?._primaryView || s.d!==s.v._iframeWindow?.document){
    sessions.delete(r);try{s.close()}catch{}
  }
  for(let r of readers)try{
    if(!["pdf","snapshot"].includes(r._type))continue;
    let v=r._internalReader?._primaryView;
    if(!v?._iframeWindow?.document.body)continue;
    if(!sessions.has(r)) {
      let d=v._iframeWindow.document;
      if([...sessions.values()].some(s=>s.d===d))continue;
      sessions.set(r,session(r,v));
    }
    sessions.get(r).refresh();
  }catch(e){Z.logError(e)}
}
async function startup({rootURI}) {
  shutdown();
  let token=generation;
  // Zotero may construct a new plugin sandbox while reader tabs stay open.
  try{Z[ownerKey]?.stop();}catch{}
  Z[ownerKey]={stop:shutdown};
  baseURI=rootURI;
  await Z.initializationPromise;
  if(token!==generation)return;
  active=true;
  timer=setInterval(scan,500);
  scan();
}
function shutdown() {
  generation++;
  active=false;
  if(Z[ownerKey]?.stop===shutdown)delete Z[ownerKey];
  clearInterval(timer);
  for(let s of sessions.values())try{s.close()}catch{}
  sessions.clear();
}
function install(){}
function uninstall(){shutdown();}
