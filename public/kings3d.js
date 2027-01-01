/* BARGO Lite · Kings Cup 3D table. A persistent layer behind the app UI.
   The server decides everything (which card is where, who drew, who cracked). This file only draws the current state and animates the changes,
   so every player sees the same pulls, the same cards tucked under the can's tab, and the same crack. */
(function(){
'use strict';
const N=52, RC=1.95, CW=.64, CH=.9, CD=.012, TUCK_S=1.0, TILT=.3;
const RANKS=['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
const SUITS=[['♠','#15121c'],['♥','#d6244a'],['♦','#d6244a'],['♣','#15121c']];
let THREE_=null, renderer, scene, camera, can, canPivot, fanG, tabPivot, opening, foam, ringG, box, canvas, raf=0, running=false, built=false;
const orb={az:.4,el:.62,dist:7.6,tdist:7.6,vaz:0}, TARGET={x:0,y:1.7,z:0};
let cards=[], tabCards=[], gid=null, cur=null, sel=-1, canPick=false, crackDone=false, shake=0, spray=0, lastGone=0, hz=0;
const phys={tx:0,tz:0,vx:0,vz:0};
const api={onSelect:null};
let pGeo,pPos,pVel,pLife,PN=620;

/* ----------------------------------------------------------- loading */
api.load=function(cb){
  if(window.THREE){ THREE_=window.THREE; return cb&&cb(); }
  const s=document.createElement('script'); s.src='/three.min.js'; s.onload=()=>{ THREE_=window.THREE; cb&&cb(); }; s.onerror=()=>cb&&cb(new Error('three')); document.head.appendChild(s);
};

/* ----------------------------------------------------------- textures */
function rr(g,x,y,w,h,r){ g.beginPath(); g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r); g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath(); }
function faceTex(r,s){ const T=THREE_, c=document.createElement('canvas'); c.width=256; c.height=360; const g=c.getContext('2d'), rank=RANKS[r], col=SUITS[s][1], suit=SUITS[s][0], F='"Segoe UI Symbol","DejaVu Sans",Arial,sans-serif';
  g.fillStyle='#fbf7ee'; rr(g,0,0,256,360,22); g.fill(); g.strokeStyle='#c99a2e'; g.lineWidth=5; rr(g,5,5,246,350,18); g.stroke(); g.strokeStyle='rgba(120,70,0,.35)'; g.lineWidth=1.5; rr(g,12,12,232,336,12); g.stroke();
  g.fillStyle=col; g.textAlign='center'; g.font='900 64px Georgia,serif'; g.fillText(rank,44,66); g.font='48px '+F; g.fillText(suit,44,116);
  g.save(); g.translate(256,360); g.rotate(Math.PI); g.font='900 64px Georgia,serif'; g.fillText(rank,44,66); g.font='48px '+F; g.fillText(suit,44,116); g.restore();
  if('JQK'.includes(rank)){ g.strokeStyle=col; g.lineWidth=3; rr(g,58,84,140,192,10); g.stroke(); g.font='900 120px Georgia,serif'; g.fillText(rank,128,208); g.font='60px '+F; g.fillText(suit,128,262); if(rank==='K'){ g.fillStyle='#e0a81a'; g.font='46px Arial'; g.fillText('♛',128,130); } }
  else if(rank==='A'){ g.font='170px '+F; g.fillText(suit,128,225); }
  else { const n=+rank, cols=[78,128,178]; const L={2:[[1,0],[1,4]],3:[[1,0],[1,2],[1,4]],4:[[0,0],[2,0],[0,4],[2,4]],5:[[0,0],[2,0],[1,2],[0,4],[2,4]],6:[[0,0],[2,0],[0,2],[2,2],[0,4],[2,4]],7:[[0,0],[2,0],[1,1],[0,2],[2,2],[0,4],[2,4]],8:[[0,0],[2,0],[1,1],[0,2],[2,2],[1,3],[0,4],[2,4]],9:[[0,0],[2,0],[0,1.33],[2,1.33],[1,2],[0,2.66],[2,2.66],[0,4],[2,4]],10:[[0,0],[2,0],[1,.66],[0,1.33],[2,1.33],[0,2.66],[2,2.66],[1,3.33],[0,4],[2,4]]}[n]||[];
    g.font='46px '+F; L.forEach(([x,y])=>{ g.save(); g.translate(cols[x],100+y*40); if(y>2) g.rotate(Math.PI); g.fillText(suit,0,y>2?-8:14); g.restore(); }); }
  const t=new T.CanvasTexture(c); t.colorSpace=T.SRGBColorSpace; t.anisotropy=4; return t; }
function backTex(){ const T=THREE_, c=document.createElement('canvas'); c.width=256; c.height=360; const g=c.getContext('2d');
  const bg=g.createLinearGradient(0,0,256,360); bg.addColorStop(0,'#3a1280'); bg.addColorStop(1,'#0d0430'); g.fillStyle=bg; rr(g,0,0,256,360,22); g.fill();
  const gold=g.createLinearGradient(0,0,256,360); gold.addColorStop(0,'#fff3b0'); gold.addColorStop(.5,'#d9a21b'); gold.addColorStop(1,'#ffe08a');
  g.strokeStyle=gold; g.lineWidth=6; rr(g,10,10,236,340,15); g.stroke(); g.lineWidth=2; rr(g,20,20,216,320,10); g.stroke();
  g.strokeStyle='rgba(255,210,90,.22)'; g.lineWidth=2; for(let i=-360;i<360;i+=26){ g.beginPath(); g.moveTo(i,0); g.lineTo(i+360,360); g.stroke(); g.beginPath(); g.moveTo(i+360,0); g.lineTo(i,360); g.stroke(); }
  const crown=(x,y,sc)=>{ g.save(); g.translate(x,y); g.scale(sc,sc); g.fillStyle=gold; g.shadowColor='#ffb400'; g.shadowBlur=16; g.strokeStyle='#5a3300'; g.lineWidth=2.5; g.beginPath(); g.moveTo(-46,34); g.lineTo(-54,-18); g.lineTo(-26,6); g.lineTo(0,-34); g.lineTo(26,6); g.lineTo(54,-18); g.lineTo(46,34); g.closePath(); g.fill(); g.stroke(); g.shadowBlur=0; g.fillStyle='#ff4d68'; g.beginPath(); g.arc(0,16,7,0,7); g.fill(); g.restore(); };
  g.fillStyle='rgba(8,2,30,.55)'; g.beginPath(); g.arc(128,180,78,0,7); g.fill(); g.strokeStyle=gold; g.lineWidth=3; g.stroke(); crown(128,184,1.35); crown(128,62,.42); g.save(); g.translate(256,360); g.rotate(Math.PI); crown(128,62,.42); g.restore();
  g.fillStyle=gold; g.font='900 22px Impact,Arial Black,sans-serif'; g.textAlign='center'; g.fillText('BARGO LITE',128,300); g.font='700 14px Arial'; g.fillText('KING\'S CUP',128,324);
  const t=new T.CanvasTexture(c); t.colorSpace=T.SRGBColorSpace; t.anisotropy=4; return t; }

/* the label: one panel is 1024px wide and prints twice around the can. `glow` draws only the neon parts, used as an emissive map */
function labelCanvas(glow){ const c=document.createElement('canvas'); c.width=2048; c.height=1024; const g=c.getContext('2d');
  if(glow){ g.fillStyle='#000'; g.fillRect(0,0,2048,1024); } else { const bg=g.createLinearGradient(0,0,0,1024); bg.addColorStop(0,'#05020c'); bg.addColorStop(.38,'#170838'); bg.addColorStop(.72,'#3a1280'); bg.addColorStop(1,'#120626'); g.fillStyle=bg; g.fillRect(0,0,2048,1024); }
  for(let k=0;k<2;k++){ const ox=k*1024; g.save(); g.translate(ox,0); g.beginPath(); g.rect(0,0,1024,1024); g.clip();
    const cx=512,cy=430;
    if(!glow){ /* sunburst rays */ g.save(); g.translate(cx,cy); for(let i=0;i<28;i++){ g.rotate(Math.PI*2/28); g.fillStyle=i%2?'rgba(255,200,80,.15)':'rgba(255,255,255,.04)'; g.beginPath(); g.moveTo(0,0); g.lineTo(-46,-900); g.lineTo(46,-900); g.closePath(); g.fill(); } g.restore();
      const rg=g.createRadialGradient(cx,cy,10,cx,cy,520); rg.addColorStop(0,'rgba(255,190,60,.5)'); rg.addColorStop(1,'rgba(40,0,90,0)'); g.fillStyle=rg; g.fillRect(0,0,1024,1024);
      /* ice crystals + bubbles */ for(let i=0;i<46;i++){ const x=Math.random()*1024,y=40+Math.random()*940,s=6+Math.random()*16; g.fillStyle='rgba(255,225,140,'+(.25+Math.random()*.5)+')'; g.save(); g.translate(x,y); g.rotate(Math.random()*3); g.beginPath(); g.moveTo(0,-s); g.lineTo(s*.35,0); g.lineTo(0,s); g.lineTo(-s*.35,0); g.closePath(); g.fill(); g.restore(); }
      for(let i=0;i<70;i++){ const x=Math.random()*1024,y=560+Math.random()*440,s=2+Math.random()*9; g.strokeStyle='rgba(255,255,255,.55)'; g.lineWidth=1.5; g.beginPath(); g.arc(x,y,s,0,7); g.stroke(); g.fillStyle='rgba(255,255,255,.25)'; g.beginPath(); g.arc(x-s*.3,y-s*.3,s*.3,0,7); g.fill(); } }
    /* mountains */
    const ridge=(pts,fill,stroke,w)=>{ g.beginPath(); g.moveTo(0,1024); pts.forEach(p=>g.lineTo(p[0],p[1])); g.lineTo(1024,1024); g.closePath(); if(!glow){ g.fillStyle=fill; g.fill(); } g.strokeStyle=stroke; g.lineWidth=w; g.lineJoin='round'; g.stroke(); };
    ridge([[0,760],[90,690],[170,740],[300,560],[400,690],[520,610],[650,730],[760,640],[880,720],[1024,650]],'#5a2aa8','#ffd24a',glow?5:3);
    ridge([[0,830],[130,760],[260,830],[400,700],[540,840],[680,770],[820,850],[1024,760]],'#2a0f66','#ffc83a',glow?7:4);
    ridge([[0,930],[160,870],[330,940],[520,880],[720,950],[900,890],[1024,930]],'#0d0430','#e0a81a',glow?6:3);
    if(!glow){ g.fillStyle='#fff'; [[300,560],[520,610],[760,640],[400,700]].forEach(([x,y])=>{ g.beginPath(); g.moveTo(x,y); g.lineTo(x-42,y+58); g.lineTo(x-14,y+50); g.lineTo(x,y+68); g.lineTo(x+16,y+48); g.lineTo(x+40,y+60); g.closePath(); g.fill(); }); }
    /* lightning bolt behind the logo */
    g.save(); g.translate(cx,cy); g.beginPath(); g.moveTo(90,-330); g.lineTo(-120,30); g.lineTo(-10,30); g.lineTo(-90,330); g.lineTo(150,-70); g.lineTo(30,-70); g.closePath();
    if(!glow){ const bg2=g.createLinearGradient(0,-330,0,330); bg2.addColorStop(0,'#fff3b0'); bg2.addColorStop(.5,'#ffc83a'); bg2.addColorStop(1,'#a8620a'); g.fillStyle=bg2; g.globalAlpha=.32; g.fill(); g.globalAlpha=1; }
    g.strokeStyle=glow?'#ffd24a':'rgba(255,225,140,.85)'; g.lineWidth=glow?7:3; g.stroke(); g.restore();
    /* gold foil bands */
    const band=(y,h)=>{ const gr=g.createLinearGradient(0,y,0,y+h); gr.addColorStop(0,'#fff3b0'); gr.addColorStop(.25,'#ffc83a'); gr.addColorStop(.6,'#b8740a'); gr.addColorStop(.85,'#ffd968'); gr.addColorStop(1,'#8a5200'); g.fillStyle=glow?'#ffb400':gr; g.fillRect(0,y,1024,h); };
    band(0,46); band(978,46);
    /* crown emblem */
    g.save(); g.translate(cx,112); g.scale(2.1,2.1); g.fillStyle=glow?'#ffcc33':'#ffd24a'; g.strokeStyle='#5a3300'; g.lineWidth=4; g.beginPath(); g.moveTo(-46,34); g.lineTo(-54,-18); g.lineTo(-26,6); g.lineTo(0,-34); g.lineTo(26,6); g.lineTo(54,-18); g.lineTo(46,34); g.closePath(); g.fill(); g.stroke(); g.restore();
    /* BARGO */
    g.textAlign='center'; g.font='900 250px Impact,"Arial Black",sans-serif'; g.lineJoin='round';
    g.save(); g.shadowColor=glow?'#a55cff':'rgba(10,0,40,.9)'; g.shadowBlur=glow?50:26; g.shadowOffsetY=glow?0:14; g.lineWidth=30; g.strokeStyle=glow?'#8a3cff':'#12052e'; g.strokeText('BARGO',cx,372); g.restore();
    g.lineWidth=12; g.strokeStyle=glow?'#ffd24a':'#ffc83a'; g.strokeText('BARGO',cx,372);
    const tg=g.createLinearGradient(0,170,0,380); tg.addColorStop(0,'#fffbe0'); tg.addColorStop(.42,'#ffd866'); tg.addColorStop(.5,'#b9780e'); tg.addColorStop(.62,'#ffe9a0'); tg.addColorStop(1,'#d19a2a'); g.fillStyle=glow?'#ffe08a':tg; g.fillText('BARGO',cx,372);
    /* LITE banner */
    g.save(); g.translate(cx,470); g.transform(1,0,-.28,1,0,0); const bgold=g.createLinearGradient(0,-64,0,64); bgold.addColorStop(0,'#fff3b0'); bgold.addColorStop(.3,'#ffc83a'); bgold.addColorStop(.7,'#d88a06'); bgold.addColorStop(1,'#ffd968');
    g.fillStyle=glow?'#ffae00':bgold; g.strokeStyle='#3a1f00'; g.lineWidth=8; rr(g,-230,-62,460,124,14); g.fill(); g.stroke();
    g.fillStyle=glow?'#fff6c8':'#1a0840'; g.font='900 128px Impact,"Arial Black",sans-serif'; g.fillText('LITE',0,40); g.restore();
    /* tagline + facts */
    g.fillStyle=glow?'#ffd24a':'#fff1c4'; g.font='900 40px Arial Black,Arial,sans-serif'; g.fillText('♛ BREWED FOR KINGS ♛',cx,562);
    g.font='800 27px Arial,sans-serif'; g.fillStyle=glow?'#c99aff':'#e6d2ff'; g.fillText('ROYAL LAGER  ·  96 CAL  ·  4.2% ALC/VOL',cx,606);
    g.font='800 24px Arial,sans-serif'; g.fillStyle=glow?'#000':'#ffe08a'; g.fillText('12 FL OZ (355 mL)',cx,1006);
    g.restore(); }
  return c; }

/* ----------------------------------------------------------- scene */
function build(parent){
  const T=THREE_;
  box=document.createElement('div'); box.id='k3d'; box.style.cssText='position:fixed;inset:0;z-index:0;display:none;background:radial-gradient(90% 60% at 50% 25%,#2a1668,#07060d 70%);touch-action:none'; parent.insertBefore(box,parent.firstChild);
  canvas=document.createElement('canvas'); canvas.style.cssText='width:100%;height:100%;display:block;touch-action:none'; box.appendChild(canvas);
  renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:'high-performance'}); renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
  renderer.outputColorSpace=T.SRGBColorSpace; renderer.toneMapping=T.ACESFilmicToneMapping; renderer.toneMappingExposure=1.08; renderer.shadowMap.enabled=true; renderer.shadowMap.type=T.PCFSoftShadowMap;
  scene=new T.Scene(); scene.fog=new T.FogExp2(0x0a0814,.03); camera=new T.PerspectiveCamera(42,1,.1,80);
  /* studio reflections for the metal */
  { const c=document.createElement('canvas'); c.width=1024; c.height=512; const g=c.getContext('2d'); const gr=g.createLinearGradient(0,0,0,512); gr.addColorStop(0,'#46508a'); gr.addColorStop(.5,'#1a1838'); gr.addColorStop(1,'#0b0a14'); g.fillStyle=gr; g.fillRect(0,0,1024,512);
    g.fillStyle='#fff'; [[100,80,170,180],[400,50,140,240],[690,90,200,160],[900,70,90,210]].forEach(b=>{ g.globalAlpha=.92; g.fillRect(b[0],b[1],b[2],b[3]); }); g.globalAlpha=.55; g.fillStyle='#ffc861'; g.fillRect(0,380,1024,40); g.fillStyle='#3ab0ff'; g.fillRect(0,300,1024,18);
    const t=new T.CanvasTexture(c); t.mapping=T.EquirectangularReflectionMapping; t.colorSpace=T.SRGBColorSpace; const pm=new T.PMREMGenerator(renderer); scene.environment=pm.fromEquirectangular(t).texture; scene.environmentIntensity=1; }
  scene.add(new T.HemisphereLight(0x9aa6ff,0x2a1020,.55));
  const key=new T.DirectionalLight(0xfff1d8,2.3); key.position.set(-5,11,6); key.castShadow=true; key.shadow.mapSize.set(2048,2048); Object.assign(key.shadow.camera,{left:-7,right:7,top:7,bottom:-7,near:1,far:30}); key.shadow.bias=-.0004; key.shadow.normalBias=.02; scene.add(key);
  const rim=new T.PointLight(0x4aa8ff,70,0,2); rim.position.set(5,4,-5); scene.add(rim); const warm=new T.PointLight(0xffb45a,30,0,2); warm.position.set(0,5.5,0); scene.add(warm);
  /* table */
  const wood=(()=>{ const c=document.createElement('canvas'); c.width=1024; c.height=1024; const g=c.getContext('2d'); g.fillStyle='#4a2a14'; g.fillRect(0,0,1024,1024); for(let i=0;i<260;i++){ g.strokeStyle='rgba('+(20+Math.random()*40|0)+','+(8+Math.random()*20|0)+',4,'+(.08+Math.random()*.14)+')'; g.lineWidth=1+Math.random()*3; g.beginPath(); const y=Math.random()*1024; g.moveTo(0,y); g.bezierCurveTo(300,y+Math.random()*30-15,700,y+Math.random()*30-15,1024,y+Math.random()*20-10); g.stroke(); } const t=new T.CanvasTexture(c); t.colorSpace=T.SRGBColorSpace; return t; })();
  const feltT=(()=>{ const c=document.createElement('canvas'); c.width=1024; c.height=1024; const g=c.getContext('2d'); const gr=g.createRadialGradient(512,512,40,512,512,512); gr.addColorStop(0,'#1f6b4a'); gr.addColorStop(.7,'#12482f'); gr.addColorStop(1,'#0a301f'); g.fillStyle=gr; g.fillRect(0,0,1024,1024); const im=g.getImageData(0,0,1024,1024),d=im.data; for(let i=0;i<d.length;i+=4){ const n=(Math.random()-.5)*16; d[i]+=n; d[i+1]+=n; d[i+2]+=n; } g.putImageData(im,0,0); g.strokeStyle='rgba(255,200,97,.35)'; g.lineWidth=3; g.beginPath(); g.arc(512,512,440,0,7); g.stroke(); const t=new T.CanvasTexture(c); t.colorSpace=T.SRGBColorSpace; return t; })();
  const rail=new T.Mesh(new T.CylinderGeometry(5.5,5.7,.55,96),new T.MeshStandardMaterial({map:wood,roughness:.55,metalness:.05})); rail.position.y=-.3; rail.receiveShadow=true; rail.castShadow=true; scene.add(rail);
  const felt=new T.Mesh(new T.CylinderGeometry(4.85,4.85,.06,96),new T.MeshStandardMaterial({map:feltT,roughness:.95})); felt.position.y=-.04; felt.receiveShadow=true; scene.add(felt);
  const floor=new T.Mesh(new T.CircleGeometry(40,48),new T.MeshStandardMaterial({color:0x0d0b18,roughness:1})); floor.rotation.x=-Math.PI/2; floor.position.y=-.62; floor.receiveShadow=true; scene.add(floor);
  buildCan(); ringG=new T.Group(); scene.add(ringG);
  /* fizz */
  pGeo=new T.BufferGeometry(); pPos=new Float32Array(PN*3); pVel=new Float32Array(PN*3); pLife=new Float32Array(PN); pGeo.setAttribute('position',new T.BufferAttribute(pPos,3)); for(let i=0;i<PN;i++) pPos[i*3+1]=-50;
  const pts=new T.Points(pGeo,new T.PointsMaterial({color:0xfff3c8,size:.075,transparent:true,opacity:.85,depthWrite:false,blending:T.AdditiveBlending})); pts.frustumCulled=false; scene.add(pts);
  buildGauge(); bindInput(); resize(); window.addEventListener('resize',resize); built=true;
}
function buildCan(){
  const T=THREE_, R=.55, alu=new T.MeshStandardMaterial({color:0xd9dde6,metalness:1,roughness:.22}), dark=new T.MeshStandardMaterial({color:0x9aa0ad,metalness:1,roughness:.35}), gold=new T.MeshStandardMaterial({color:0xffc24a,metalness:1,roughness:.2});
  canPivot=new T.Group(); scene.add(canPivot); can=new T.Group(); canPivot.add(can);
  const P=[[0,.10],[.20,.08],[.34,.03],[.40,0],[.45,.02],[.51,.08],[.545,.17],[.55,.26],[.55,1.58],[.54,1.66],[.515,1.76],[.475,1.85],[.43,1.92],[.41,1.97],[.415,2.0],[.435,2.03],[.445,2.052],[.425,2.058],[.405,2.03],[.385,2.0],[.36,1.985],[0,1.985]];
  const body=new T.Mesh(new T.LatheGeometry(P.map(p=>new T.Vector2(p[0],p[1])),72),alu); body.castShadow=true; body.receiveShadow=true; can.add(body);
  const lt=new T.CanvasTexture(labelCanvas(false)); lt.colorSpace=T.SRGBColorSpace; lt.anisotropy=8; const le=new T.CanvasTexture(labelCanvas(true)); le.colorSpace=T.SRGBColorSpace;
  const lbl=new T.Mesh(new T.CylinderGeometry(R+.004,R+.004,1.3,80,1,true),new T.MeshStandardMaterial({map:lt,emissiveMap:le,emissive:0xffffff,emissiveIntensity:.85,metalness:.6,roughness:.26,envMapIntensity:1.3})); lbl.position.y=.93; lbl.castShadow=true; can.add(lbl);
  can.userData.lbl=lbl;
  const bead=new T.Mesh(new T.TorusGeometry(.42,.022,10,48),gold); bead.rotation.x=Math.PI/2; bead.position.y=.02; can.add(bead);
  const shoulder=new T.Mesh(new T.TorusGeometry(.552,.012,8,72),gold); shoulder.rotation.x=Math.PI/2; shoulder.position.y=1.585; can.add(shoulder);
  const rimT=new T.Mesh(new T.TorusGeometry(.43,.024,10,56),gold); rimT.rotation.x=Math.PI/2; rimT.position.y=2.047; can.add(rimT);
  const lid=new T.Mesh(new T.CircleGeometry(.385,56),new T.MeshStandardMaterial({color:0xc9ced9,metalness:1,roughness:.3})); lid.rotation.x=-Math.PI/2; lid.position.y=1.989; can.add(lid);
  const sc=new T.Mesh(new T.TorusGeometry(.2,.006,6,40,Math.PI*1.3),new T.MeshStandardMaterial({color:0x7d8491,metalness:1,roughness:.4})); sc.rotation.x=-Math.PI/2; sc.rotation.z=2.2; sc.position.set(.08,1.992,.02); can.add(sc);
  const os=new T.Shape(); os.absellipse(.1,0,.13,.09,0,Math.PI*2,false,0); opening=new T.Mesh(new T.ShapeGeometry(os,24),new T.MeshBasicMaterial({color:0x0a0604})); opening.rotation.x=-Math.PI/2; opening.position.set(.08,1.9925,0); opening.scale.setScalar(.0001); can.add(opening);
  /* the fan of tucked cards lives on the lid; the pull tab rests on top of it */
  fanG=new T.Group(); fanG.position.set(0,1.992,0); can.add(fanG);
  tabPivot=new T.Group(); tabPivot.position.set(-.02,1.995,0); can.add(tabPivot);
  const ts=new T.Shape(); ts.absellipse(.13,0,.2,.1,0,Math.PI*2,false,0); const hole=new T.Path(); hole.absellipse(.2,0,.085,.05,0,Math.PI*2,true,0); ts.holes.push(hole);
  const tab=new T.Mesh(new T.ExtrudeGeometry(ts,{depth:.012,bevelEnabled:true,bevelSize:.006,bevelThickness:.004,bevelSegments:2,curveSegments:24}),new T.MeshStandardMaterial({color:0xf2d27a,metalness:1,roughness:.18})); tab.rotation.x=-Math.PI/2; tab.position.set(.02,.008,0); tab.castShadow=true; tabPivot.add(tab);
  const rivet=new T.Mesh(new T.CylinderGeometry(.03,.03,.03,18),dark); rivet.position.set(0,.012,0); tabPivot.add(rivet);
  /* condensation */
  const dm=new T.MeshPhysicalMaterial({color:0xffffff,roughness:0,metalness:0,transparent:true,opacity:.45,clearcoat:1,envMapIntensity:1.6}), NN=300, inst=new T.InstancedMesh(new T.SphereGeometry(1,10,8),dm,NN), m4=new T.Matrix4(), q=new T.Quaternion(), s=new T.Vector3(), p=new T.Vector3();
  for(let i=0;i<NN;i++){ const a=Math.random()*Math.PI*2, y=.3+Math.random()*1.28, r=.012+Math.random()*.02; p.set(Math.sin(a)*(R+.008),y,Math.cos(a)*(R+.008)); q.setFromEuler(new T.Euler(0,a,0)); s.set(r,r*(1+Math.random()*1.3),r*.55); m4.compose(p,q,s); inst.setMatrixAt(i,m4); } can.add(inst);
  foam=new T.Group(); foam.position.set(.08,1.99,0); foam.scale.setScalar(.0001); can.add(foam);
  for(let i=0;i<9;i++){ const m=new T.Mesh(new T.SphereGeometry(.07+Math.random()*.05,12,10),new T.MeshStandardMaterial({color:0xfff6dc,roughness:.9})); m.position.set((Math.random()-.5)*.24,Math.random()*.08,(Math.random()-.5)*.16); foam.add(m); }
  const cs=new T.Mesh(new T.CircleGeometry(.9,32),new T.MeshBasicMaterial({color:0,transparent:true,opacity:.35})); cs.rotation.x=-Math.PI/2; cs.position.y=.005; scene.add(cs); can.userData.cs=cs;
}

