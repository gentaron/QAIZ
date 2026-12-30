(()=>{
const $=id=>document.getElementById(id), still=matchMedia('(prefers-reduced-motion:reduce)').matches;
const clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v));
// 宣言文を2文字ずつに割る
const say=$('say'), txt=say.textContent; say.textContent='';
const red=txt.indexOf('動くもの');
const words=(txt.match(/.{1,2}/g)||[]).map((w,i)=>{const s=document.createElement('span');s.textContent=w;if(i*2>=red&&i*2<red+18)s.className='r';say.appendChild(s);return s});
// 粒子の雲
const cv=$('cloud'), cx=cv.getContext('2d'), hero=$('hero');
let W,H,P=[],mx=-999,my=-999,T=0;
function build(){
  const d=Math.min(devicePixelRatio||1,2);W=hero.clientWidth;H=hero.clientHeight;cv.width=W*d;cv.height=H*d;cx.setTransform(d,0,0,d,0,0);
  const o=document.createElement('canvas');o.width=W;o.height=H;const c=o.getContext('2d');
  let fs=Math.min(W*.27,H*.42);c.font=`900 ${fs}px Archivo, Arial Black, sans-serif`;
  const m=c.measureText('HRCL').width;if(m>W*.9){fs*=W*.9/m;c.font=`900 ${fs}px Archivo, Arial Black, sans-serif`}
  c.textAlign='center';c.textBaseline='middle';c.fillText('HRCL',W/2,H*.38);
  const px=c.getImageData(0,0,W,H).data, gap=W<700?3:5, old=P;P=[];
  for(let y=0;y<H;y+=gap)for(let x=0;x<W;x+=gap)if(px[(y*W+x)*4+3]>128){
    const q=old[P.length];P.push({hx:x,hy:y,x:q?q.x:Math.random()*W,y:q?q.y:Math.random()*H,vx:0,vy:0,p:Math.random()*6.28,s:gap*.62,c:Math.random()<.12?'#ffd7dd':'#ff1f3d'})}
  if(P.length)document.documentElement.classList.add('ready');
}
function draw(){
  const k=clamp(scrollY/(H*.85));
  if(scrollY<H){
    cx.clearRect(0,0,W,H);
    for(const q of P){
      const tx=q.hx+Math.cos(q.p*3)*k*W*.6+(still?0:Math.sin(T+q.p)*1.6), ty=q.hy+Math.sin(q.p*5)*k*H*.5-k*H*.2+(still?0:Math.cos(T*.8+q.p)*1.6);
      if(still){q.x=tx;q.y=ty}else{
        const dx=q.x-mx,dy=q.y-my,r=dx*dx+dy*dy;if(r<12000){const f=(12000-r)/12000*2.4/(Math.sqrt(r)+1);q.vx+=dx*f;q.vy+=dy*f}
        q.vx=(q.vx+(tx-q.x)*.022)*.86;q.vy=(q.vy+(ty-q.y)*.022)*.86;q.x+=q.vx;q.y+=q.vy}
      cx.globalAlpha=1-k*.8;cx.fillStyle=q.c;cx.fillRect(q.x,q.y,q.s,q.s);
    }
  }
}
const at=e=>{const r=cv.getBoundingClientRect();mx=e.clientX-r.left;my=e.clientY-r.top};
hero.addEventListener('pointermove',at);hero.addEventListener('pointerdown',at);
for(const t of['pointerleave','pointerup','pointercancel'])hero.addEventListener(t,()=>{mx=my=-999});
// スクロール連動 (目標値へ少しずつ寄せて滑らかに)
const rail=$('rail'),works=$('works'),line=$('line'),big=$('big'),lis=[...$('areas').children],discs=[...rail.querySelectorAll('i')];
let eased=0;
function frame(){
  T+=.016;const vh=innerHeight;
  const wr=works.getBoundingClientRect(), goal=clamp(-wr.top/(wr.height-vh));
  eased=still?goal:eased+(goal-eased)*.1;
  // 各パネルで一度止まる
  const s=clamp(eased*1.15-.07)*2, i=Math.floor(s), f=s-i, snap=i+f*f*f*(f*(f*6-15)+10);
  rail.style.transform=`translate3d(${-snap*100/3}%,0,0)`;
  discs.forEach((d,n)=>d.style.transform=`translate3d(${(n-snap)*18}vw,0,0) rotate(${(snap-n)*70+T*4*(still?0:1)}deg)`);
  const sr=say.getBoundingClientRect(), on=clamp((vh*.85-sr.top)/(sr.height+vh*.3))*words.length;
  words.forEach((w,n)=>w.classList.toggle('on',n<on));
  lis.forEach(l=>{const r=l.getBoundingClientRect();l.classList.toggle('on',r.top<vh*.62&&r.bottom>vh*.38)});
  const lr=line.getBoundingClientRect();line.style.setProperty('--t',clamp((vh*.6-lr.top)/lr.height));
  const br=big.getBoundingClientRect();big.style.fontStretch=(62+63*clamp((vh-br.top)/(vh*.7)))+'%';
  $('prog').style.transform=`scaleX(${clamp(scrollY/(document.documentElement.scrollHeight-vh))})`;
  draw();requestAnimationFrame(frame);
}
(document.fonts?document.fonts.load('900 100px Archivo').catch(()=>{}):Promise.resolve()).then(()=>{build();frame()});
let lw=innerWidth;addEventListener('resize',()=>{if(innerWidth!==lw){lw=innerWidth;build()}});
// 道具
$('url').textContent=location.origin+'/api/mcp?key=あなたの招待キー';
$('loss').addEventListener('input',e=>{const v=+e.target.value;$('lv').textContent=v;$('out').textContent='+'+((1/(1-v/100)-1)*100).toLocaleString('en-US',{maximumFractionDigits:2})+'%'});
$('copy').addEventListener('click',e=>{const b=e.currentTarget;navigator.clipboard.writeText($('url').textContent).then(()=>b.textContent='コピーしました').catch(()=>b.textContent='長押しでコピーしてください')});
})();
