/* R sound game for children. The microphone is only measured: nothing is recorded, saved or sent. */
(function(){'use strict';
const U={"k_title":"Say rabbit. The rabbit hops.","k_cant_hear":"Can't hear anything yet. Come closer, or tap the word.","k_end10_h":"You reached the carrots","k_end10_p":"Ten hops, and everybody is eating. The night comes next, if you want.","k_listening":"Listening for a voice","k_hop":["Hop. Off we go.","Up on a rock. Wobbly.","Boom. That was a drum.","A frog wants to come too.","All aboard. The train is leaving.","A robot joins. Beep.","A parrot lifts everyone. Hold on.","Over the truck in one jump.","A crown. Who gets to wear it?","Carrots. Everybody stops to eat.","Night now. Shh, the bear is asleep.","Zoom. That car was fast.","A kangaroo joins. Bigger hops now.","Three drums. Boom, boom, boom.","A rose. Stop and smell it.","The bear woke up. He's coming too.","Hop over the bread. No crumbs.","The train again, going the other way.","A rocket. Everybody climb in.","Three, two, one. Up it goes."],"k_who":"Who goes first?","name":"Hop to the Rocket","k_sound_off":"Sound off","k_end10_btn":"Hop into the night","k_end20_h":"Up went the rocket","k_sound_on":"Sound on","mic_h":"Turn on the microphone","k_lead":"Your child says the word and something happens at once, clear R or not. A quiet voice creeps. A big voice hops higher.","k_again_btn":"Pick someone else","mic_btn":"Turn on microphone","k_tap_hint":"The microphone is off. Tap the word each time your child says it.","mic_p":"Your browser will ask to use the microphone. Tap Allow so the game can hear each word.","k_end20_p":"Twenty hops, and all your friends came along. Who should go first next time?","k_clear":"I heard a clear R","close":"Close","k_clear_hint":"Tap when the R was clear. The leader gets an extra high jump.","k_say":"Say","k_grown":"That was ten tries. Say the word slowly yourself, once, so your child hears it. Then stop while it is still fun.","k_start":{"hop":"Start hopping","pile":"Start the pile","band":"Start the band"}};
const HE={rabbit:[0,1],robot:[0,1],rocket:[0,1],parrot:[2,4],frog:[1,2],truck:[1,2]};
const ST=[0,0,'rock','drum','frog','train','robot','parrot','truck','crown','carrot','bear','car','kangaroo','drum','rose','bear','bread','train','rocket',0];
const WH=[0,0,'on','on','jo','ride','jo','jo','ov','ov','ah','ah','ride','jo','on','ah','jo','ov','ride','ah',0];
const JO={4:'frog',6:'robot',7:'parrot',13:'kangaroo',16:'bear'};
const esc=t=>String(t).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const mark=(w,r)=>esc(w.slice(0,r[0]))+'<span class="r">'+esc(w.slice(r[0],r[1]))+'</span>'+esc(w.slice(r[1]));

/* Hears that someone spoke, and how loudly. It cannot tell an R from any other sound. */
function Ear(ctx,stream,on){
  const src=ctx.createMediaStreamSource(stream),an=ctx.createAnalyser();an.fftSize=2048;src.connect(an);
  const B=new Float32Array(2048),step=Math.max(1,Math.round(ctx.sampleRate/12000)),sr=ctx.sampleRate/step;
  let floor=null,warm=[],st='idle',t0=0,peak=-99,voiced=0,quiet=0,fired=false,hold=0;
  const pitched=()=>{const n=Math.floor(2048/step),x=new Float32Array(n);let m=0;for(let i=0;i<n;i++){x[i]=B[i*step];m+=x[i];}m/=n;for(let i=0;i<n;i++)x[i]-=m;
    const lo=Math.floor(sr/450),hi=Math.min(Math.floor(sr/80),n-60);let best=0;
    for(let l=lo;l<=hi;l++){let a=0,e1=0,e2=0;for(let i=0;i+l<n;i++){a+=x[i]*x[i+l];e1+=x[i]*x[i];e2+=x[i+l]*x[i+l];}const c=a/(Math.sqrt(e1*e2)+1e-12);if(c>best)best=c;}return best>.6;};
  const tick=()=>{
    if(ctx.state==='suspended')ctx.resume();
    an.getFloatTimeDomainData(B);let s=0;for(let i=0;i<2048;i++)s+=B[i]*B[i];const db=Math.max(-90,10*Math.log10(s/2048+1e-12)),now=performance.now();
    if(floor===null){warm.push(db);if(warm.length>=12){warm.sort((a,b)=>a-b);floor=Math.min(warm[3],-38);}return;}
    const th=Math.max(floor+10,-54);if(on.level)on.level(Math.max(0,Math.min(1,(db-floor-4)/34)));
    if(document.hidden||now<hold){st='wait';quiet=0;return;}
    const loud=db>th;
    if(st==='wait'){quiet=loud?0:quiet+1;if(quiet>=5){st='idle';voiced=0;}else if(loud&&!pitched())floor=Math.min(floor+.15,-30);return;}
    if(st==='idle'){
      if(loud&&pitched()){if(!voiced){t0=now;peak=-99;}voiced++;peak=Math.max(peak,db);if(voiced>=3){st='in';quiet=0;fired=false;if(on.start)on.start();}}
      else{if(voiced)voiced--;if(!loud)floor+=(db-floor)*(db<floor?.2:.04);else floor=Math.min(floor+.08,-30);}
      return;}
    peak=Math.max(peak,db);quiet=loud?0:quiet+1;
    if(!fired&&(now-t0>280||quiet>=3)){fired=true;if(on.word)on.word(peak);if(st!=='in')return;}
    if(quiet>=12||now-t0>4000){if(now-t0>4000)floor=Math.min(floor+6,-30);st='idle';voiced=0;if(on.end)on.end();}
  };
  const iv=setInterval(tick,25);
  this.hold=ms=>{hold=Math.max(hold,performance.now()+ms);st='wait';quiet=0;voiced=0;};
  this.stop=()=>{clearInterval(iv);try{src.disconnect();}catch(e){}};
}

window.RSoundGame=function(host,base,v){
  v=v?'?v='+v:'';
  const root=host.attachShadow({mode:'open'});
  root.innerHTML='<link rel="stylesheet" href="'+base+'game.css'+v+'"><section class="pk th-child" aria-label="'+esc(U.name)+'"><div class="vw"></div></section>';
  const box=root.querySelector('.pk'),vw=root.querySelector('.vw');
  const S={view:'start',hero:'rabbit',mode:'mic',kn:0,kx:0,stop:false,mute:false,vol:1};
  let A=null,stream=null,ear=null,timers=[],peaks=[],lastHeard=0,lastTry=0,sess=0;
  const later=(ms,f)=>{const my=sess;timers.push(setTimeout(()=>{if(my===sess)f();},ms));};
  const clear=()=>{timers.forEach(clearTimeout);timers=[];};
  const ctx=()=>{A=A||new (window.AudioContext||window.webkitAudioContext)();if(A.state==='suspended')A.resume();return A;};
  const deaf=()=>{if(ear){ear.stop();ear=null;}};
  const micOff=()=>{deaf();if(stream){stream.getTracks().forEach(t=>{t.onended=null;t.stop();});stream=null;}};
function snd(k){if(S.mute)return;try{ctx();const t=A.currentTime+.01;
const tone=(f0,f1,d,v,ty,at)=>{const o=A.createOscillator(),g=A.createGain(),s=t+(at||0);o.type=ty||'sine';o.frequency.setValueAtTime(f0,s);o.frequency.exponentialRampToValueAtTime(f1,s+d);g.gain.setValueAtTime(.0001,s);g.gain.exponentialRampToValueAtTime(v,s+.012);g.gain.exponentialRampToValueAtTime(.0001,s+d);o.connect(g);g.connect(A.destination);o.start(s);o.stop(s+d+.03);};
const air=(d,v,f0,f1)=>{const n=A.createBuffer(1,A.sampleRate*d,A.sampleRate),c=n.getChannelData(0);for(let i=0;i<c.length;i++)c[i]=Math.random()*2-1;const b=A.createBufferSource(),q=A.createBiquadFilter(),g=A.createGain();b.buffer=n;q.type='bandpass';q.frequency.setValueAtTime(f0,t);q.frequency.exponentialRampToValueAtTime(f1,t+d);g.gain.setValueAtTime(v,t);g.gain.exponentialRampToValueAtTime(.0001,t+d);b.connect(q);q.connect(g);g.connect(A.destination);b.start(t);};
if(k==='drum'){tone(150,48,.42,.55);air(.12,.2,900,300);}else if(k==='frog'){tone(190,120,.09,.16,'square');tone(150,95,.13,.16,'square',.12);}else if(k==='robot'){tone(440,440,.08,.1,'square');tone(660,660,.1,.1,'square',.1);}
else if(k==='rocket'){air(1.3,.5,160,1400);tone(60,300,1.2,.18,'sawtooth');}else if(k==='train'){tone(520,500,.3,.1,'triangle');tone(660,640,.3,.1,'triangle');tone(520,500,.45,.1,'triangle',.36);tone(660,640,.45,.1,'triangle',.36);}
else if(k==='parrot'||k==='fly'){air(.5,.25,500,2200);tone(900,1500,.14,.1,'triangle',.1);}else if(k==='win'){[523,659,784,1047].forEach((f,i)=>tone(f,f,.3,.14,'triangle',i*.11));}
else if(k==='soft'){tone(300,360,.16,.08);}else if(k==='crash'){air(.7,.5,1500,200);tone(120,40,.5,.4);}else if(k==='car'||k==='truck'){tone(330,330,.13,.12,'square');tone(330,330,.2,.12,'square',.18);}
else{tone(240,620,.16,.26);tone(150,90,.12,.22,'sine',.34);}}catch(e){}}
  const on=(sel,f)=>vw.querySelectorAll(sel).forEach(e=>e.addEventListener('click',()=>f(e)));
  /* height of whatever is stuck to the top of the window (sale strip, menu) */
  const bar=()=>{let y=0;for(let i=0;i<4;i++){let e=document.elementFromPoint(innerWidth/2,y+2);while(e&&e!==document.body&&!/fixed|sticky/.test(getComputedStyle(e).position))e=e.parentElement;if(!e||e===document.body)break;const r=e.getBoundingClientRect();if(r.bottom<=y||r.bottom>innerHeight*.4)break;y=r.bottom;}return y;};
  const show=(h,focus)=>{vw.innerHTML=h;if(focus!==false){const t=vw.querySelector('[data-f]');if(t){t.tabIndex=-1;t.focus({preventScroll:true});}const q=host.getBoundingClientRect(),y=q.top,b=bar();if(y<b||q.bottom>innerHeight&&y>b+10)scrollBy({top:y-b-10,behavior:'auto'});}};
  const say=c=>'<p class="say '+(c.w.length>8?'long':'')+'">'+mark(c.w,c.r)+'</p>';
  const home=f=>{sess++;clear();micOff();S.view='start';S.kn=S.kx=0;S.stop=false;start(f);};

  function start(f){
    show('<div class="st"><div class="pre" aria-hidden="true"><span class="sun"></span><span class="hl h1"></span><span class="ac1 a-'+S.hero+' lead1"></span><span class="ac1 a-rocket pr2"></span><span class="gd"></span>'+say({w:S.hero,r:HE[S.hero]})+'</div>'+
    '<div class="sf"><h4 class="ttl" data-f>'+esc(U.k_title)+'</h4><p class="lead">'+esc(U.k_lead)+'</p>'+
    '<p class="lab">'+esc(U.k_who)+'</p><div class="hz" role="group" aria-label="'+esc(U.k_who)+'">'+Object.keys(HE).map(k=>'<button type="button" data-hero="'+k+'" aria-label="'+k+'" aria-pressed="'+(S.hero===k)+'"><span class="ac1 a-'+k+'"></span></button>').join('')+'</div>'+
    '<button type="button" class="b p big" data-go>'+esc(U.k_start.hop)+'</button></div></div>',f);
    on('[data-hero]',e=>{S.hero=e.dataset.hero;start(false);vw.querySelector('[data-hero="'+S.hero+'"]').focus({preventScroll:true});});
    on('[data-go]',()=>{ctx();sheet();});
  }
  /* no microphone, or it was refused: the same game, by tapping */
  function tapPlay(){S.mode='tap';ctx();micOff();begin();}
  function lost(){micOff();S.mode='tap';if(S.view==='kid')kidUp();}
  function begin(){sess++;clear();S.view='kid';S.kn=S.kx=0;S.stop=false;S.cont=false;S.vol=1;peaks=[];kid();}
  function sheet(){S.view='mic';
    show('<div class="sh2"><div class="shi"><button type="button" class="x bk1" data-x>'+esc(U.close)+'</button><h3 data-f>'+esc(U.mic_h)+'</h3><p class="d">'+esc(U.mic_p)+'</p><div class="acts"><button type="button" class="b p" data-m>'+esc(U.mic_btn)+'</button></div></div></div>');
    on('[data-x]',()=>home());on('[data-m]',ask);
  }
  function got(s){stream=s;s.getTracks()[0].onended=()=>{if(stream===s)lost();};}
  function ask(){
    const my=++sess;ctx();
    if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){tapPlay();return;}
    const b=vw.querySelector('[data-m]');if(b)b.disabled=true;
    navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:false}}).then(s=>{
      if(my!==sess){s.getTracks().forEach(t=>t.stop());return;}
      got(s);S.mode='mic';begin();
    }).catch(()=>{if(my===sess)tapPlay();});
  }

  /* ---------- children: the hop ---------- */
  const sub=k=>k===S.hero?'rabbit':k;
  function gang(){const kn=S.kn,AB=(kn+S.kx)%2?'A':'B';
    const mv=kn===20&&S.stop?'no':S.kx?'hi':kn>0&&kn<19&&S.vol===0&&![5,10,12,18].includes(kn)?'lo':kn>0&&kn<19&&S.vol===2&&![5,7,12,18].includes(kn)?'hi':({0:'no',3:'hi',5:'ri',7:'fl',11:'lo',12:'ri',13:'hi',14:'hi',15:'lo',18:'ri',19:'in',20:'in'})[kn]||'hp';
    return[S.hero].concat(Object.keys(JO).filter(k=>+k<=kn).map(k=>sub(JO[k]))).map((w,i)=>({w,k:'g g'+i+' '+mv+AB+([2,3,5,12,14,18].includes(kn)?' up':'')}));}
  const obj=()=>{const kn=S.kn;return ST.map((o,i)=>o?{img:WH[i]==='jo'?sub(o):o,k:'ob o'+i+' '+WH[i]+(kn===i?' hit':'')+((WH[i]==='jo'||o==='crown')&&kn>=i?' gone':'')+(i===11&&kn>=16?' gone':'')+(o==='rocket'&&kn>=20?' lift':'')+(kn===i&&WH[i]==='ride'?' go':'')}:null).filter(Boolean).concat([1,2].map(e=>({img:'drum',k:'ob o14 e'+e+(kn===14?' hit':'')})));};
  const sceneK=()=>'sg hop w'+S.kn+(S.kn>=11?' night':'')+(S.kn===20&&S.stop?' landed':'')+(S.kn===5?' wob':'');
  function kid(){
    show('<div class="kd"><div class="kb"><span class="cnt" role="status"></span><span style="flex:1"></span><button type="button" class="x" data-mute></button><button type="button" class="x" data-x>'+esc(U.close)+'</button></div><div class="'+sceneK()+'"><span class="sun"></span><span class="hl h1"></span><span class="hl h2"></span><div class="str" aria-hidden="true">'+'<i></i>'.repeat(8)+'</div><div class="wld">'+obj().map(o=>'<span class="'+o.k+'"><span class="ac1 a-'+o.img+'"></span></span>').join('')+'</div><div class="gang"></div><span class="gd"></span><span class="moon"></span><span class="ac1 a-rocket park"></span></div>'+
    '<div class="kf"><p class="kl" aria-live="polite" data-f></p><div class="kgo"><button type="button" class="ks" data-say><span>'+esc(U.k_say)+'</span> <b>'+mark(S.hero,HE[S.hero])+'</b></button><p class="kst"><span class="lvb" aria-hidden="true"><i></i></span><span class="kstt" role="status"></span></p><div class="kg"><button type="button" class="b w s1" data-clear>'+esc(U.k_clear)+'</button><span class="hint">'+esc(U.k_clear_hint)+'</span></div></div><div class="kend"></div></div></div>');
    on('[data-x]',()=>home());on('[data-mute]',()=>{S.mute=!S.mute;kidUp();});
    on('[data-say]',()=>{if(performance.now()-lastTry>500)tryOne(1,true);});
    on('[data-clear]',()=>{if(S.kn>0&&S.kn<20&&!S.stop){S.kx++;snd('win');if(ear)ear.hold(900);kidUp();}});
    kidUp();if(S.mode==='mic')hear();
  }
  function hear(){deaf();lastHeard=performance.now();const bar=()=>vw.querySelector('.lvb i');
    ear=new Ear(ctx(),stream,{level:v=>{const b=bar();if(b)b.style.transform='scaleX('+v.toFixed(2)+')';if(performance.now()-lastHeard>9000)status(true);},word:p=>{
      lastHeard=performance.now();const m=peaks.slice().sort((a,b)=>a-b)[Math.floor(peaks.length/2)];const v=peaks.length<2?1:p<m-8?0:p>m+7?2:1;peaks.push(p);if(peaks.length>7)peaks.shift();tryOne(v);}});}
  function status(lost){const t=vw.querySelector('.kstt');if(!t)return;t.parentNode.classList.toggle('nomic',S.mode==='tap');const s=S.mode==='tap'?U.k_tap_hint:lost?U.k_cant_hear:U.k_listening;if(t.textContent!==s)t.textContent=s;}
  function tryOne(v){
    if(S.stop||S.kn>=20||S.kn===10&&!S.cont||S.view!=='kid')return;
    S.cont=false;S.vol=v;S.kx=0;S.kn++;lastTry=lastHeard=performance.now();const n=S.kn,o=ST[n];
    const s=S.vol===0&&n!==10&&n!==20?'soft':n===20?'rocket':n===10||n===19?'win':n===11||n===15?'soft':n===14||n===3?'drum':['frog','robot','parrot','train','car','truck'].includes(o)?o:'hop';
    snd(s);if(ear)ear.hold(s==='rocket'||s==='train'?1500:n>=19?1400:950);
    if(n===10||n===20)later(n===20?2300:1500,()=>{S.stop=true;if(n===20)micOff();else deaf();kidUp();});
    kidUp();}
  function kidUp(){
    const q=s=>vw.querySelector(s),kn=S.kn,end=S.stop;
    q('.cnt').textContent=kn+' of 20';const m=q('[data-mute]');m.textContent=S.mute?U.k_sound_on:U.k_sound_off;
    q('.sg').className=sceneK();const w=q('.wld').children;obj().forEach((o,i)=>{if(w[i].className!==o.k)w[i].className=o.k;});
    const g=q('.gang');gang().forEach((x,i)=>{let e=g.children[i];if(!e){e=document.createElement('span');e.innerHTML='<span class="ac1 a-'+x.w+'"></span>'+(i?'':'<span class="ac1 a-crown worn" hidden></span>');g.appendChild(e);}e.className=x.k;if(!i)e.lastChild.hidden=!(kn>=9&&kn<19);});
    q('.kl').textContent=kn?U.k_hop[kn-1]:'';q('[data-clear]').disabled=!kn;status();
    q('.kgo').hidden=end;const K=q('.kend');K.hidden=!end;
    if(end&&!K.firstChild){K.innerHTML='<div class="ke"><div><h3 data-e>'+esc(kn===10?U.k_end10_h:U.k_end20_h)+'</h3><p class="d">'+esc(kn===10?U.k_end10_p:U.k_end20_p)+'</p></div><div class="acts">'+(kn===10?'<button type="button" class="b p" data-on>'+esc(U.k_end10_btn)+'</button>':'')+'<button type="button" class="b w" data-x2>'+esc(U.k_again_btn)+'</button></div><p class="kgr">'+esc(kn===20?U.k_grown.replace('ten tries','twenty tries'):U.k_grown)+'</p></div>';
      on('[data-x2]',()=>home());on('[data-on]',()=>{K.innerHTML='';S.stop=false;S.cont=true;if(S.mode==='mic'&&stream)hear();kidUp();q('.kl').focus({preventScroll:true});});K.querySelector('button').focus({preventScroll:true});}
    if(!end)K.innerHTML='';
  }

  addEventListener('pagehide',()=>{micOff();});
  const css=root.querySelector('link');let up=false;const go=()=>{if(up)return;up=true;start();if(host.dispatchEvent)host.dispatchEvent(new Event('ready'));};css.onload=go;css.onerror=()=>host.dispatchEvent(new Event('fail'));
};
})();