/* ----------------------------------------------------------- deck ring */
let BACK=null, cardGeo=null, edgeMat=null;
function buildRing(){
  const T=THREE_; if(!BACK){ BACK=backTex(); cardGeo=new T.BoxGeometry(CW,CH,CD); edgeMat=new T.MeshStandardMaterial({color:0xf0ead8,roughness:.8}); }
  cards.forEach(c=>{ c.holder.parent&&c.holder.parent.remove(c.holder); if(c.mesh.parent) c.mesh.parent.remove(c.mesh); }); cards=[];
  tabCards.forEach(c=>{ c.holder.parent&&c.holder.parent.remove(c.holder); }); tabCards=[]; while(ringG.children.length) ringG.remove(ringG.children[0]);
  for(let i=0;i<N;i++){
    const holder=new T.Group(), th=i/N*Math.PI*2+(Math.random()-.5)*.012; holder.rotation.y=th;
    const mats=[edgeMat,edgeMat,edgeMat,edgeMat,new T.MeshStandardMaterial({color:0xfbf7ee,roughness:.6}),new T.MeshStandardMaterial({map:BACK,roughness:.55})];
    const mesh=new T.Mesh(cardGeo,mats); mesh.castShadow=true; mesh.receiveShadow=true; mesh.userData.idx=i;
    const rad=RC+(Math.random()-.5)*.05, base=.035+i*.0042, d0=.085+(Math.random()-.5)*.02; mesh.position.set(0,base,rad); mesh.rotation.x=Math.PI/2+d0; mesh.rotation.z=(Math.random()-.5)*.03;
    holder.add(mesh); ringG.add(holder); cards.push({i,th,holder,mesh,base,rad,d0,lift:0,gone:false,st:'ring',anim:null,faced:false});
  }
  sel=-1; phys.tx=phys.tz=phys.vx=phys.vz=0; cur=null; crackDone=false; lastGone=0; spray=0;
  tabPivot.rotation.z=0; opening.scale.setScalar(.0001); foam.scale.setScalar(.0001); tabPivot.position.y=1.995; fanG.children.slice().forEach(h=>fanG.remove(h)); TARGET.y=1.7; orb.tdist=Math.max(orb.tdist,7.6);
}
function setFace(c,r,s){ const m=c.mesh.material[4]; if(m.map) m.map.dispose(); m.map=faceTex(r,s); m.color.setHex(0xffffff); m.needsUpdate=true; c.faced=true; }

