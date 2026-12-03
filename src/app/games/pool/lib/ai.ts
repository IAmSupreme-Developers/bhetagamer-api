/**
 * AI shot search — runs in a Web Worker so the UI thread never blocks.
 * The worker contains its own self-contained physics (no imports needed inside blob).
 */
import { GameWorld } from './GameWorld';

// ─── Worker source (inlined as string — no imports, pure JS) ─────────────────

const WORKER_SRC = `
const BALL_SIZE=38,BORDER=57,HOLE_RADIUS=46,DELTA=1/100,GW=1500,GH=825;
const POCKETS=[{x:62,y:62},{x:750,y:32},{x:1435,y:62},{x:62,y:762},{x:750,y:794},{x:1435,y:762}];

function dist(a,b){return Math.sqrt((a.x-b.x)**2+(a.y-b.y)**2);}
function inPocket(p){return POCKETS.some(pk=>dist(p,pk)<HOLE_RADIUS+(pk.x===750?6:0));}

function stepWorld(balls,ts){
  for(let i=0;i<balls.length;i++){
    for(let j=i+1;j<balls.length;j++){
      const a=balls[i],b=balls[j];
      if(a.inHole||b.inHole||(!a.moving&&!b.moving))continue;
      if(dist(a,b)>=BALL_SIZE)continue;
      const rot=Math.atan2(a.y-b.y,a.x-b.x);
      const pw=(Math.abs(a.vx)+Math.abs(a.vy)+Math.abs(b.vx)+Math.abs(b.vy))*0.00482;
      b.vx=(b.vx+90*Math.cos(rot+Math.PI)*pw)*0.97;
      b.vy=(b.vy+90*Math.sin(rot+Math.PI)*pw)*0.97;
      a.vx=(a.vx+90*Math.cos(rot)*pw)*0.97;
      a.vy=(a.vy+90*Math.sin(rot)*pw)*0.97;
      a.moving=true;b.moving=true;
      if(!ts.firstHit)ts.firstHit=a.color==='white'?b.color:a.color;
    }
  }
  for(const b of balls){
    if(!b.moving||b.inHole)continue;
    const nx=b.x+b.vx*DELTA,ny=b.y+b.vy*DELTA;
    if(inPocket({x:nx,y:ny})){b.inHole=true;b.moving=false;b.vx=0;b.vy=0;ts.pocketed.push(b.color);continue;}
    let c=false;
    if(nx-BALL_SIZE/2<BORDER){b.vx=Math.abs(b.vx);b.x=BORDER+BALL_SIZE/2;c=true;}
    else if(nx+BALL_SIZE/2>GW-BORDER){b.vx=-Math.abs(b.vx);b.x=GW-BORDER-BALL_SIZE/2;c=true;}
    if(ny-BALL_SIZE/2<BORDER){b.vy=Math.abs(b.vy);b.y=BORDER+BALL_SIZE/2;c=true;}
    else if(ny+BALL_SIZE/2>GH-BORDER){b.vy=-Math.abs(b.vy);b.y=GH-BORDER-BALL_SIZE/2;c=true;}
    if(c){b.vx*=0.95;b.vy*=0.95;}else{b.x=nx;b.y=ny;}
    b.vx*=0.98;b.vy*=0.98;
    if(Math.abs(b.vx)<1&&Math.abs(b.vy)<1){b.vx=0;b.vy=0;b.moving=false;}
  }
}

function simulate(initBalls,colors,players,turn,power,rotation){
  const balls=initBalls.map((b,i)=>({...b,color:colors[i],vx:0,vy:0,moving:false}));
  const ts={firstHit:null,pocketed:[],foul:false};
  const white=balls.find(b=>b.color==='white');
  white.vx=100*Math.cos(rotation)*power;
  white.vy=100*Math.sin(rotation)*power;
  white.moving=true;
  let steps=0;
  while(balls.some(b=>b.moving)&&steps++<12000)stepWorld(balls,ts);
  // Evaluate
  let score=1;
  for(let i=0;i<balls.length;i++)
    for(let j=i+1;j<balls.length;j++){
      const a=balls[i],b=balls[j];
      if(a.color==='white'||b.color==='white'||a.inHole||b.inHole)continue;
      score+=Math.sqrt((a.x-b.x)**2+(a.y-b.y)**2);
    }
  score/=5800;
  if(ts.firstHit)score+=100;
  const curColor=players[turn].color;
  score+=2000*ts.pocketed.filter(c=>c===curColor).length;
  if(ts.foul)score-=3000;
  return score;
}

function rand(){return{power:Math.random()*75+1,rotation:Math.random()*Math.PI*2-Math.PI,score:0};}
function mutate(best){
  let p=best.power+(Math.random()*30-15);
  p=Math.max(20,Math.min(75,p));
  const dr=best.score>0?(1/best.score)*(Math.random()*Math.PI*2-Math.PI):Math.random()*Math.PI*2-Math.PI;
  return{power:p,rotation:best.rotation+dr,score:0};
}

self.onmessage=function(e){
  const{balls,colors,players,turn,trainIter}=e.data;
  let best=rand();
  const all=[];
  for(let i=0;i<trainIter;i++){
    best.score=simulate(balls,colors,players,turn,best.power,best.rotation);
    all.push({...best});
    const top=all.reduce((a,b)=>b.score>a.score?b:a);
    best=(i+1)%10===0?rand():mutate(top);
  }
  const winner=all.reduce((a,b)=>b.score>a.score?b:a);
  self.postMessage({power:winner.power,rotation:winner.rotation});
};
`;

// ─── Public API ───────────────────────────────────────────────────────────────

export function findBestShot(
  world: GameWorld,
  trainIter: number,
  onDone: (power: number, rotation: number) => void,
) {
  if (world.white.inHole) {
    world.white.pos     = { x: 413, y: 413 };
    world.white.inHole  = false;
    world.white.visible = true;
  }

  const snap   = world.snapshot();
  const colors = world.balls.map(b => b.color);

  const blob   = new Blob([WORKER_SRC], { type: 'application/javascript' });
  const url    = URL.createObjectURL(blob);
  const worker = new Worker(url);

  worker.postMessage({ balls: snap.balls, colors, players: snap.players, turn: snap.turn, trainIter });

  worker.onmessage = (e: MessageEvent) => {
    worker.terminate();
    URL.revokeObjectURL(url);
    onDone(e.data.power, e.data.rotation);
  };

  worker.onerror = () => {
    worker.terminate();
    URL.revokeObjectURL(url);
    // Fallback: random shot
    onDone(30, Math.random() * Math.PI * 2);
  };
}