/* ----------------------------------------------------------- state sync */
function showTarget(){ const T=THREE_, f=new T.Vector3(); camera.getWorldDirection(f); const up=new T.Vector3(0,1,0).applyQuaternion(camera.quaternion); return {pos:camera.position.clone().add(f.multiplyScalar(5.6)).add(up.multiplyScalar(-.3)),q:camera.quaternion.clone()}; }
function toScene(c){ const T=THREE_, wp=new T.Vector3(), wq=new T.Quaternion(); c.mesh.getWorldPosition(wp); c.mesh.getWorldQuaternion(wq); c.mesh.parent&&c.mesh.parent.remove(c.mesh); c.holder.parent&&c.holder.parent.remove(c.holder); scene.add(c.mesh); c.mesh.position.copy(wp); c.mesh.quaternion.copy(wq); c.mesh.rotation.setFromQuaternion(wq); }
function tuckTarget(k){ return {y:CH*TUCK_S/2}; }
function addToFan(c,animate){
  const T=THREE_, k=tabCards.length, holder=new T.Group(), pv=new T.Group(); holder.rotation.y=.4; fanG.add(holder); holder.add(pv); pv.position.set(0,.006+k*.0032,.04); pv.rotation.x=1.05; c.holder=holder; c.pv=pv; c.st='tab';
  if(animate){ pv.attach(c.mesh); c.anim={t:0,dur:.85,kind:'tuck',p0:c.mesh.position.clone(),q0:c.mesh.quaternion.clone(),s0:c.mesh.scale.x}; }
  else { if(c.mesh.parent) c.mesh.parent.remove(c.mesh); pv.add(c.mesh); c.mesh.position.set(0,CH*TUCK_S/2,0); c.mesh.rotation.set(0,Math.PI,0); c.mesh.scale.setScalar(TUCK_S); }
  tabCards.push(c);
}
api.sync=function(g,o){
  if(!built||!g) return; o=o||{}; canPick=!!o.canPick; hz=g.hz||0;
  const fresh=!g.gid||g.gid!==gid; if(fresh){ gid=g.gid||'x'; buildRing(); }
  const snap=fresh||!!o.snap;
  /* cards that left the ring */
  g.gone.forEach(i=>{ const c=cards[i]; if(!c||c.gone) return; c.gone=true;
    const isCur=g.cur&&g.cur.i===i;
    if(isCur){ setFace(c,g.cur.r,g.cur.s); cur=c; toScene(c); if(snap){ c.st='show'; const t=showTarget(); c.mesh.position.copy(t.pos); c.mesh.quaternion.copy(t.q); c.mesh.scale.setScalar(.5); } else { c.st='fly'; c.anim={t:0,dur:.75,kind:'out',p0:c.mesh.position.clone(),q0:c.mesh.quaternion.clone()}; } phys.vx+=Math.sin(c.th)*.55; phys.vz+=Math.cos(c.th)*.55; if(!snap) sfx('slide'); }
    else { c.mesh.parent&&c.mesh.parent.remove(c.mesh); c.holder.parent&&c.holder.parent.remove(c.holder); c.st='hidden'; } });
  /* tucked cards: the server lists them in order, face up */
  const tabN=(g.tab||[]).length;
  if(tabN>tabCards.length){
    for(let k=tabCards.length;k<tabN;k++){ const t=g.tab[k]; let c=null;
      if(cur&&g.cur===null&&k===tabN-1&&cur.st!=='tab'&&cur.faced&&cur.mesh.material[4].map&&(cur._r===undefined||true)) c=cur;       // the card everybody just saw goes under the tab
      if(!c||o.snap||fresh){ /* joined mid-game: build the tucked card straight in place */ c=c&&!fresh?c:{i:-1,th:0,holder:null,mesh:new THREE_.Mesh(cardGeo,[edgeMat,edgeMat,edgeMat,edgeMat,new THREE_.MeshStandardMaterial({color:0xfbf7ee,roughness:.6}),new THREE_.MeshStandardMaterial({map:BACK,roughness:.55})]),st:'tab',anim:null,faced:false}; setFace(c,t.r,t.s); c.mesh.castShadow=true; addToFan(c,false); }
      else { if(c.st==='fly'&&c.anim){ /* finish the out-flight instantly */ } addToFan(c,!snap); if(!snap) sfx('flip'); }
      if(c===cur) cur=null; }
    layoutFan(snap); }
  if(!g.cur&&cur&&cur.st!=='tab'&&tabN<=tabCards.length){ /* crack or leave: nothing */ }
  /* the crack */
  if(g.over&&g.cracked&&!crackDone){ crackDone=true; if(snap) crackNow(true); else setTimeout(()=>crackNow(false),cur&&cur.st!=='show'?900:1300); }
  if(!g.over&&crackDone){ crackDone=false; }
  if(g.phase==='play'&&!o.canPick) { if(sel>=0) sel=-1; }
};
function layoutFan(snap){ const n=tabCards.length, step=Math.min(.34,5.4/Math.max(n,1)); tabCards.forEach((c,k)=>{ c.fanA=.4+(k-(n-1)/2)*step; if(snap) c.holder.rotation.y=c.fanA; }); }
let gEl=null, gPct=0, gVec=null;
function buildGauge(){ if(gEl) return; gEl=document.createElement('div'); gEl.id='kgauge'; gEl.style.cssText='position:fixed;left:0;top:0;z-index:1;pointer-events:none;width:220px;margin:-86px 0 0 -110px;will-change:transform';
  let ticks=''; for(let i=0;i<=20;i++){ const a=Math.PI*(1-i/20), r1=i%5?78:74, r2=86, x1=110+Math.cos(a)*r1, y1=100-Math.sin(a)*r1, x2=110+Math.cos(a)*r2, y2=100-Math.sin(a)*r2; ticks+=`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${i%5?'rgba(190,220,255,.45)':'#fff'}" stroke-width="${i%5?1:2}"/>`; }
  gEl.innerHTML=`<svg viewBox="0 0 220 124" width="220" height="124" style="overflow:visible"><defs><linearGradient id="kgg" x1="0" x2="1"><stop offset="0" stop-color="#2bf09a"/><stop offset=".5" stop-color="#ffd24a"/><stop offset="1" stop-color="#ff3b5c"/></linearGradient><filter id="kgf" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
  <path d="M 22 100 A 88 88 0 0 1 198 100" fill="none" stroke="rgba(6,14,34,.7)" stroke-width="20" stroke-linecap="round"/>
  <path d="M 22 100 A 88 88 0 0 1 198 100" fill="none" stroke="rgba(120,180,255,.22)" stroke-width="12" stroke-linecap="round"/>
  <path id="kgarc" d="M 22 100 A 88 88 0 0 1 198 100" fill="none" stroke="url(#kgg)" stroke-width="12" stroke-linecap="round" pathLength="100" stroke-dasharray="0 100" filter="url(#kgf)"/>
  ${ticks}<g id="kgn" transform="rotate(-90 110 100)"><path d="M110 100 L106 96 L110 30 L114 96Z" fill="#fff" filter="url(#kgf)"/></g><circle cx="110" cy="100" r="7" fill="#0a1a3a" stroke="#ffd24a" stroke-width="2.5"/>
  <text x="110" y="82" text-anchor="middle" font-family="Impact,Arial Black,sans-serif" font-size="22" fill="#fff" id="kgt" style="paint-order:stroke;stroke:#061022;stroke-width:3px">0%</text><text x="110" y="121" text-anchor="middle" font-family="Arial Black,sans-serif" font-size="10" letter-spacing="3" fill="#bcd8ff">CAN PRESSURE</text></svg>`;
  document.body.appendChild(gEl); gVec=new THREE_.Vector3(); }
function gaugeTick(dt){ if(!gEl) return; const want=Math.min(1,hz*1.6); gPct+=(want-gPct)*Math.min(1,dt*4); const p=gPct;
  can.localToWorld(gVec.set(0,3.95,0)); gVec.project(camera); const x=(gVec.x*.5+.5)*innerWidth, y=(-gVec.y*.5+.5)*innerHeight, sc=Math.max(.5,Math.min(1.35,7.6/orb.dist*(innerWidth<500?.62:1)));
  gEl.style.transform=`translate(${x}px,${y}px) scale(${sc})`;
  const arc=gEl.querySelector('#kgarc'); arc.setAttribute('stroke-dasharray',`${(p*100).toFixed(1)} 100`); gEl.querySelector('#kgn').setAttribute('transform',`rotate(${(-90+p*180).toFixed(1)} 110 100)`); gEl.querySelector('#kgt').textContent=Math.round(p*100)+'%';
  const hot=p>.7; gEl.style.filter=hot?`drop-shadow(0 0 ${6+Math.sin(performance.now()/120)*4}px rgba(255,59,92,.8))`:'drop-shadow(0 0 5px rgba(90,170,255,.5))'; }
function crackNow(snap){ sfx('crack'); shake=snap?0:1; spray=snap?0:3.2; tween(tabPivot.rotation,'z',1.15,snap?.01:.18); tween2(opening,.13,snap?.01:.25); tween2(foam,1,snap?.01:1.2); if(!snap){ orb.tdist=6.3; TARGET.y=1.6; } else { orb.tdist=6.3; TARGET.y=1.6; } }
function tween(o,k,to,dur){ const f=o[k],t0=performance.now(); (function s(){ const p=Math.min(1,(performance.now()-t0)/(dur*1000)); o[k]=f+(to-f)*(1-Math.pow(1-p,3)); if(p<1) requestAnimationFrame(s); })(); }
function tween2(o,to,dur){ const f=o.scale.x,t0=performance.now(); (function s(){ const p=Math.min(1,(performance.now()-t0)/(dur*1000)); o.scale.setScalar(Math.max(.0001,f+(to-f)*(1-Math.pow(1-p,3)))); if(p<1) requestAnimationFrame(s); })(); }

/* ----------------------------------------------------------- per-frame */
function unbalance(){ let sx=0,sz=0,n=0; cards.forEach(c=>{ if(c.gone){ sx+=Math.sin(c.th); sz+=Math.cos(c.th); n++; } }); return {x:sx/N,z:sz/N,n}; }
function frame(now){ if(!running) return; raf=requestAnimationFrame(frame); const dt=Math.min(.05,(now-(frame.t||now))/1000); frame.t=now;
  /* camera */
  if(!ptrs.size){ orb.az+=orb.vaz*dt; orb.vaz*=Math.pow(.05,dt); } orb.dist+=(orb.tdist-orb.dist)*Math.min(1,dt*6);
  let sx=0; if(shake>0){ shake-=dt*1.6; sx=(Math.random()-.5)*Math.max(0,shake)*.35; }
  camera.position.set(TARGET.x+Math.sin(orb.az)*Math.cos(orb.el)*orb.dist+sx,TARGET.y+Math.sin(orb.el)*orb.dist+sx*.5,TARGET.z+Math.cos(orb.az)*Math.cos(orb.el)*orb.dist); camera.lookAt(TARGET.x,TARGET.y,TARGET.z);
  /* ring cards: selection lift */
  cards.forEach(c=>{ if(c.st!=='ring') return; const t=(sel===c.i)?1:0; c.lift+=(t-c.lift)*Math.min(1,dt*12); c.mesh.position.y=c.base+c.lift*.42; c.mesh.position.z=c.rad+c.lift*.3; c.mesh.rotation.x=Math.PI/2+c.d0+c.lift*.55; });
  /* flying + tucking */
  cards.concat(tabCards).forEach(c=>{ const a=c.anim; if(c.st==='show'&&cur===c){ const t=showTarget(); c.mesh.position.lerp(t.pos,Math.min(1,dt*10)); c.mesh.quaternion.slerp(t.q,Math.min(1,dt*10)); }
    if(!a) return; a.t+=dt; const k=Math.min(1,a.t/a.dur), e=k*k*(3-2*k);
    if(a.kind==='out'){ const t=showTarget(), p=a.p0.clone().lerp(t.pos,e); p.y+=Math.sin(e*Math.PI)*1.1; c.mesh.position.copy(p); c.mesh.quaternion.slerpQuaternions(a.q0,t.q,e); c.mesh.scale.setScalar(1+e*.55); if(k>=1){ c.anim=null; c.st='show'; sfx('flip'); } }
    else if(a.kind==='tuck'){ const k2=tabCards.indexOf(c), tgt=new THREE_.Vector3(0,tuckTarget(k2).y,0), qt=new THREE_.Quaternion().setFromEuler(new THREE_.Euler(0,Math.PI,0)); const p=a.p0.clone().lerp(tgt,e); p.y+=Math.sin(e*Math.PI)*.9*(1-e*.3)*.5; c.mesh.position.copy(p); c.mesh.quaternion.slerpQuaternions(a.q0,qt,e); c.mesh.scale.setScalar(a.s0+(TUCK_S-a.s0)*e); if(k>=1){ c.anim=null; c.mesh.position.copy(tgt); c.mesh.quaternion.copy(qt); sfx('ok'); } } });
  tabCards.forEach(c=>{ if(c.fanA!==undefined) c.holder.rotation.y+=(c.fanA-c.holder.rotation.y)*Math.min(1,dt*5); });
  if(!crackDone){ tabPivot.rotation.z=0; tabPivot.position.y+=(1.997+Math.min(tabCards.length,52)*.0032-tabPivot.position.y)*Math.min(1,dt*6); } gaugeTick(dt);
  /* can: Jenga-style lean toward the gaps, tugs from pulled cards, tipsy sway as the pressure builds */
  const u=unbalance(), f=Math.min(1,u.n/18+.2), tgx=u.x*.9*f, tgz=u.z*.9*f;
  phys.vx+=((tgx-phys.tx)*60-phys.vx*3.2)*dt; phys.vz+=((tgz-phys.tz)*60-phys.vz*3.2)*dt; phys.tx+=phys.vx*dt; phys.tz+=phys.vz*dt;
  const sway=Math.min(1,u.n/30)*.012*Math.sin(now/420)+hz*.01*Math.sin(now/230); canPivot.rotation.z=-(phys.tx*.35)+sway; canPivot.rotation.x=(phys.tz*.35)+sway*.7;
  can.userData.cs.position.x=canPivot.rotation.z*-.6; can.userData.cs.position.z=canPivot.rotation.x*.6;
  /* particles */
  if(spray>0){ spray-=dt; emit(Math.floor(9+spray*6)); } for(let i=0;i<PN;i++){ if(pLife[i]<=0){ pPos[i*3+1]=-50; continue; } pLife[i]-=dt; pVel[i*3+1]-=5.5*dt; pPos[i*3]+=pVel[i*3]*dt; pPos[i*3+1]+=pVel[i*3+1]*dt; pPos[i*3+2]+=pVel[i*3+2]*dt; if(pPos[i*3+1]<.02) pLife[i]=0; } pGeo.attributes.position.needsUpdate=true;
  renderer.render(scene,camera); }
function emit(n){ const T=THREE_; let k=0; for(let i=0;i<PN&&k<n;i++){ if(pLife[i]>0) continue; pLife[i]=1+Math.random()*1.3; const m=canPivot.localToWorld(new T.Vector3(.08+(Math.random()-.5)*.14,2.0,(Math.random()-.5)*.1)); pPos[i*3]=m.x; pPos[i*3+1]=m.y; pPos[i*3+2]=m.z; const a=Math.random()*Math.PI*2, sp=.4+Math.random()*1.8; pVel[i*3]=Math.cos(a)*sp*.5; pVel[i*3+1]=2.4+Math.random()*3.2; pVel[i*3+2]=Math.sin(a)*sp*.5; k++; } }

/* ----------------------------------------------------------- input */
const ptrs=new Map(); let moved=0,downT=0,pinch0=0;
function bindInput(){
  canvas.addEventListener('pointerdown',e=>{ canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId,{x:e.clientX,y:e.clientY}); if(ptrs.size===1){ moved=0; downT=performance.now(); orb.vaz=0; } if(ptrs.size===2){ const [a,b]=[...ptrs.values()]; pinch0=Math.hypot(a.x-b.x,a.y-b.y); } });
  canvas.addEventListener('pointermove',e=>{ const p=ptrs.get(e.pointerId); if(!p) return; const dx=e.clientX-p.x, dy=e.clientY-p.y; p.x=e.clientX; p.y=e.clientY;
    if(ptrs.size===1){ moved+=Math.abs(dx)+Math.abs(dy); orb.az-=dx*.0085; orb.el=Math.max(.14,Math.min(1.42,orb.el+dy*.006)); orb.vaz=-dx*.0085*60; }
    else if(ptrs.size===2){ const [a,b]=[...ptrs.values()], d=Math.hypot(a.x-b.x,a.y-b.y); orb.tdist=Math.max(5,Math.min(15,orb.tdist*(pinch0/d))); pinch0=d; } });
  const up=e=>{ const had=ptrs.has(e.pointerId); ptrs.delete(e.pointerId); if(had&&ptrs.size===0&&moved<8&&performance.now()-downT<400) tap(e.clientX,e.clientY); };
  canvas.addEventListener('pointerup',up); canvas.addEventListener('pointercancel',e=>ptrs.delete(e.pointerId));
  canvas.addEventListener('wheel',e=>{ e.preventDefault(); orb.tdist=Math.max(5,Math.min(15,orb.tdist*(1+e.deltaY*.001))); },{passive:false});
}
const ray=()=>api._ray||(api._ray=new THREE_.Raycaster());
function tap(x,y){ if(!canPick) return; const T=THREE_, v=new T.Vector2(x/innerWidth*2-1,-(y/innerHeight)*2+1); ray().setFromCamera(v,camera);
  const hit=ray().intersectObjects(cards.filter(c=>c.st==='ring'&&!c.gone).map(c=>c.mesh),false)[0];
  if(hit){ const i=hit.object.userData.idx; sel=sel===i?-1:i; sfx('select'); } else sel=-1; api.onSelect&&api.onSelect(sel); }
function resize(){ if(!renderer) return; const w=innerWidth,h=innerHeight; renderer.setSize(w,h,false); camera.aspect=w/h; camera.fov=w/h<.8?52:42; camera.updateProjectionMatrix(); orb.tdist=Math.max(orb.tdist,w/h<.8?8.4:7); }

/* ----------------------------------------------------------- audio */
let AC=null; function ac(){ try{ if(!AC) AC=new (window.AudioContext||window.webkitAudioContext)(); if(AC.state==='suspended') AC.resume(); }catch(e){} return AC; }
function nb(a,sec){ const b=a.createBuffer(1,a.sampleRate*sec,a.sampleRate),d=b.getChannelData(0); for(let i=0;i<d.length;i++) d[i]=Math.random()*2-1; return b; }
function sfx(kind){ if(window.profile&&window.profile.sound===false) return; const a=ac(); if(!a) return; const t=a.currentTime;
  const nz=(sec,type,f0,f1,g0,dur)=>{ const s=a.createBufferSource(); s.buffer=nb(a,sec); const f=a.createBiquadFilter(); f.type=type; f.frequency.setValueAtTime(f0,t); f.frequency.exponentialRampToValueAtTime(f1,t+dur); const g=a.createGain(); g.gain.setValueAtTime(g0,t); g.gain.exponentialRampToValueAtTime(.001,t+dur); s.connect(f); f.connect(g); g.connect(a.destination); s.start(t); s.stop(t+dur+.05); };
  const tone=(fr,fe,dur,g0,ty)=>{ const o=a.createOscillator(); o.type=ty||'sine'; o.frequency.setValueAtTime(fr,t); o.frequency.exponentialRampToValueAtTime(fe,t+dur); const g=a.createGain(); g.gain.setValueAtTime(g0,t); g.gain.exponentialRampToValueAtTime(.001,t+dur); o.connect(g); g.connect(a.destination); o.start(t); o.stop(t+dur+.02); };
  if(kind==='select') tone(520,760,.08,.08,'triangle'); else if(kind==='slide') nz(.4,'bandpass',2400,500,.35,.3); else if(kind==='flip'){ tone(300,180,.12,.09,'triangle'); nz(.2,'highpass',3000,1500,.12,.12); } else if(kind==='ok'){ tone(660,990,.1,.1,'triangle'); nz(.15,'highpass',4000,2000,.1,.08); }
  else if(kind==='crack'){ tone(1700,90,.09,.4,'square'); nz(.3,'highpass',1500,800,.6,.2); setTimeout(()=>{ const a2=ac(); if(!a2) return; const tt=a2.currentTime, s=a2.createBufferSource(); s.buffer=nb(a2,3.4); const f=a2.createBiquadFilter(); f.type='highpass'; f.frequency.value=3800; const g=a2.createGain(); g.gain.setValueAtTime(.001,tt); g.gain.linearRampToValueAtTime(.42,tt+.08); g.gain.exponentialRampToValueAtTime(.001,tt+3.2); s.connect(f); f.connect(g); g.connect(a2.destination); s.start(tt); s.stop(tt+3.4); },70); try{ navigator.vibrate&&navigator.vibrate([60,40,120]); }catch(e){} } }

/* ----------------------------------------------------------- public */
api.mount=function(){ if(built) return; build(document.body); };
api.show=function(on){ if(!built) return; box.style.display=on?'block':'none'; if(gEl) gEl.style.display=on?'block':'none'; if(on&&!running){ running=true; frame.t=0; resize(); raf=requestAnimationFrame(frame); } if(!on&&running){ running=false; cancelAnimationFrame(raf); } };
api.selected=()=>sel; api.clearSel=()=>{ sel=-1; };
api.reset=function(){ gid=null; cur=null; };
api.ready=()=>built;
api.debug=()=>({cards:cards.length,tab:tabCards.length,gid,sel,crackDone});
window.K3=api;
})();
